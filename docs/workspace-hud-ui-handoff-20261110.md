# Workspace HUD UI 交接（2026-11-10）

## 1. 当前结论与边界
- 仓库：`/home/aaron/Repo/Astro-Survey-Atlas-Workspace`；分支：`feat/hud-globe`。
- HEAD：`1814cf4`，`build: depend on sky-globe v0.1.1`；当前依赖是 `v0.1.1`。
- 本轮 HUD 实现均在 working tree，尚未提交；未新建 PR、未合并。
- 用户最后要求“不用部署了”，随后要求交接文档；本轮没有执行部署命令。
- dev `:32080` 未因本轮改变；根 `HANDOFF.md` 的 rev150 是旧记录，不是本轮集群实查。
- **用户再次明确授权前，不得部署、构建/推送镜像、执行 Helm 或 kubectl 写操作。**
- 不自动 commit/push，不自动 resume/sync 真实扫描；科学数据、secret 与 scan paused 状态必须保留。

## 2. 用户已确认的交互原则
- 手动操作优先，Agent 是辅助入口，不接管常用业务操作。
- 全 6 个业务 tab 贯穿底部 Agent；默认安静的单行，桌面 32px、手机 38px。
- 只有主动打开或发送才展开；不要大标题、粉色大按钮。
- Agent 展开时真实占一行并缩小 scene，不能用 translate 把顶栏移出屏幕。
- Asset detail 默认不常驻，列表优先；长天文名称完整换行。
- 点击条目或编辑才打开详情；可关闭，Esc 后恢复列表焦点。
- 低频统计用紧凑 label + value；有价值的状态可筛选，不要放大六宫格。
- 解释性介绍收入 ⓘ，支持 hover/focus/touch，不常驻大段文字。
- 真实警告、暂停、失败提示与业务 description 不能一起隐藏。

## 3. 实现地图
- `viewer/src/hud-workspace.css`（新增）：导入共享 `theme.css`，建立 token alias 与 shell 组件样式。
- `viewer/src/hud-help.ts`（新增）：增强现有 `.status-help`，通过 portal 显示帮助。
  支持 Esc、touch、viewport 边界处理及 hover/scroll 交互。
- `viewer/src/main.ts`：导入 CSS/help，help setup 只调用一次，维护 `shell.dataset.viewMode`。
- `viewer/index.html`：添加 ⓘ 与真实状态筛选 hooks。
- `viewer/src/data-catalog-panel.ts`：维护 `catalog-mode` / `catalog-detail-open`。
  显式开关详情，关闭后定位当前有效列表行；filter/delete 时关闭详情并处理焦点。
  原生 dialog 的 Escape 优先，不被详情关闭逻辑抢走；activate 异步操作加 generation guard。
- `viewer/src/resource-package-panel.ts`：新增 `all / installed / active / update_available / failed` 筛选。
  状态与搜索、维度取交集；统计来自真实 records/jobs，保留 checkbox、draft、baseline、apply 逻辑。
- `test/e2e/agent-dock.spec.ts`：更新布局断言，覆盖顶栏可见、scene 缩小和 1px 顶边框。
- `test/e2e/hud-catalog.spec.ts`（新增）：以 mock fixture 覆盖详情、焦点、编辑/删除与 dialog。
- `docs/mockups/hud-v3/`：保留已批准的迭代，资源版本为 `info-tips-20261110-5`。
  静态稿是设计依据，不代表所有页面已经像素级落地。

## 4. 明确未改与未承诺
- 原有 `viewer/src/styles.css` 未修改；新增样式通过独立文件接入。
- Agent 业务文件 `agent-dock.ts` 未改，真实 Provider、会话、审批没有替换成静态实现。
- 没有修改科学图层、renderer palette 或后端 API。
- 不承诺真实 Agent 新增 Esc 收起能力；本轮 Esc 验证针对 catalog/help 与原生 dialog。
- 多模式布局与重复统计仍有后续空间：当前主要压紧，并非所有页面已完全重排。

## 5. 已完成的验收（历史结果，不要求接手即重跑）
- `npm run build:viewer` 通过：包含 viewer 的 `tsc --noEmit` 和 Vite 构建。
- 最后产物：`index-CmWbT4p6.css`、`index-Bn2BMuGg.js`、`aladin-explorer-Bbam7pHq.js`。
- 存在大于 500kB 的 chunk warning，不是构建失败；`git diff --check` 已通过。
- Playwright 最终 **7 项通过**：3 项 Agent + 4 项 hud-catalog。
- Agent：桌面开合/历史、手机布局，确认 header 不被移走。
- Catalog：1440/390 宽度的显式详情和焦点；filter/context 编辑、PUT/delete 全部使用 mock。
- Catalog 另覆盖原生 create dialog 的 Escape 与 mode cleanup。
- 首次运行曾遇到陈旧样式断言、脚本对系统默认 theme 的假设错误，修正测试后最终通过。
- 使用临时配置 `/tmp/workspace-hud-app-i4Ijlv/playwright.config.ts`，测试 URL 为 `:5173`。
- 浏览器为系统 `/snap/bin/chromium`，`chromiumSandbox: true`，没有关闭 sandbox。
- 当时的调用命令如下，仅供追溯；临时配置可能消失，不是项目永久配置。
```bash
HTTP_PROXY= HTTPS_PROXY= ALL_PROXY= http_proxy= https_proxy= all_proxy= \
  node node_modules/@playwright/test/cli.js test \
  --config=/tmp/workspace-hud-app-i4Ijlv/playwright.config.ts \
  --grep 'agent dock|catalog details|filtering, context|native create'
```
- 真实浏览器只读验收：`:5173` 真实应用，GET 通过 browser route 转发 dev，非 GET 全部拒绝。
- 已验长名称/详情、ⓘ hover/focus/Esc/移动布局、packages 筛选与计数、深浅 theme、globe 渲染。
- packages 当时快照是全部 28、已下载 7；不是固定业务保证，也不是静态 fixture 数量。
- Agent 的 32/38px 高度通过；`pageerror = 0`、真实 mutation = 0；截图已读取并目检。
- 实际生产构建的 `:4173` 又验过 catalog 加载、关闭详情及 Agent 32px。

