# Ping2Pixel // ZBP-204 零载荷延迟谱猜角色

基于纯 **HTTP `204 No Content`（响应体严格 `0 B`）** 毫秒级时间调制原理的互动猜角色网页、拖拽制谱工坊、独立 `.zbp` 解码器与离线批处理工具链。零构建工具、零外部 CSS/JS CDN 依赖（`index.html` + `assets/style.css` + 模块化 `assets/js/`），直接推送至 GitHub Pages 即可部署，断网双击亦可完整渲染。

> **在线体验**：https://azwosile.github.io/ping-to-pixel/  
> **文档导航**：[项目全景介绍 PROJECT_INTRO.md](./PROJECT_INTRO.md) · [运维与工程交接 HANDOFF.md](./HANDOFF.md) · [审查台账与演进路线 ROADMAP.md](./ROADMAP.md)

---

## 核心特性

- **四层渐进显影 + 哈夫曼零延迟重映射**：按 `L1 (64px) → L2 (128px) → L3 (256px) → L4 (原比例 ≤768px)` 分层编码 WebP，64 B 分块附带 CRC32；统计每层 4-bit 符号频率，将最高频符号映射到 `0ms` 延迟槽。
- **双格式向后兼容**：完整支持紧凑十六进制 **v3**（`S:<hex>`，体积缩减 ~78%）与经典毫秒文本 **v2**（`C:<ms,...>`），并内置严格格式、行序、MIME、映射全排列与逐块 CRC32 校验。
- **60fps `ImageData` 显影引擎**：支持 4 种显影模式——`scanline`（逐行扫描 + 光标）、`scatter`（随机星尘）、`spiral`（中心向外扩散）、`edge_in`（L1 糊底 + L2–L4 边缘向中心收缩防秒杀）；采用 L1 缓存友好的 4096 桶计数排序（`768×768` `< 10ms`）。
- **F12 真实 `HTTP 204` 网络流与诚实 ARQ 遥测**：支持通过本地 Service Worker（`sw.js`）或香港 ECS / Worker `/zbp204` 端点发出真实 `HTTP 204 No Content（0 B）` 毫秒延迟请求；高抖动下触发 4 次指数退避 ARQ 后启用容错兜底，如实独立统计 `CRC OK · ARQ · Fallback`。
- **204 角色智能题库与高区分度计分**：共享 `roster.json`（**36 部作品、204 位实测验活女角色**），按作品均衡轮转 + 近期 30 题去重 + 高相似发色/发型/瞳色干扰项；采用按清晰度层的悬殊阶梯计分（`L1 1600→1200` 至保底 `80`）+ 显影难度倍率 + 连胜阶梯（最高 `×2.2`）+ `SSS/S/A/B/C` 评级与单条中文线索提示（`-30%`）。
- **白天 / 黑夜双主题与完整工具闭环**：内置明亮冷银画廊与暗室显影双主题（示波器与画布同步换肤）、可折叠 204 遥测栏、拖拽/粘贴制谱工坊与独立 `.zbp` 无损解码器。

---

## 快速开始

### 方式 1：GitHub Pages 或本地 HTTP 服务（推荐）

直接访问在线地址 https://azwosile.github.io/ping-to-pixel/ ，或在仓库根目录启动本地静态服务：

```bash
python -m http.server 8000
```

浏览器打开 `http://localhost:8000` 后：
- 自动加载 `roster.json`（204 位角色）与 `zbp_pack/manifest.json`（24 道内置 v2 `.zbp` 题目），默认走内置 `.zbp` 按需懒加载与后台预读，点击 **「下一题」** 或按 **`Space`** 即刻开玩。
- 点击顶栏 **「Danbooru 实时」** 即可一键切至 204 角色无限实时抽图（内置默认香港 ECS 代理 `https://47-243-160-24.sslip.io`，也可在右上角 **「设置」** 替换或点击「测试连通」）。

### 方式 2：直接双击 `index.html`（`file://` 离线打开）

