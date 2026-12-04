# Ping2Pixel // ZBP-204 零载荷延迟谱猜角色

基于纯 **HTTP `204 No Content`（响应体严格 `0 B`）** 毫秒级时间调制原理的互动猜角色网页、制谱工坊与离线 `.zbp` 批处理工具链。零构建工具、零外部 CSS CDN 依赖（`index.html` + `assets/style.css` + 模块化 `assets/js/`），直接推送至 GitHub Pages 即可部署，断网离线亦可完整渲染。

> 在线体验（GitHub Pages）：https://azwosile.github.io/ping-to-pixel/  
> 相关文档：[项目交接与验证记录 HANDOFF.md](./HANDOFF.md) · [审查问题台账与演进路线 ROADMAP.md](./ROADMAP.md)

---

## 核心特性

- **四层渐进显影 + 哈夫曼零延迟重映射**：按 `L1 (64px) → L2 (128px) → L3 (256px) → L4 (原比例/512px)` 分层编码 WebP，64B 分块附带 CRC32；统计每层 4-bit 符号频率，将最高频符号映射到 `0ms` 延迟槽。
- **双格式向后兼容**：同时支持紧凑十六进制 **v3**（`S:<hex>`）与经典毫秒文本 **v2**（`C:<ms,...>`），并内置严格格式、行序与逐块 CRC32 校验。
- **60fps `ImageData` 显影引擎**：支持 4 种显影模式——`scanline`（逐行扫描 + 霓虹光标）、`scatter`（随机星尘）、`spiral`（中心向外扩散）、`edge_in`（L1 模糊全图打底 + L2–L4 边缘向中心渐进锐化）。
- **诚实 204 信道遥测**：提供 16 槽延迟示波器与 `Network // 204` 瀑布流（`Body: 0 B`）；高抖动下触发 4 次指数退避 ARQ 后启用容错兜底防止卡死，并如实独立统计 `CRC OK: X · ARQ: Y · Fallback: Z`（不再将兜底块混入 `CRC OK`）。
- **智能出题与相似干扰项**：共享 `roster.json`（36 部作品、204 位实测验活女角色），按作品均衡轮转 + 近期 30 题去重；按发色/发型/瞳色/同作品加权匹配高相似干扰项并经 Fisher-Yates 洗牌。
- **F12 真实 HTTP 204 网络流**：支持通过本地 Service Worker（`sw.js`）或香港 ECS / Worker `/zbp204` 端点发出真实 `HTTP 204 No Content`（`0 B` Body）毫秒延迟请求，打开浏览器 `F12 → Network` 筛选 `zbp204` 即可直接观测。
- **独立 `.zbp` 解码器**：支持拖拽或粘贴任意 v2/v3 `.zbp` 文件，逐块验证 CRC32、查看 L1–L4 逐层还原图、下载无损原图，或一键送去猜角色试玩 / 加入本地题池。

---

## 快速开始（两种开箱即用方式）

### 方式 1：本地 HTTP 服务或静态托管（推荐）

在仓库根目录启动任意静态 HTTP 服务（或直接推送至 GitHub Pages）：

```bash
python -m http.server 8000
```

浏览器打开 `http://localhost:8000` 后：
- 自动加载 `roster.json`（204 位角色）与 `zbp_pack/manifest.json`（24 道内置 v2 `.zbp` 题目）。
- 未配置 Cloudflare Worker 时**自动默认切至 `.zbp` 题池**，按需懒加载当前题目并在后台预读下一题，零配置即可直接点击「🎲 下一题」畅玩。
- 也可在仓库 **Settings → Pages** 选择 `main` 分支根目录免费托管上线。

### 方式 2：直接双击 `index.html`（`file://` 离线打开）

受浏览器 `file://` 安全策略限制，页面无法通过 `fetch` 读取本地 `roster.json` 与 `zbp_pack/manifest.json`（此时内存仅保留 12 位兜底角色）：
- 页面会自动默认切换至 **`.zbp` 模式**，并在画布、顶栏与弹窗中提示引导。
- 点击右上角 **「设置 → 导入本地 .zbp 文件」**，全选 `zbp_pack/` 下的 `.zbp` 文件即可离线畅玩；或按方式 1 使用 `python -m http.server` 启动。
- 样式已改为纯手写本地 `assets/style.css`，无外部 CDN 依赖，断网双击亦可完整渲染明亮画廊界面。

---

## 玩法操作、快捷键与制谱工坊

### 猜角色控制与快捷键

