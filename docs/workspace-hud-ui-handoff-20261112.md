# Workspace HUD UI 交接（2026-11-12）

接续 `docs/workspace-hud-ui-handoff-20261110.md`。本文只记录 11-11 之后的变化与真实状态，
未验证或未完成的项都明确标出，不要把它们当成已通过。

## 1. 一眼看状态

| 项目 | 状态 |
|---|---|
| 仓库 / 分支 | `/home/aaron/Repo/Astro-Survey-Atlas-Workspace`，`feat/hud-globe`，**均未 push** |
| 已提交 | `89fbbb7`（mockups 迭代）、`1b8d588`（6 个 tab 的 HUD 收紧） |
| 未提交 | 像素还原一轮的全部改动：14 个文件，约 +2263 / -389 |
| zjlab 线上 | Helm `asa` **rev 151**，镜像 `0.0.1-dev-20261111-hud-r1`，对应 `1b8d588`，**是像素还原之前的版本** |
| 回滚点 | rev 150（镜像 `0.0.1-dev-20261106-lightweight-r5`） |
| 构建 | 当前工作树 `npm run build:viewer` 通过，`git diff --check` 无输出 |
| e2e | 像素还原之后**一条都没跑**，见第 5 节 |

## 2. 部署规则（用户 11-11 明确）

- **Workspace 只部署 zjlab**（namespace `asa-workspace`，release `asa`，
  `http://astro.workspace.dev.72602.space:32080`），**不部署 72602**。
- **Assets 只部署 72602**，不部署 zjlab。
- 集群写操作在 auto 模式下会被拦截。11-11 的 `helm upgrade` 是用户通过 `/permissions`
  对**那一条完整命令**授权后才执行的；授权不延伸到别的命令。
- 升级用 `--reuse-values --set image.tag=<新 tag>`，只换镜像，保留 scan paused 与现有 secret。
- 扫描保持暂停：`/api/scanning` 的 `paused` 为 true，不得恢复或同步真实扫描。
- 不自动 commit / push；提交用显式 `git add <文件>`，不要 `git add -A`。

## 3. 本轮做了什么

1. **各 tab 收紧**（已提交 `1b8d588`）：先逐 tab 审计，再串行实现。统一了统计口径，
   删掉重复统计，列表改成表格行，加上 packages 状态筛选与 ⓘ 帮助。
2. **补测试**：新增 `test/e2e/hud-resource-packages.spec.ts`（状态筛选、与搜索/维度取交集、
   勾选在筛选间保持）。顺带修了 `data-catalog.spec.ts` 中一条过期的浅色背景断言
   （`rgb(233, 235, 243)`，来自 sky-globe 的 `--hud-bg`）。
3. **部署 rev 151**（`1b8d588` 的镜像）。部署后只读验证过：pod 全 Ready 且重启 0，
   `/healthz` 等接口 200，线上 bundle 与本地构建哈希一致，资源包 28/已下载 7、资产 23 未变。
4. **用户反馈**：没有按像素还原设计稿；手机宽度不用管。随后做了**像素还原**，
   方法是逐 tab 对着 `docs/mockups/hud-v3/` 截图、量元素尺寸、移植稿里的 CSS。
   这一轮改动**尚未提交，也未部署**。

## 4. 像素还原的结果与边界

涉及文件：`viewer/index.html`、`viewer/src/hud-workspace.css`（主要）、`main.ts`、
`data-catalog-panel.ts`、`connector-panel.ts`、`resource-package-panel.ts`、
`system-panel.ts`、`workflow-panel.ts`，以及 4 个 e2e 文件的断言。
新 CSS 用 `*-BEGIN/END` 注释块分段，并按 `data-view-mode` 限定作用域。

截图里能看到的：catalog、packages 的顶栏、左面板、列表、筛选卡片选中态、tag、按钮已经很接近稿。
各 agent 自报其余 tab 在 1440×900 下量过的几何也已对齐，但浅色主题我没有亲眼看过。

**有意不做（没有真实数据来源，不伪造）**
- layers：TARGET LOCK、ORDER 读数、PAUSED 提示、「全选可见/对比重合/导入 MOC」按钮、
  SCAN STATUS 面板。球体是真实 WebGL 渲染，不是稿里的平面圆，CSS 改不了。
- catalog：稿里的覆盖格数、MAPPED/UNMAPPED/ERROR 计数、分页文字。
- system：AI Provider 的搜索框（没有对应接口）。