受浏览器 `file://` 安全策略限制，页面无法 `fetch` 本地 `roster.json` 与 `zbp_pack/manifest.json`（内存保留 12 位兜底角色）：
- 页面会自动切至 `.zbp` 模式并给出离线引导；点击右上角 **「设置 → 导入本地 .zbp 文件」** 全选 `zbp_pack/` 下的文件即可离线畅玩。
- 样式采用纯手写本地 `assets/style.css`，无外部 CDN 依赖，断网双击亦可完整渲染白天 / 黑夜双主题。

---

## 玩法操作、制谱工坊与解码器

### 猜角色控制与快捷键

- **作答**：点击选项卡片，或按键盘 **`1`–`4`** / **`A`–`D`** 抢答。
- **下一题**：点击「下一题」或按 **`Space`**。
- **单条线索提示**：点击「提示 -30%」或按 **`H`** 解锁 1 条清洗后的中文视觉线索（过滤噪声 tag，本题得分按 **`×0.7`** 结算）。
- **停止 / 解锁原图**：点击「停止」立即终止解码并清除残留扫描线；作答后点击「解锁原图」直出 L4 高清图。
- **计分规则**：`L1 (1600→1200)`、`L2 (1050→750)`、`L3 (600→360)`、`L4 (260→100)`、全解码保底 `80`；叠加显影难度系数（`edge_in ×1.25`、`scatter ×1.1`，开局锁定防刷分）与连胜倍率（`×1.0 → ×2.2`），结算展示 `SSS / S / A / B / C` 评级与完整算式。
- **顶栏快捷操作**：「内置 `.zbp` ⇄ Danbooru 实时」一键切换题源；「收起 / 展开 204 遥测」切换沉浸画廊视图；「暗夜 / 白天」一键换肤；「设置」打开右侧偏好抽屉（管理代理、PG-13 开关、本地导入、清空记录与重置积分）。

### 在浏览器 `F12` 观察真实 `204` 流

1. 在右侧「显影与信道调制 → **F12 真实 204 网络流**」选择：
   - **本地 Service Worker 真实 204（默认）**：`sw.js` 拦截 `./zbp204` 按延迟返回真实 `HTTP 204 No Content（0 B）`。
   - **香港 ECS 公网真实 HTTP/2 204**：向代理服务器 `/zbp204` 发起真实跨公网 `204` 请求。
2. 按 **`F12` → `Network`（网络）**，在筛选框输入 **`zbp204`** 后开始任意一题，即可实时观测 `204` 状态码、`0 B` 响应体与毫秒级延迟瀑布条。

### 制谱工坊（Encoder）与独立解码器（Decoder）

- **制谱工坊**：支持**拖拽图片到左侧预览框**、点击选图、`Ctrl+V` 粘贴剪贴板图片或从 Danbooru 随机拉图；自动校验选项非空去重并洗牌，导出 v3（`zbp-v3-*.zbp`）或 v2（`zbp-v2-*.zbp`）文件、复制片段或立即试玩。
- **解码器**：支持拖拽/点击上传 `.zbp` 或直接粘贴文本，逐块验证 CRC32 后展示元数据（答案默认防剧透隐藏）、`L1–L4` 逐层缩略图预览、下载还原原图，以及一键送去猜角色试玩或加入本地题池。

---

## 离线批量制谱工具链（`build_danbooru_zbp_pack.py`）

从 `roster.json` 按作品均衡抽样抓取高分健康单人女角色图，批量导出 `.zbp` 与 `manifest.json`（仅依赖 `pillow`）：