- **作答**：点击选项卡片，或按键盘 **`1`–`4`** / **`A`–`D`** 抢答。
- **下一题**：点击「🎲 下一题」或按 **`Space`**。
- **提示**：点击「💡 提示」或按 **`H`** 解锁 1 条清洗后的单条线索（本题最终得分按 **`×0.7`（-30%）** 结算）。
- **停止**：点击「**停止**」立即终止当前解码循环并清除画面残留扫描线（不可恢复，按 `Space` 开始下一题）。
- **解锁原图**：作答后出现「**⚡ 解锁原图**」，点击可立即直出 L4 清晰原图并同步更新 HUD。
- **信道调制**：通过「并发（`8–64`）」「倍速（`1x–30x`，基于 ~16ms 帧时间预算累加器）」「抖动（`0–12ms`）」滑块或「⚡ 踢路由器」（注入 1.8s 突发抖动）实时观察 ARQ 与解码速度变化；右上角 `🔇`/`🔊` 切换音频提示。
- **一键切换题源**：顶栏常驻 **「内置 `.zbp` ⇄ Danbooru 实时」** 分段开关；已配置代理时一键秒切，未配置时自动打开设置引导并支持点击「测试连通」验证代理状态。
- **白天 / 黑夜双主题**：点击顶栏「暗夜 / 白天」按钮一键切换明亮画廊与暗室显影主题（自动记忆至本地，示波器与画布同步换肤）。
- **可折叠 204 遥测栏**：点击顶栏「收起 / 展开 204 遥测」可在沉浸式画廊猜角色与完整示波器/204 瀑布流控制台之间自由切换。
- **作品专场筛选**：`全作品` 下拉框仅在 **Danbooru 实时 API** 模式下启用；在 `.zbp` 模式下会自动禁用并提示原因。
- **计分规则**：采用按清晰度层的**悬殊阶梯分段制**——`L1 (1600 → 1200)`、`L2 (1050 → 750)`、`L3 (600 → 360)`、`L4 (260 → 100)`、全图解码完成保底 `80`；叠加显影难度系数（`edge_in ×1.25`、`scatter ×1.1`，开局锁定防刷分）、连胜倍率（`×1.0 → ×2.2`）与提示折扣（`×0.7`），结算时展示 `SSS / S / A / B / C` 评级与完整算式。

### 制谱工坊（Encoder Workshop）与解码器（Decoder）

切换到顶部 **「制谱工坊」** 标签页即可制作自定义 `.zbp` 题目：
1. **拖拽图片到左侧预览框**、点击选图、`Ctrl+V` 粘贴剪贴板图片（自动保持原比例、最长边 ≤768px），或点击「随机拉图」（从 Danbooru 拉取并自动填充近似干扰项）。
2. 填写正确答案与 3 个互不重复的非空干扰项（生成时自动对 `META.choices` 执行 Fisher-Yates 洗牌）。
3. 勾选或取消「紧凑 v3 格式」后点击「生成延迟谱」：
   - 勾选导出紧凑 **v3**（`S:<hex>`，文件名 `zbp-v3-*.zbp`）；
   - 取消勾选导出经典 **v2**（`C:<ms>`，文件名 `zbp-v2-*.zbp`）。
4. 支持预览与「复制片段」、「下载 .zbp」或点击「**立即试玩**」直接进入解码抢答。

切换到顶部 **「解码器」** 标签页，可拖入 `.zbp` 文件或粘贴文本，执行严格 CRC32 校验后查看 `L1–L4` 逐层图像与元数据、下载还原原图，或一键送去试玩 / 加入本地题池。

### 在浏览器 F12 中观察真实 `204` 流

1. 在 HTTP / HTTPS 页面打开右侧「显影与信道调制 → **F12 真实 204 网络流**」：
   - **本地 Service Worker 真实 204（默认推荐）**：由 `sw.js` 拦截同源 `./zbp204` 并按槽位延迟返回真实 `HTTP 204 No Content`（`0 B` 响应体）。
   - **香港 ECS 公网真实 HTTP/2 204**：向代理服务器 `/zbp204` 发起真实跨公网 `204` 延迟请求。
2. 按 **`F12` → `Network`（网络）**，在筛选框输入 **`zbp204`**，开始任意一题即可实时看到状态码 **`204`**、`0 B` 响应体与毫秒级延迟瀑布条。

---

## 离线批量制谱工具链（`build_danbooru_zbp_pack.py`）

用于从 `roster.json` 按作品均衡抽样并向 Danbooru 抓取高分健康单人女角色图，批量导出 `.zbp` 与 `manifest.json`（仅依赖 `pillow`）：

```bash
pip install pillow
python build_danbooru_zbp_pack.py --count 32 --max-dim 768 --min-score 10 --out ./zbp_pack
```

### 全部 CLI 参数说明

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `--roster` | `./roster.json` | 共享角色配置 JSON 路径 |
| `--out` | `./zbp_pack` | 输出目录（成功生成后会安全清理残留旧题包） |
| `--count` | `32` | 最多生成的题目数量（须 `> 0`，遇跳过/异常自动从池中递补） |
| `--max-dim` | `768` | L4 最长边像素上限（须 `>= 64`，按原图比例缩放，含透明通道合成为 `#070b14`） |
| `--min-score` | `10` | 优先筛选的最低 Danbooru 评分（须 `>= 0`） |
| `--delay` | `0.5` | API 请求之间的礼貌间隔秒数（须 `>= 0`，含 429/5xx 指数退避重试） |
| `--strict-g` | `False` | 仅允许 `rating:g`（默认允许全年龄 `g` 与轻度敏感 `s`） |
| `--v2` | `False` | 导出经典逗号毫秒 v2 格式（`C:<ms>`），默认输出紧凑十六进制 v3（`S:<hex>`） |

