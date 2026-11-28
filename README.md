# Lines for Orca

在 Orca 普通 Codex 聊天里交任务。Lines 会按任务匹配已启用的 Role，把任务交给该 Role 的 Bot 和 Worker，再把结果送回原聊天。在 Orca 右侧栏的 **Lines** 管理 Role，查看 Line 的执行、证据和交付。

本地版支持使用项目内明确列出的 UTF-8 文本资料完成只读任务。需要 Orca 桌面版 1.4.280 或以上、本地 Codex 聊天和 Python 3.9 或以上。

## 开始使用

1. 检出这个仓库，在 Orca 的插件设置中安装 Lines，或运行 `orca plugin install tc6-01/lines`。如果 Orca 拉取 GitHub 超时，从干净检出目录安装。Lines 仓库自带 [项目 Skill](.agents/skills/lines/SKILL.md)。要在其他本地工作区使用，从检出目录运行 `python3 scripts/lines.py --project /path/to/project setup`，然后从那个工作区新开普通 Codex 聊天。
2. 在 **Lines → Role 管理** 新建或编辑 Role。填写名称、职责、只读资料和交付标准，并输入已有的 Orca Codex Bot 名称。该 Bot 应能处理 `LINES_HANDOFF`，执行委托里的接单命令，等 Worker 完成后执行收尾命令。
3. 在普通 Orca 聊天里说出任务。有唯一匹配的 Role 时自动交接，目标不明确时先问清楚。试跑时可配「会议纪要整理」，资料填 `fixtures/meeting-notes.md`，然后说「把项目例会纪要里的行动项按负责人和截止时间列一下，未定事项单列，附上原文依据」。
4. 在 **Line 执行** 查看任务步骤、已核对的原文、Worker 按交付标准的逐项自检和投递回执。在 **Worker** 可按 Line 找到 Orca 原生记录引用。

构建诊断是仓库自带的独立对接样例，保留固定统计夹具、旧记录和原聊天补答。要试跑，在 Lines 仓库中明确要求运行构建样例。该样例沿用名为「Lines 构建诊断实测」的 Bot 和 `LINES_ORCA_TEST` 标记。

面板使用 `workspace:read` 识别当前工作区，在该工作区的 `.lines/roles.json` 保存 Role，并只读打开 `.lines/state.sqlite`。本地执行请使用受信任的工作区和可用于该任务的资料。卸载面板通过 Orca 插件管理，项目状态与聊天历史各自保留。

从 Bot 聊天打开 Orca 后台任务可查看 Worker。已释放的 Worker 也可用 `orca orchestration worker-read --dispatch <Worker ID>` 查看。

## 可选 MCP

默认聊天交接走 Skill。需要把样例计算作为独立工具时，在受信任项目的 `.codex/config.toml` 添加以下配置，把路径替换为本机的绝对路径。此工具由客户端用 `uv` 按需启动，需要 Python 3.10 或以上。

```toml
[mcp_servers.lines]
command = "/absolute/path/to/uv"
args = ["run", "--script", "/absolute/path/to/lines/scripts/lines_mcp.py"]
```

在新聊天里调用 `lines_diagnose_fixture`。参数 `include_reruns` 决定是否计入手动重跑，耗时单位为秒。

## 开发

```sh
python3 -m unittest discover -s tests
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev load .
```

在 Orca 里用自然语言跑一次样例即可看到报告和原生 Worker。测试依据与正式接入的宿主依赖见 [开发方案与验收矩阵](DEV-PLAN.md)。
