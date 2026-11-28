#!/usr/bin/env python3
import argparse
import csv
import json
import math
import os
import shlex
import sqlite3
import subprocess
import sys
from contextlib import closing, contextmanager
from pathlib import Path
from statistics import mean
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
STATE_DIR = ROOT / ".lines"
FIXTURE = ROOT / "fixtures" / "build-duration.csv"
ROLE = "构建诊断"
BOT = "Lines 构建诊断实测"
QUESTION = "这次比较构建耗时，手动重跑要算进去吗？"
CLI = os.environ.get("ORCA_CLI_COMMAND") or ("orca-ide" if sys.platform == "linux" else "orca")
COMMAND = shlex.join(["python3", str(Path(__file__).resolve())])
STAGES = {"compile": "编译", "package": "打包", "other": "未归类时间"}


class LinesError(Exception):
    pass


def quantile(values, p):
    values = sorted(values)
    position = (len(values) - 1) * p
    low, high = math.floor(position), math.ceil(position)
    return values[low] + (values[high] - values[low]) * (position - low)


def diagnose(scope):
    if scope not in ("include", "exclude"):
        raise LinesError("请先确认是否计入手动重跑。")
    builds = {"last": [], "this": []}
    reruns = {"last": [], "this": []}
    seen = set()
    with FIXTURE.open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            if row["case"] != "stage1":
                continue
            build_id = row["build_id"]
            period = build_id.split("-")[1]
            trigger = row["trigger_type"]
            if (build_id in seen or period not in builds or row["runner"] != "standard"
                    or row["source_schema"] != "ci-v1"
                    or trigger not in ("push", "manual_retry", "rerun")):
                raise LinesError("样例的构建编号、Runner 或触发类型无法核对。")
            compile_s, package_s, total = (int(row[key]) for key in ("compile_s", "package_s", "total_s"))
            other = total - compile_s - package_s
            if total <= 0 or min(compile_s, package_s, other) < 0:
                raise LinesError("样例中有无效的阶段耗时。")
            seen.add(build_id)
            if trigger != "push":
                reruns[period].append(total)
                if scope == "exclude":
                    continue
            builds[period].append(dict(id=build_id, total=total, compile=compile_s, package=package_s, other=other))
    before, after = builds.values()
    if not before or not after:
        raise LinesError("两期都需要有同口径样本。")

    def values(rows, key):
        return [row[key] for row in rows]

    def quartiles(numbers):
        return [quantile(numbers, p) for p in (0.25, 0.5, 0.75)] if numbers else []

    stages = {}
    for key, label in STAGES.items():
        baseline, current = values(before, key), values(after, key)
        p75 = quantile(baseline, 0.75)
        above = [sum(value > p75 for value in rows) for rows in (baseline, current)]
        shares = [quantile([row[key] / row["total"] for row in rows], 0.5) for rows in (before, after)]
        tail = above[1] / len(after) - above[0] / len(before) >= 0.10
        signal = "阶段变慢" if tail and shares[1] - shares[0] >= 0.05 else "尾部变慢" if tail else None
        stages[key] = {"label": label, "p50": [quantile(baseline, 0.5), quantile(current, 0.5)],
                       "baselineP75": p75, "above": above, "shareP50": shares, "signal": signal,
                       "meanDelta": mean(current) - mean(baseline)}
    return {"scope": scope, "evidence": "fixtures/build-duration.csv · stage1 · standard",
            "counts": [len(before), len(after)], "builds": builds,
            "totalQuartiles": [quartiles(values(rows, "total")) for rows in (before, after)],
            "reruns": [{"count": len(numbers), "quartiles": quartiles(numbers)} for numbers in reruns.values()],
            "stages": stages, "sampleLimit": "样本较少，仅提示方向"}