> **预置题包说明**：当前仓库 `zbp_pack/` 按兼容策略（`Q1A`）完整保留了原有 **24 个 v2 `512×512` `.zbp` 文件**（`quiz_01..24_*.zbp`），并在 `zbp_pack/manifest.json` 中补全了 `version: 2`、`format: "v2"` 及每题的 `cp`、`series`、`dims: [512, 512]` 元数据以支持作品防连抽。如需替换为原比例紧凑 v3 题包，可按上述命令重跑生成（详见 [ROADMAP.md](./ROADMAP.md)）。

---

## Danbooru 跨域代理部署（自建 VPS 或 Cloudflare Worker）

若需启用网页内的 **「Danbooru 实时 API」** 无限随机抽题模式，需提供一个带 CORS 头的 HTTPS 代理（支持以下任一方式）：

### 方式 A：自建海外 VPS 代理（`vps-proxy/`，推荐配合 GitHub Pages）

适用于 Ubuntu 22.04+（如香港阿里云 ECS），零第三方依赖，直接复用 `cloudflare-worker/worker.js` 的全部域名/路径/Origin 白名单与防重定向校验，并内置单 IP 限流与内存缓存以节省服务器流量：

1. 将免费子域名（如 `your-proxy.duckdns.org`）解析到 VPS 公网 IP，并在安全组放行 `80/tcp` 与 `443/tcp`。
2. 在 VPS 上安装 Node.js 20+ 与 Caddy，参考 `vps-proxy/ping2pixel-proxy.service` 启动 `vps-proxy/server.mjs`（监听 `127.0.0.1:8787`，设置 `ALLOWED_ORIGINS=https://azwosile.github.io`）。
3. 参考 `vps-proxy/Caddyfile.example` 配置自动 HTTPS 反代，随后在网页右上角 **「⚙️ 设置」** 填入 `https://your-proxy.duckdns.org` 并切至「Danbooru 实时 API」。

> 注意：GitHub Pages 运行在 `HTTPS` 下，代理地址也必须为 `HTTPS`（否则会被浏览器 Mixed Content 拦截）；`ALLOWED_ORIGINS` 只需填写站点 Origin（`https://azwosile.github.io`，不含仓库子路径）。

### 方式 B：Cloudflare Worker（`cloudflare-worker/worker.js`）

1. 在 Cloudflare **Workers & Pages → Create Worker** 粘贴 `cloudflare-worker/worker.js` 并部署。
2. **强烈建议**在 Worker **Settings → Variables** 设置 `ALLOWED_ORIGINS`（逗号分隔，例如 `https://azwosile.github.io,http://localhost:8000`）。
3. 在网页右上角 **「⚙️ 设置」** 填入 Worker URL 并切至「Danbooru 实时 API」。

### 内置防滥用与缓存规则（按 `Q3A` 严格策略）

- **健康检查 vs 代理请求**：配置 `ALLOWED_ORIGINS` 后，无 `?url=` 参数的根路径 `GET /` 或 `HEAD /` 健康检查仍返回 `200 { "ok": true }`（允许无 `Origin`）；**所有带 `?url=` 的代理请求必须携带白名单内的 `Origin`**，缺失或不在白名单内一律返回 `403`。
- **分域名路径白名单**：仅允许 `https:`、无自定义端口、无用户名密码，且严格限定域名与路径：
  - `danbooru.donmai.us`：仅 `/posts.json` 与 `/posts/<id>.json`
  - `cdn.donmai.us`：仅 `/data/`、`/original/`、`/sample/` 前缀（拦截路径穿越 `..` 与 `\`）
- **防重定向逃逸与错误不缓存**：上游请求强制 `redirect: "manual"`（遇到 30x 跳转返回带 CORS 头的 `502`）并设 `15s` 超时；仅缓存 `200–299`（CDN 图片 86400s / API 300s），`300–599` 严格 `cacheTtlByStatus = 0` 且返回 `Cache-Control: no-store`，并剥离上游 `Access-Control-*` 与 `Set-Cookie*` 头。

---

## 自动化测试验证

仓库在 `tests/` 下提供了完整的离线单元测试、Worker 逻辑测试与 Playwright Chromium 端到端测试：

```bash
# 1. 编解码、现有 24 题兼容校验、制谱脚本及前端 Playwright E2E 测试
pytest -q tests/test_zbp_codec_and_pack.py tests/test_frontend_e2e.py

# 2. Cloudflare Worker 与 VPS 代理安全策略、限流及缓存单元测试（Node.js 内置测试运行器）
node --test tests/test_worker.mjs tests/test_vps_proxy.mjs
```
