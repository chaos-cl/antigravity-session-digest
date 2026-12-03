---
name: session-digest
description: 自动汇总并导航 Antigravity 各项目的会话记录：查看什么时间做了什么、交付了什么产物、版本迭代到了多少，打开可视化导航面板，或用 AI 深度精炼会话摘要。当用户询问历史会话、项目进展、交付物、版本迭代或要求打开摘要面板时使用。
---

# Session Digest · 项目会话摘要与导航指南

你可以通过 `session-digest` 插件的 MCP 工具帮用户高效管理和回顾所有项目的 Antigravity 会话。

## 核心工作流

### 1. 打开可视化导航面板
当用户想浏览、搜索或可视化查看历史会话与版本演进时，直接调用 `open_session_dashboard`（可按需传入 `projectId`、`search`、`sessionId` 或 `view: "timeline" | "versions" | "cards"`）。
该工具既会在对话中渲染交互式仪表盘，也已注册到左侧全局导航栏（Sidebar）和侧边栏 `+` 菜单（`Session Digest`）。

### 2. 回答项目进展 / 历史会话 / 交付物查询
1. 调用 `list_project_digests` 获取各项目当前版本（`currentVersion`）、会话数量、产物统计及近期会话列表。
2. 如需查看某个会话的完整细节，调用 `get_session_digest`（`conversationId`, 可选 `includeExcerpt: true`），重点读取其中的 `phases`（分阶段需求与完成时间线）、`deliverables`（含 `purpose` 用途说明）与 `iteratedDeliverables`（文件迭代链）。
3. 回答时**务必使用可点击链接**方便用户直接跳转：
   - 会话跳转：`[会话标题](conversation://<conversationId>)`
   - 产物文件：`[文件名](file://<absolutePath>)`
4. 清晰列明四要素：**时间线（起止时间、跨越天数与真实活跃时长）**、**分阶段需求与完成情况**、**分类交付产物与用途**、**版本号与迭代演进**。

### 3. AI 深度精炼与保存摘要
当用户要求“总结/精炼某个会话”或“给这次迭代打个版本号”时：
1. 调用 `get_session_digest(conversationId, includeExcerpt=true)` 读取分阶段轨迹、产物列表与对话摘录。
2. 提炼出结构化的四要素：
   - `title`：简洁清晰的中文标题
   - `summary`：全局总结（覆盖核心需求、完成率、核心成果与版本进度）
   - `whatWasDone`：按阶段/主题列出的「需求 → 完成情况 → 关键产出」清单
   - `versionTag` 与 `versionProgression`：当前版本标签与阶段演进链
   - `nextSteps`：遗留问题与后续建议
3. 调用 `save_session_digest` 持久化保存，看板会实时显示 `AI精炼` 标记并同步更新。

### 4. 导出项目变更日志
当用户需要导出阶段性汇报或迭代记录时，调用 `export_project_changelog` 生成完整 Markdown 报告。
