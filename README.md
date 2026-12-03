# Session Digest — Antigravity 项目会话自动摘要与可视化导航插件

自动扫描并整理 Antigravity 中所有项目的会话记录，清晰呈现每个会话的**真实活跃时间线、分阶段需求与完成情况、分类交付产物与用途、关联 Git 提交与版本迭代演进**，并提供可交互的可视化导航看板。

## 核心能力

1. **分阶段需求与完成情况时间线（Work Phases）**
   - 自动按时间静默间隔（>30 分钟）与新 `/goal` / `/plan` 目标拆分长会话，按日期归组展示每个阶段的**提出需求、完成状态（已完成 / 迭代修复 / 进行中 / 待跟进）、实际结论与步骤完成度**。
   - 精准计算**累计活跃时长**与**跨越天数**（过滤跨天挂起空闲时段），同时自动脱敏常见内联凭据与内网 IP。
2. **交付产物分类与用途提取**
   - 自动合并 `brain/` 会话产出与工作区文件变更，过滤临时/缓存目录，提取 Markdown 标题、HTML `<title>`、Python/JS/Shell 首部注释作为产物**用途说明**。
   - 支持按 `文档报告 / 页面与图表 / 脚本代码` 分类筛选，支持面板内直接预览图片、Markdown 和源码，或一键在 IDE 侧栏打开。
3. **版本与迭代追踪**
   - 自动追踪项目迭代次序（`Iter #1..#N`）、清单版本号（`package.json` / `plugin.json` / `pyproject.toml` / `Cargo.toml` / `VERSION`）、Git 分支/Tag/时间窗提交，以及**跨阶段多次迭代修改的文件演进链**。
4. **自动生命周期增量索引（Stop Hook）**
   - 每轮对话结束时在后台无阻塞增量更新当前会话摘要（耗时 < 50ms），持久化至 `${PLUGIN_DATA}`。
5. **可视化交互面板（MCP App）与 AI 精炼**
   - 同时支持 **全屏侧边栏（Global Sidebar）**、**右侧辅助窗格（Aux Pane `+` 菜单）** 与 **对话内联视图**。
   - 支持在线编辑标题/摘要/版本号、一键触发 **AI 深度精炼**（`save_session_digest`）与导出完整 **Markdown 项目迭代报告**。

---

## 快速安装（免编译）

仓库内已包含预编译的 `dist/` 产物，**macOS / Linux 用户**只需确保已安装 `Node.js >= 22.5`（内置 `node:sqlite`），即可直接克隆到 Antigravity 插件目录：

```bash
git clone https://github.com/chaos-cl/antigravity-session-digest.git ~/.gemini/config/plugins/session-digest
```

克隆后 Antigravity 会自动发现并启用 `session-digest` 插件（可在 Customizations 页面确认或刷新 MCP Servers）。

### 更新插件

```bash
cd ~/.gemini/config/plugins/session-digest && git pull
```

---

## 本地开发与构建

```bash
npm install
npm run build
npm test
npm run deploy
```

- `npm run build`：执行 `tsc --noEmit`、Vite 单文件打包 `dist/app.html` 以及 esbuild 打包 `dist/server.mjs` 和 `dist/hook-runner.mjs`。
- `npm test`：使用隔离的临时合成数据集验证 `Stop` Hook、MCP stdio JSON-RPC 全工具链路、多天阶段拆分与脱敏逻辑。
- `npm run deploy`：将构建好的自包含插件目录同步至 `~/.gemini/config/plugins/session-digest/`。

## License

[MIT](./LICENSE)