```bash
pip install pillow
python build_danbooru_zbp_pack.py --count 32 --max-dim 768 --min-score 10 --out ./zbp_pack
```

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `--roster` | `./roster.json` | 共享角色配置 JSON 路径 |
| `--out` | `./zbp_pack` | 输出目录（成功生成后安全清理残留旧题包） |
| `--count` | `32` | 最多生成的题目数量（须 `> 0`，遇跳过/异常自动递补） |
| `--max-dim` | `768` | L4 最长边像素上限（须 `>= 64`，透明通道合成至 `#070b14`） |
| `--min-score` | `10` | 优先筛选的最低 Danbooru 评分（须 `>= 0`） |
| `--delay` | `0.5` | 请求礼貌间隔秒数（须 `>= 0`，含 429/5xx 指数退避重试） |
| `--strict-g` | `False` | 仅允许 `rating:g`（默认允许全年龄 `g` 与轻度敏感 `s`） |
| `--v2` | `False` | 导出经典逗号毫秒 v2 格式，默认输出紧凑十六进制 v3 |

> 预置题包说明：当前仓库 `zbp_pack/` 完整保留了 24 个向后兼容 v2 `512×512` `.zbp` 文件，并在 `manifest.json` 中补齐 `version: 2`、`format: "v2"` 与逐题 `cp`/`series`/`dims` 元数据。

---

## Danbooru 跨域代理部署（自建 VPS 或 Cloudflare Worker）

### 方式 A：自建海外 VPS 代理（`vps-proxy/`，推荐配合 GitHub Pages）

适用于 Ubuntu 22.04+（如香港阿里云 ECS），零第三方依赖，直接复用 `cloudflare-worker/worker.js` 的全部安全白名单规则，并内置单 IP 限流（代理 120 次/分、`/zbp204` 600 次/分）与 64 MB 内存 LRU 缓存：

1. 将免费域名（如 `<IP短横线>.sslip.io` 或 `xxx.duckdns.org`）指向 VPS 公网 IP，并在安全组放行 `TCP 80` 与 `TCP 443`。
2. 在 VPS 安装 Node.js 20+ 与 Caddy，参考 `vps-proxy/ping2pixel-proxy.service` 以 `systemd` 守护 `vps-proxy/server.mjs`（仅监听 `127.0.0.1:8787`，配置 `ALLOWED_ORIGINS=https://azwosile.github.io`）。
3. 参考 `vps-proxy/Caddyfile.example` 配置自动 HTTPS 反代。

### 方式 B：Cloudflare Worker（`cloudflare-worker/worker.js`）

1. 在 Cloudflare **Workers & Pages → Create Worker** 粘贴 `cloudflare-worker/worker.js` 并部署。
2. 在 Worker **Settings → Variables** 设置 `ALLOWED_ORIGINS`（如 `https://azwosile.github.io,http://localhost:8000`）。
3. 在网页右上角 **「设置」** 填入 Worker URL 并点击「测试连通」。

### 安全策略基线
- **健康检查 vs 代理请求**：配置 `ALLOWED_ORIGINS` 后，根路径 `GET /` 或 `HEAD /` 健康检查返回 `200 { "ok": true }`；所有 `?url=` 代理请求与 `/zbp204` 请求必须携带白名单 `Origin`（缺失或非法返回 `403`）。
- **分域名路径白名单**：仅允许 `https:`、无自定义端口、无 URL 凭证，限定 `danbooru.donmai.us` 仅 `/posts.json` 与 `/posts/<id>.json`，`cdn.donmai.us` 仅 `/data/`、`/original/`、`/sample/`（拦截路径穿越）。
- **防外跳与错误不缓存**：强制 `redirect: "manual"` + `15s` 超时（30x/异常返回带 CORS 头的 `502`）；非 2xx 强制 `Cache-Control: no-store`；剥离上游 `Access-Control-*`、`Set-Cookie*` 与自动解压残留的 `Content-Encoding`。

---

## 自动化测试验证

```bash
# 1. 编解码、204 角色库、24 题包兼容、制谱脚本及 Playwright Chromium E2E 测试
pytest -v tests/test_zbp_codec_and_pack.py tests/test_frontend_e2e.py

# 2. Cloudflare Worker 与 VPS 代理安全策略、/zbp204 端点、限流及缓存单元测试
node --test tests/test_worker.mjs tests/test_vps_proxy.mjs
```
