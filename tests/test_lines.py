import json
import hashlib
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from scripts import lines


class LinesTest(TestCase):
    def test_stage1_fixture(self):
        report = lines.diagnose("exclude")
        self.assertEqual(report["counts"], [3, 3])
        self.assertEqual(report["totalQuartiles"], [[4, 5, 6], [7, 8, 9.5]])
        compile_stage = report["stages"]["compile"]
        self.assertEqual(compile_stage["p50"], [2, 6])
        self.assertEqual(compile_stage["above"], [1, 3])
        self.assertEqual(compile_stage["signal"], "阶段变慢")
        self.assertAlmostEqual(compile_stage["meanDelta"], 10 / 3)
        self.assertEqual(report["stages"]["package"]["p50"], [1, 1])
        self.assertEqual([q[1] for q in lines.diagnose("include")["totalQuartiles"]], [6, 9.5])

    def test_answer_replies_to_saved_question_once(self):
        origin = "orca_session_id:test"
        with TemporaryDirectory() as directory, patch.object(lines, "STATE_DIR", Path(directory).resolve()):
            with closing(lines.database()) as db, db:
                db.execute(
                    "INSERT INTO lines (id, origin, workspace, bot_id, scope, state, question_id) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    ("L-test", origin, "test-workspace", "test-bot", "ask", "waiting", "msg_question"),
                )
                with patch.object(lines, "caller", return_value="orca_session_id:other"):
                    with self.assertRaises(lines.LinesError):
                        lines.answer(db, "include")
                self.assertEqual(lines.receipt(db, "L-test")["state"], "waiting")
                with patch.object(lines, "caller", return_value=origin), patch.object(
                    lines, "orca", return_value={"messageId": "msg_answer"}
                ) as orca:
                    self.assertEqual(lines.answer(db, "exclude"), "L-test")
                    lines.answer(db, "exclude")
                    orca.assert_called_once()
                    self.assertEqual(orca.call_args.args[:4], ("orchestration", "reply", "--id", "msg_question"))
                saved = lines.receipt(db, "L-test")
                self.assertEqual((saved["state"], saved["scope"], saved["answer_id"]), ("ready", "exclude", "msg_answer"))

    def test_repeat_route_uses_existing_line(self):
        workspace = {"worktree": {"path": str(lines.ROOT), "hostId": "local", "id": "workspace"}}
        bots = {"bots": [{"name": lines.BOT, "id": "bot", "paused": False}]}
        with TemporaryDirectory() as directory, patch.object(lines, "STATE_DIR", Path(directory).resolve()):
            with closing(lines.database()) as db, patch.object(lines, "caller", return_value="orca_session_id:chat"), patch.object(
                lines, "orca", side_effect=[workspace, bots]
            ), patch.object(lines, "mail", return_value="msg_handoff") as mail:
                first = lines.route(db, "exclude")
                self.assertEqual(lines.route(db, "exclude"), first)
                self.assertEqual(lines.receipt(db, first)["handoff_id"], "msg_handoff")
                mail.assert_called_once()

    def test_lost_report_receipt_does_not_resend_report(self):
        coordinator = "orca_session_id:bot"
        worker = {"state": "succeeded", "runId": "run", "taskId": "task"}
        result = json.dumps(lines.diagnose("exclude"))
        with TemporaryDirectory() as directory, patch.object(lines, "STATE_DIR", Path(directory).resolve()):
            with closing(lines.database()) as db:
                with db:
                    db.execute(
                        "INSERT INTO lines (id, origin, workspace, bot_id, bot_chat, scope, state, "
                        "run_id, task_id, dispatch_id, worker_result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        ("L-test", "orca_session_id:origin", "workspace", "bot", coordinator, "exclude",
                         "running", "run", "task", "ctx_worker", result),
                    )
                with patch.object(lines, "caller", return_value=coordinator), patch.object(
                    lines, "orca", return_value=worker
                ), patch.object(lines, "mail", side_effect=lines.LinesError("unknown")) as mail:
                    with self.assertRaises(lines.LinesError):
                        lines.finish(db, "L-test", "ctx_worker")
                    lines.finish(db, "L-test", "ctx_worker")
                    mail.assert_called_once()
                saved = lines.receipt(db, "L-test")
                self.assertEqual(saved["state"], "delivery_pending")
                self.assertNotIn("report_id", saved)
                self.assertIn("5 秒到 8 秒", saved["report"])
                self.assertIn("缺少确认回执", saved["error"])

    def test_role_routes_distinct_tasks_and_rejects_disabled_role(self):
        role = {"id": "notes", "name": "记录整理", "bot": "整理 Bot", "enabled": True,
                "duty": "提取项目记录里的待办", "sources": ["README.md"], "standards": ["有原文依据"]}
        workspace = {"worktree": {"path": str(lines.PROJECT), "hostId": "local", "id": "workspace"}}
        bots = {"bots": [{"name": role["bot"], "id": "bot", "paused": False, "agent": "codex"}]}
        with TemporaryDirectory() as directory, patch.object(lines, "STATE_DIR", Path(directory).resolve()):
            with closing(lines.database()) as db, patch.object(lines, "caller", return_value="orca_session_id:chat"), patch.object(
                lines, "orca", side_effect=lambda *args: workspace if args[0] == "worktree" else bots
            ), patch.object(lines, "mail", return_value="msg_handoff") as mail:
                config = lines.STATE_DIR / "roles.json"
                config.write_text(json.dumps([role]))
                first = lines.route(db, role_id="notes", goal="列出待办")
                self.assertEqual(lines.route(db, role_id="notes", goal="列出待办"), first)
                second = lines.route(db, role_id="notes", goal="找出未定事项")
                self.assertNotEqual(first, second)
                self.assertEqual(json.loads(lines.load(db, second)["role_json"])["name"], role["name"])
                self.assertEqual(mail.call_count, 2)
                self.assertEqual(mail.call_args.args[0], "bot:bot")
                role["enabled"] = False
                config.write_text(json.dumps([role]))
                with self.assertRaisesRegex(lines.LinesError, "已停用"):
                    lines.route(db, role_id="notes", goal="一个新任务")
                self.assertEqual(mail.call_count, 2)

    def test_worker_report_requires_matching_evidence_and_delivers_once(self):
        role = {"sources": ["README.md"], "standards": ["引用标题"], "name": "记录整理"}
        ticket = "test-ticket"
        coordinator = "orca_session_id:bot"
        worker = {"state": "succeeded", "runId": "run", "taskId": "task", "terminalState": "released"}
        report = {"summary": "仓库说明", "checks": ["给出标题原文"],
                  "evidence": [{"path": "README.md", "quote": "句子不存在"}]}
        with TemporaryDirectory() as directory, patch.object(lines, "STATE_DIR", Path(directory).resolve()):
            with closing(lines.database()) as db:
                with db:
                    db.execute(
                        "INSERT INTO lines (id, origin, workspace, bot_id, bot_chat, scope, state, "
                        "run_id, task_id, dispatch_id, role_json, ticket_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        ("L-role", "orca_session_id:original", "workspace", "bot", coordinator, "role", "running",
                         "run", "task", "ctx", json.dumps(role), hashlib.sha256(ticket.encode()).hexdigest()),
                    )
                with self.assertRaisesRegex(lines.LinesError, "原文对不上"):
                    lines.submit(db, "L-role", ticket, report)
                report["evidence"][0]["quote"] = "# Lines for Orca"
                with self.assertRaisesRegex(lines.LinesError, "当前执行"):
                    lines.submit(db, "L-role", "wrong", report)
                self.assertEqual(lines.submit(db, "L-role", ticket, report)["evidence_checked"], 1)
                with patch.object(lines, "caller", return_value=coordinator), patch.object(
                    lines, "orca", return_value=worker
                ), patch.object(lines, "mail", return_value="msg_report") as mail:
                    lines.finish(db, "L-role", "ctx")
                    lines.finish(db, "L-role", "ctx")
                    mail.assert_called_once()
                    self.assertEqual(mail.call_args.args[0], "orca_session_id:original")
                saved = lines.receipt(db, "L-role")
                self.assertEqual(saved["report_id"], "msg_report")
                self.assertIn("README.md:1", saved["report"])

    def test_migrates_existing_report_without_losing_receipts(self):
        with TemporaryDirectory() as directory, patch.object(lines, "STATE_DIR", Path(directory).resolve()):
            with closing(sqlite3.connect(lines.STATE_DIR / "state.sqlite")) as db, db:
                db.executescript("""
                    CREATE TABLE lines (id PRIMARY KEY, origin UNIQUE, workspace, bot_id, bot_chat, scope, state,
                        handoff_id, question_id, answer_id, run_id, task_id, dispatch_id, worker_result,
                        report, report_id, error);
                    INSERT INTO lines (id, origin, workspace, bot_id, scope, state, report, report_id)
                        VALUES ('L-old', 'orca_session_id:old', 'work', 'bot', 'exclude', 'delivered', 'old', 'msg_old');
                """)
            with closing(lines.database()) as db:
                self.assertEqual(lines.receipt(db, "L-old")["report_id"], "msg_old")
                self.assertEqual(lines.load(db, "L-old")["route_key"], "legacy")