def report_text(report):
    left, right = report["totalQuartiles"]
    before, after = report["counts"]
    scope = "含手动重跑" if report["scope"] == "include" else "排除手动重跑"
    sentences = [f"只读样例（{scope}，上周 {before} 条、本周 {after} 条）总耗时中位数从 {left[1]:g} 秒到 {right[1]:g} 秒。"]
    stages = report["stages"].values()
    sentences.append(f"总耗时的中间 50% 从 {left[0]:g}–{left[2]:g} 秒变为 {right[0]:g}–{right[2]:g} 秒。")
    for stage in stages:
        if stage["signal"] or stage["meanDelta"] or any(stage["p50"]):
            a, b = stage["above"]
            p50_a, p50_b = stage["p50"]
            signal = f"（{stage['signal']}）" if stage["signal"] else ""
            sentences.append(f"{stage['label']}{signal}中位数 {p50_a:g} → {p50_b:g} 秒，超过上周 P75 的样本 {a}/{before} → {b}/{after}。")
    delta = sum(stage["meanDelta"] for stage in stages)
    if delta > 0:
        largest = max(stages, key=lambda stage: stage["meanDelta"])
        sentences.append(f"按均值拆分，总耗时增加 {delta:.2f} 秒，最大贡献来自{largest['label']}（+{largest['meanDelta']:.2f} 秒）。")
    sentences.append(f"{report['sampleLimit']}。证据见 {report['evidence']}。")
    return "\n".join(sentences)


def orca(*args, body=None):
    result = subprocess.run([CLI, *args, "--environment", "local", "--json"], cwd=ROOT,
                            input=body, capture_output=True, encoding="utf-8", timeout=150)
    try:
        reply = json.loads(result.stdout)
    except json.JSONDecodeError:
        raise LinesError(result.stderr.strip() or "Orca 没有返回可核对的回执。") from None
    if result.returncode or not reply.get("ok"):
        raise LinesError(json.dumps(reply, ensure_ascii=False))
    return reply["result"]


def mail(recipient, kind, subject, body, *flags):
    return orca("orchestration", "send", "--to", recipient, "--type", kind,
                "--subject", subject, "--body-file", "-", *flags, body=body)["messageId"]


def caller():
    active = orca("status").get("caller", {})
    chat = active.get("orcaSessionId", "")
    if not active.get("live") or not chat.startswith("orca_session_id:"):
        raise LinesError("请在 Orca 的原生聊天中调用 Lines。")
    return chat


