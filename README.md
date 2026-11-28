# Lines for Orca

在 Orca 的普通 Codex 聊天里交任务。Lines 会匹配构建诊断 Bot，让一个 Worker 比较两期样例日志，再把结果送回原聊天。在 Orca 右侧栏的 **Lines** 查看进度和报告。

首版用仓库自带的合成日志。需要 Orca 桌面版 1.4.280 或以上、本地 Codex 聊天和 Python 3.9 或以上。

## 开始使用

1. 检出这个仓库，在 Orca 打开它，并从仓库根目录新建 Codex 聊天。工作区里的 [Lines Skill](.agents/skills/lines/SKILL.md) 提供路由说明。
2. 在 Orca 的 Bots 里启用一个名为「Lines 构建诊断实测」的 Codex Bot。职责填写「只处理带 LINES_ORCA_TEST 的本机只读样例，执行交接消息里的 Lines 命令，按原聊天答复和 Worker 完成回执继续」。已有同名 Bot 可以复用。
3. 说「用项目样例查一下这周构建为什么比上周慢，排除手动重跑」。省略重跑口径时，在同一个聊天回答口径问题。每个测试聊天保留一条样例 Line，比较新一轮时新开聊天。
4. 从 Orca 的插件设置安装 Lines 观察面板，也可运行 `orca plugin install tc6-01/lines`。如果 Orca 拉取 GitHub 超时，运行 `orca plugin install /path/to/clean-checkout`，传入还未生成样例状态的检出目录。按 Orca 的提示确认访问，再打开右侧栏的 **Lines**。面板通过 `workspace:read` 定位当前工作区，用按需启动的 Node Worker 只读查询项目的 `.lines/state.sqlite`。

面板里的 Worker 与原聊天引用用于定位。原生 Worker 记录可在该 Bot 聊天的 Orca 后台任务里按 Line ID 找到。记录已释放时，也可用 `orca orchestration worker-read --dispatch <Worker ID>` 读 Orca 保留的输出。

卸载观察面板可使用 Orca 的插件管理。项目状态与 Orca 聊天历史各自保留。需要清除本地样例状态时，先等运行结束，再删除本项目的 `.lines/`。删除项目配置中的 Lines MCP 项可移除选装工具。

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
