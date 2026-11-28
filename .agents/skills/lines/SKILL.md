---
name: lines
description: 在 Orca 里接到用本项目只读样例诊断构建变慢、比较两期构建耗时的任务时，调用 Lines 把任务交给构建诊断 Bot。也处理 Lines 的手动重跑口径问题和报告。问候及概念问答照常回复。
---

用户请你用项目样例查构建为什么变慢时，先执行 `route`。本地版的数据范围是项目自带的只读样例。结果由 Orca Worker 计算，等 Lines 报告回到原聊天再给结论。

1. 在项目根目录运行 `python3 scripts/lines.py route ask`。用户已说明口径时，改用 `route include` 或 `route exclude`。有 `report_id` 时引用已有报告。有 `handoff_id` 时告知已交接，结束本轮等待 Orca 消息。计算和验收由 Worker 和 Lines 负责。回执不明或命令报错时说明卡点，按已有 Line ID 核对。
2. 收到重跑口径问题时，使用 Orca 原生问题提示等待用户。用户本人在该聊天明确回复后，运行 `python3 scripts/lines.py answer include` 或 `python3 scripts/lines.py answer exclude`。命令会回复已保存的 Orca 问题。
3. 收到 Lines 报告后，引用已投递的结果。用户需要解释时再补充说明。