def database():
    STATE_DIR.mkdir(mode=0o700, exist_ok=True)
    db = sqlite3.connect(STATE_DIR / "state.sqlite", timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("""CREATE TABLE IF NOT EXISTS lines (
        id TEXT PRIMARY KEY, origin TEXT NOT NULL UNIQUE, workspace TEXT NOT NULL,
        bot_id TEXT NOT NULL, bot_chat TEXT, scope TEXT NOT NULL, state TEXT NOT NULL,
        handoff_id TEXT, question_id TEXT, answer_id TEXT, run_id TEXT,
        task_id TEXT, dispatch_id TEXT, worker_result TEXT, report TEXT, report_id TEXT, error TEXT
    )""")
    return db


def load(db, line_id):
    line = db.execute("SELECT * FROM lines WHERE id = ?", (line_id,)).fetchone()
    if line is None:
        raise LinesError("没有找到这条 Line。")
    return line


def receipt(db, line_id):
    line = load(db, line_id)
    fields = ("id", "state", "scope", "origin", "bot_chat", "handoff_id", "question_id", "answer_id",
              "run_id", "task_id", "dispatch_id", "report_id", "report", "error")
    return {key: line[key] for key in fields if line[key] is not None}


@contextmanager
def track_effect(db, line_id, action):
    try:
        yield
    except (LinesError, OSError, subprocess.TimeoutExpired):
        with db:
            db.execute("UPDATE lines SET error = ? WHERE id = ?",
                       (f"{action}缺少确认回执。请在 Orca 中核对原动作。", line_id))
        raise


def route(db, scope):
    origin = caller()
    existing = db.execute("SELECT id FROM lines WHERE origin = ?", (origin,)).fetchone()
    if existing:
        return existing["id"]
    workspace = orca("worktree", "current")["worktree"]
    if Path(workspace["path"]).resolve() != ROOT or workspace["hostId"] != "local":
        raise LinesError("本地样例只在当前 Lines 项目运行。")
    bots = [bot for bot in orca("bot", "list")["bots"] if bot["name"] == BOT and not bot["paused"]]
    if len(bots) != 1:
        raise LinesError(f"请在本机启用一个名为「{BOT}」的 Orca Codex Bot。")
    bot = bots[0]["id"]
    line_id = f"L-{uuid4().hex[:12]}"
    # shortcut: one fixture run per chat until Orca provides stable trigger message IDs.
    with db:
        inserted = db.execute(
            "INSERT OR IGNORE INTO lines (id, origin, workspace, bot_id, scope, state) "
            "VALUES (?, ?, ?, ?, ?, 'routing')",
            (line_id, origin, workspace["id"], bot, scope),
        ).rowcount
    if not inserted:
        return db.execute("SELECT id FROM lines WHERE origin = ?", (origin,)).fetchone()["id"]
    body = (f"LINES_ORCA_TEST 本机合成只读样例。接单运行 {COMMAND} accept {line_id}。\n"
            f"如命令进入 waiting，结束本轮，等原聊天的 Orca 回复后运行 {COMMAND} start {line_id}。\n"
            f"如已派发 Worker，结束本轮等 Orca 的 worker_done，再运行 {COMMAND} finish {line_id} <dispatchId>，"
            "dispatchId 取完成消息。Lines 自己核对结果并投递。出错时返回实际卡点，沿用原 Line。")
    with track_effect(db, line_id, "Bot 交接"):
        handoff_id = mail(f"bot:{bot}", "handoff", f"Lines {line_id} · {ROLE}样例", body, "--chat", "new")
    with db:
        db.execute("UPDATE lines SET handoff_id = ? WHERE id = ?", (handoff_id, line_id))
    return line_id


def accept(db, line_id):
    line = load(db, line_id)
    chat = caller()
    chats = orca("bot", "chats", "--bot", BOT)["chats"]
    if not any(f"orca_session_id:{row['id']}" == chat and not row["closed"] for row in chats):
        raise LinesError("请在接到委托的构建诊断 Bot 聊天里接单。")
    state = "question_pending" if line["scope"] == "ask" else "ready"
    with db:
        changed = db.execute("UPDATE lines SET bot_chat = ?, state = ? WHERE id = ? AND state = 'routing'",
                             (chat, state, line_id)).rowcount
    if not changed:
        return
    if state == "ready":
        start(db, line_id)
        return
    with track_effect(db, line_id, "原聊天提问"):
        question_id = mail(line["origin"], "question", f"Lines {line_id} · 需要确认", QUESTION)
    with db:
        db.execute("UPDATE lines SET state = 'waiting', question_id = ? WHERE id = ?", (question_id, line_id))


def answer(db, scope):
    line = db.execute("SELECT * FROM lines WHERE origin = ?", (caller(),)).fetchone()
    if line is None:
        raise LinesError("原聊天里没有 Lines 问题。")
    line_id = line["id"]
    with db:
        changed = db.execute("UPDATE lines SET scope = ?, state = 'answer_pending' WHERE id = ? AND state = 'waiting'",
                             (scope, line_id)).rowcount
    if changed:
        body = "计入手动重跑" if scope == "include" else "排除手动重跑，只比较常规构建"
        with track_effect(db, line_id, "口径答复"):
            answer_id = orca("orchestration", "reply", "--id", line["question_id"], "--body", body)["messageId"]
        with db:
            db.execute("UPDATE lines SET answer_id = ?, state = 'ready' WHERE id = ?", (answer_id, line_id))
    return line_id


def start(db, line_id):
    line = load(db, line_id)
    if caller() != line["bot_chat"]:
        raise LinesError("这条 Line 由接单的 Bot 聊天派工。")
    if line["state"] == "answer_pending":
        raise LinesError("答复回执仍待确认。请先核对原答复。")
    with db:
        claimed = db.execute("UPDATE lines SET state = 'dispatching' WHERE id = ? AND state = 'ready'",
                             (line_id,)).rowcount
    if not claimed:
        return
    spec = (f"运行 {COMMAND} compute {line_id}，处理本项目的只读阶段日志。它会将结构化结果保存给 Line。\n"
            "命令成功后用 Orca worker_done 报 succeeded，正文简述输出。命令失败报 failed 和实际错误。"
            "只读取固定样例，不整理真实 CI，不改项目文件。")
    with track_effect(db, line_id, "Worker 派工"):
        worker = orca("orchestration", "worker-start", "--worktree", f"id:{line['workspace']}",
                      "--agent", "codex", "--task-title", f"Lines {line_id} · 比较两期构建", "--spec-file", "-", body=spec)
    with db:
        db.execute("UPDATE lines SET state = 'running', run_id = ?, task_id = ?, dispatch_id = ? WHERE id = ?",
                   (worker["runId"], worker["taskId"], worker["dispatchId"], line_id))


def compute(db, line_id):
    line = load(db, line_id)
    if line["state"] not in ("dispatching", "running"):
        raise LinesError("这条 Line 当前未在执行。")
    report = diagnose(line["scope"])
    with db:
        db.execute("UPDATE lines SET worker_result = ? WHERE id = ? AND state IN ('dispatching', 'running')",
                   (json.dumps(report, ensure_ascii=False), line_id))
    return report


def finish(db, line_id, dispatch_id):
    line = load(db, line_id)
    if caller() != line["bot_chat"] or dispatch_id != line["dispatch_id"]:
        raise LinesError("完成回执不属于这条 Line 的当前执行。")
    if line["state"] != "running":
        return
    worker = orca("orchestration", "worker-show", "--dispatch", dispatch_id)
    if worker["runId"] != line["run_id"] or worker["taskId"] != line["task_id"]:
        raise LinesError("Orca 执行记录与派工回执不符。")
    if worker["state"] != "succeeded" and worker.get("stage") != "settled":
        raise LinesError(f"Orca Worker 状态为 {worker['state']}，等待可验收的结果。")
    report = json.loads(line["worker_result"] or "null")
    if worker["state"] != "succeeded" or report != diagnose(line["scope"]):
        reason = "Worker 未成功完成。" if worker["state"] != "succeeded" else "Worker 的结果与固定样例重算不一致。"
        with db:
            db.execute("UPDATE lines SET state = 'blocked', error = ? WHERE id = ? AND state = 'running'",
                       (reason, line_id))
        raise LinesError(reason)
    body = report_text(report)
    with db:
        claimed = db.execute("UPDATE lines SET state = 'delivery_pending', report = ? WHERE id = ? AND state = 'running'",
                             (body, line_id)).rowcount
    if claimed:
        with track_effect(db, line_id, "报告投递"):
            report_id = mail(line["origin"], "status", f"Lines {line_id} · 构建诊断结果", body)
        with db:
            db.execute("UPDATE lines SET state = 'delivered', report_id = ? WHERE id = ?", (report_id, line_id))


def main():
    parser = argparse.ArgumentParser(description="Lines · 本机 Orca 构建诊断样例")
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("route", "answer", "diagnose"):
        choices = ("ask", "include", "exclude") if name == "route" else ("include", "exclude")
        commands.add_parser(name).add_argument("scope", choices=choices)
    for name in ("show", "accept", "start", "compute", "finish"):
        command = commands.add_parser(name)
        command.add_argument("line_id")
        if name == "finish":
            command.add_argument("dispatch_id")
    args = parser.parse_args()
    try:
        if args.action == "diagnose":
            result = diagnose(args.scope)
        else:
            actions = {"accept": accept, "start": start, "finish": finish, "compute": compute}
            with closing(database()) as db:
                line_id = getattr(args, "line_id", None)
                if args.action == "route":
                    line_id = route(db, args.scope)
                elif args.action == "answer":
                    line_id = answer(db, args.scope)
                elif args.action == "compute":
                    return print(json.dumps(compute(db, line_id), ensure_ascii=False))
                elif args.action in actions:
                    extra = [args.dispatch_id] if args.action == "finish" else []
                    actions[args.action](db, line_id, *extra)
                result = receipt(db, line_id)
        print(json.dumps(result, ensure_ascii=False))
    except (LinesError, OSError, ValueError, sqlite3.Error, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"Lines：{error}\n")


if __name__ == "__main__":
    main()