## 6. 验收缺口
- 完整 unit/server/desktop/Helm/e2e 未在本轮重跑，不能外推为全套通过。
- Aladin fullscreen/drilldown 回归本轮未重跑；根交接里的旧验收仅是历史结果。
- Safari、Firefox、真实手机软键盘未测。
- Resource 筛选与选择持久化互不影响，建议后续补独立自动化覆盖。

## 7. 可用入口与进程快照
以下均为交接时快照，非 systemd 持久服务；PID、task、临时路径可能变化。
新会话先用只读 `ss` / `curl` 核对，不要认为仍存活或擅自重启。

### 实际构建预览（优先查看）
- URL：`http://10.15.49.212:4173/?mode=catalog`。
- PID `3099032`；task `bhsnnz2nj`；已显式代理真实 dev，API GET 返回 200。
- **这里不是隔离沙箱，也不是只读服务。** 仅本轮浏览器验收脚本拒绝了非 GET；手动创建、
  编辑、删除、应用资源或发送 Agent 消息可能修改 dev 数据或调用真实模型。纯看稿请用 5190。
- 启动命令记录（**不是本次交接要求执行的命令**）：
```bash
ASTRO_API_URL=http://astro.workspace.dev.72602.space:32080 \
  node node_modules/vite/bin/vite.js preview \
  --host 10.15.49.212 --port 4173 --strictPort
```
- 仅该 IP 入口已通；`http://astro.workspace.dev.72602.space:4173` 返回 Vite host allowlist 403。
- 不要为交接修改 `allowedHosts`，也不要把域名入口描述成已验证可用。

### 静态设计稿
- URL：`http://astro.workspace.dev.72602.space:5190/`。
- PID `3862261`；task `bsuxgy2nj`。
- 隔离 root：`/tmp/asa-hud-v3-preview.kRLpEJWg`，仅 mockup/font 软链。
- 另一个旧 `127.0.0.1:5190` 进程 PID `4062252` 未动，不要混淆。

### 既有开发服务
- `:5173` 是既有 Vite，PID `1183468`，本轮未重启。
- 默认 API `localhost:3000` 不可用，裸 `:5173` 不是有真实后端的验收入口。
- 本轮 `:5173` 验收依赖 browser route 的 GET dev 转发；`:4173` 才已显式配置真实 dev 代理。

## 8. 临时验收资料
统一目录：`/tmp/workspace-hud-app-i4Ijlv/`。
- 配置/脚本/结果：`playwright.config.ts`、`visual.cjs`、`visual-results.json`。
- 构建预览截图：`production-review.png`。
- Catalog：`real-catalog-dark.png`、`real-catalog-detail-dark.png`、`real-catalog-mobile.png`。
- Packages：`real-packages-dark.png`、`real-packages-light.png`。
- Globe：`real-globe-light.png`；静态稿另有 `/tmp/hud-info-tips-lpNYikGH/` 等临时资料。
- `/tmp` 可能被清理；这些不是正式仓库交付，不进 git，不复制数据或凭据。

## 9. 工作树保护与下一步
- `.claude/settings.json` 已删除，以及 `.gitignore` 两条 ignore 变动，不属于本轮 HUD 实现。
- 这些可能来自用户或另一会话，不恢复、不覆盖，尤其不要顺手 `git add -A`。
- 本次交接只新增本文件并更新根 `HANDOFF.md` 的摘要、过时 stage D 与当前依赖引用。
- 接手先看 diff/review，再决定剩余多模式细布局、重复统计如何收敛，不把设计稿等同完整实现。
- 根据需要补 resource 筛选/选择持久化自动化与 Aladin 回归；不要把未测项写成已通过。
- 等用户重新批准部署；没有新授权就停在文档/代码审阅阶段。
- 若将来授权部署，先只读确认当时 values 与回滚来源，保留科学数据、secret、scan paused。
- 不自动恢复或同步真实扫描；本轮未部署，不应把预览上线称为集群发布。
- 交接结束只检查两份文档的 diff 格式；不重复 build/test/browser，不创建 commit、不 push。