**保留了稿里没有的真实功能**：packages 的行选择复选框、详情抽屉、左侧筛选卡片、
同步失败提示；connectors 的详情抽屉与扫描记录/数据统计视图；catalog 阶段列旁的 ⓘ
（现有测试依赖它）。

**已知偏差**：按钮宽度有约 1–2px 的差；真实数据比样例长，名称会省略；
connectors 的「新增 Connector」按钮比稿宽约 1px，原因没查到。

## 5. 验证缺口（务必先补）

- 像素还原这一轮之后**没有重跑任何 e2e**。agent 起 Playwright 的 webServer 都超时了。
  被改过但未验证的断言：`hud-catalog.spec.ts`（行 span 数改为 6）、
  `data-catalog.spec.ts`（kicker 改为 `ASSET DETAIL`、connector 相关两条）、
  `agent-dock.spec.ts`（品牌副标题 `ASA · 用户数据工作区`）、`survey-layers.spec.ts`（宽度断言）。
- 之前的对照结果：在干净的 `HEAD`（`1814cf4`）上整套 e2e 是 **55 失败 / 36 通过**，
  带 11-11 收紧改动时是 39 失败 / 43 通过。失败多为测试环境（没有真实 API）和过期断言，
  我没有逐条修。像素还原后需要重新对照，不能默认回归为零。
- 浅色主题：像素还原后未做人工并排目检。
- Aladin 钻取回归：没有在真实后端上重跑。
- 浏览器验证只做过 GET，没有对线上数据做创建、编辑、删除或应用。
- 已删除 `system` 页的 4 个元素 id：`system-status-badge`、`system-provider-count`、
  `system-mcp-count`、`system-connected-count`。grep 过 `viewer/` 和 `test/` 没有其他引用，
  这违反了「不改 id」的约束，提交说明里已写明。

## 6. 本机进程与临时资料（交接时快照，可能已变化）

先用 `ss -ltnp` 核对，不要假设仍存活。

| 端口 | 进程 | 用途 |
|---|---|---|
| `127.0.0.1:5210` | Vite dev（pid 3302238） | 真实应用，代理 zjlab dev API，仅本机可访问 |
| `127.0.0.1:5191` | `python3 -m http.server`（pid 3298396） | 设计稿静态服务，根目录是 `docs/mockups/hud-v3` |
| `10.15.49.212:4173` | `vite preview`（pid 3099032） | 11-10 遗留，**会代理真实 dev，非只读** |

- 截图脚本在 `/tmp/ws-shots/`：`m.cjs <tab> <dark|light> [mock|live|both]` 是正确的版本
  （给设计稿补字体、用 `astro-workspace:theme:v1` 设置主题）；`cmp.cjs` 渲染设计稿时没有字体，
  浅色主题的 key 也不对，不要用它。
- 本地镜像 `...asa-workspace:0.0.1-dev-20261111-hud-r1` 仍在 podman 缓存里，已推送到仓库。
- 构建镜像时容器内 `npm ci` 直接构建会崩，需要
  `podman build --network=host --build-arg NPM_REGISTRY=https://registry.npmmirror.com`
  并清空代理环境变量。
- e2e 临时配置放在仓库外会找不到 `@playwright/test`，要把配置文件放在仓库根目录，
  用完删除；浏览器用 `/snap/bin/chromium`，`webServer` 会占 5174 端口。

## 7. 工作树保护

- `.claude/settings.json` 被删除、`.gitignore` 多了两行，**不属于本轮实现**，不要恢复也不要提交。
- 提交时只暂存第 4 节列出的文件。

## 8. 建议的下一步（按顺序）

1. 重跑相关 e2e（`agent dock`、`catalog details`、`filtering, context`、`native create`、
   `state filters show real counts`、`light theme keeps`，以及 `data-catalog` 与 `survey-layers`），
   修掉因 DOM 改动而失效的断言，并与 `HEAD` 基线重新对照。
2. 对 6 个 tab 的浅色主题做并排目检，补上仍可见的版式差异。
3. 显式暂存后提交像素还原改动，不 push。
4. 构建新镜像（tag 例如 `0.0.1-dev-20261112-hud-r2`）并推送，再请用户授权
   `helm -n asa-workspace upgrade asa charts/asa-workspace --reuse-values --set image.tag=<tag> --wait --timeout=10m`。
5. 升级后只读验证：pod、`/healthz`、线上 bundle 与本地哈希一致、`/api/scanning` 仍为 paused，
   再在真实页面上手动看 Aladin 钻取。
6. 回滚：`helm -n asa-workspace rollback asa 151 --wait`（回到 `1b8d588`），
   或回到 rev 150。
