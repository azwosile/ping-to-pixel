# ZBP-204 全项目审查台账与后续演进方案（ROADMAP）

> 本文档依据 `Q6A` 决策落盘，严格为**纯文档交付物**（不涉及功能代码改动）。
> - **第一部分**对应 **R1 全项目审查与 R2 修复闭环**：完整记录协议与编解码（`PROT-*`）、前端交互与玩法（`FE-*`）、题库与制谱工具链（`PACK-*`）、部署脚本与文档（`DEPLOY-*`）四大维度共计 33 项问题的定位、根因、用户决策（`1A 2A 3A 4A 5aB 5bA 6A`）与最终处置状态。
> - **第二部分**对应 **R3 后续优化与扩展演进方案**：在不提前实装的前提下，系统梳理各扩展方向的核心价值、改造边界与兼容性影响、推荐优先级（`P0`/`P1`/`P2`）及实施顺序。
> - 关联文档：[使用说明 README.md](./README.md) · [项目交接 HANDOFF.md](./HANDOFF.md)

---

## 第一部分：全项目审查问题与处理台账（R1 / R2）

### 1. ZBP-204 协议与编解码流水线（`PROT-01` – `PROT-09`）

| ID | 位置（文件与函数/区域） | 问题描述与根因 | R5 决策 | 最终状态与落点 |
| :--- | :--- | :--- | :--- | :--- |
| `PROT-01` | `index.html` (`parseZBP`, `getValidDims`, `b64ToUtf8`) | 原 `parseZBP` 缺少输入校验：`LAYER` 未校验 5 段/MIME 白名单/正整数 `rawLength`/16 位不重复 `mapHex`；`S:` 未校验偶长度十六进制；`C:` 未校验严格整数与偶长度；未拦截重复 `META:`、乱序 `STEP:`、前置 `S:`/`C:`；未校验载荷总字节与各块 CRC32；`b64ToUtf8` 直接抛原生异常。 | — | **已修复**：`parseZBP` 全面强化格式、行序、`META.answer`/`choices`/`dims`、MIME 白名单、16 进制全排列、载荷长度一致性与全块 CRC32 预校验，失败统一抛出清晰中文错误。 |
| `PROT-02` | `index.html` (`decodeLayerInstant`, `runProgressive204Decode`, `btnRevealFull`) | `runProgressive204Decode` 硬编码 `job.ci * CHUNK_PAYLOAD` 计算偏移，非 64B 分块会错位；`decodeLayerInstant` 完全跳过 CRC32 校验；`btnRevealFull` 未捕获解码异常。 | — | **已修复**：`runProgressive204Decode` 改为按各块实际载荷累加生成 `chunkOffsets`；`decodeLayerInstant` 强制逐块校验长度与 CRC32；`btnRevealFull` 增加 `try/catch` 提示。 |
| `PROT-03` | `index.html` (`runProgressive204Decode`, `updateCrcHUD`, `#kpiCrc`) | 高抖动（`jitter=12ms`）或「踢路由器」时，136 符号块在 4 次 ARQ 退避后仍大概率 CRC 失败；原逻辑静默回退无噪声数据却虚假执行 `game.crcOk++`，导致遥测失真。 | **Q2A** | **已修复**：保留 4 次退避后的容错兜底以保证高抖动下不卡死，但不再计入 `crcOk`，新增 `game.arqFallbacks` 并在 `#kpiCrc` 诚实展示 `CRC OK: X · ARQ: Y · Fallback: Z`。 |
| `PROT-04` | `index.html` (`drawLayerBytesToCanvas`, `runProgressive204Decode`) | `drawLayerBytesToCanvas` 在 `await createImageBitmap` 后未复核 `runToken`，切题/停止/解锁原图时旧层图像可能异步覆盖新画布；`prepareImageDataReveal` 使用空 `catch` 吞掉异常导致黑屏空跑。 | — | **已修复**：`drawLayerBytesToCanvas` 新增 `expectedToken` 参数并在解码后校验与 `bmp.close()`；`prepareImageDataReveal` 异常记录日志并 toast 提示，同时保护层末渲染异常。 |
| `PROT-05` | `index.html` (`runProgressive204Decode`) | 原先每传输 1 个 chunk 强制 `await setTimeout(..., Math.max(16, ...))`，导致 `20x–30x` 高倍速与多并发失效，且每块均触发 `putImageData` + `drawImage`、音频振荡器与 DOM 插入。 | — | **已修复**：引入 ~16ms 帧时间预算累加器（`frameSimMs < 16` 内连续推进多个 chunk 并将像素提交、音频、`drawSlotHistogram`、瀑布流 DOM 插入节流至每帧至多一次）。 |
| `PROT-06` | `index.html` (`buildPixelOrder`) | `spiral` / `edge_in` 对 `768×768`（589,824 像素）调用 `Uint32Array.sort(jsComparator)` 触发千万级跨界回调，实测耗时 `95.2 ms` 造成开局掉帧。 | — | **已修复**：改为 16-bit（`65536` 桶）量化计数排序，保持严格 `0..n-1` 排列，`768×768` 耗时降至 `< 20ms`（E2E 测试实测通过）。 |
| `PROT-07` | `index.html` (`getValidDims`, `runProgressive204Decode`, `drawLayerBytesToCanvas`) | `meta.dims` 缺少正整数校验；`#kpiLayer` 取自硬编码 `LAYER_SPECS`（L4 显示 `768px`），与预置 `512×512` 题包及非正方形原图尺寸矛盾。 | — | **已修复**：新增 `getValidDims` 严格校验正整数二元组；`#kpiLayer` 改为展示当前图层实际像素分辨率（如 `L4 · 512×512`）。 |
| `PROT-08` | `build_danbooru_zbp_pack.py` (`to_rgb_dark_bg`), `index.html` (`canvasToBytes`) | 含透明通道（RGBA/PA）立绘直接转 RGB 或前端降级 JPEG 时会产生纯黑背景破坏暗色轮廓。 | — | **已修复**：Python 端 `to_rgb_dark_bg` 先将透明通道 alpha 合成到 `#070b14` 再转 RGB；前端仅在浏览器不支持 WebP 降级 JPEG 时于 `#070b14` 画布合成（保留 WebP RGBA）。 |
| `PROT-09` | `index.html`, `build_danbooru_zbp_pack.py` | Web Worker 离线程编解码、真实 HTTP `204` 实验端点、多图打包 `.zbpk` 归档格式。 | — | **归入后续扩展方案**（见第二部分 `PROT-09`，优先级 `P1`）。 |

---

### 2. 前端交互与玩法机制（`FE-01` – `FE-11`）

| ID | 位置（文件与函数/区域） | 问题描述与根因 | R5 决策 | 最终状态与落点 |
| :--- | :--- | :--- | :--- | :--- |
| `FE-01` | `index.html` (`pushWaterfall`, `renderQuizChoices`) | 原先将 `.zbp` 文件中的 `META.choices` 与 `LAYER` 名称直接拼接进 `innerHTML`，导入恶意 `.zbp` 会触发 DOM XSS。 | — | **已修复**：全面改为 `document.createElement` + `textContent`，彻底消除 `innerHTML` 注入点（已由 `test_xss_prevention_and_duplicate_zbp_import_dedup` 验证）。 |
| `FE-02` | `index.html` (`ensureZbpLoaded`) | 首次 `fetch` 或 `parseZBP` 失败后，`item.loadingPromise` 保持 rejected 状态不清理，后续再次抽到该题永久无法重试。 | — | **已修复**：在 `.catch` 中重置 `item.loadingPromise = null` 后重新抛出错误，支持再次抽题重试。 |
| `FE-03` | `index.html` (`prepareRoundReset`, `drawNextRandomQuiz`, `runProgressive204Decode`, `handleAnswer`) | 异步抽题开始前未清空 `game.pkg` 与递增 `runToken`，拉取失败时仍可对上一题按键计分；开局首块到达前 HUD 残留旧数；L4 结束后作答 `#liveDecayBadge` 不更新为「已结算」。 | — | **已修复**：抽离 `prepareRoundReset` 在加载前立即终止旧任务、置 `game.pkg = null` 并清空选项/按钮；`runProgressive204Decode` 开局立即归零 HUD；`handleAnswer` 立即将 `#liveDecayBadge` 置为 `已结算`。 |
| `FE-04` | `index.html` (`#btnPlayStop` HTML 与点击事件) | 按钮文案写作「暂停」，实际执行不可恢复的终止操作（`runToken++`、`running=false`），且 `scanline` 模式下会残留青色扫描线。 | **Q5aB** | **已修复**：按 R2 纯缺陷修复原则，将按钮更名为「停止」，并在停止时用干净的 `activeReveal.workCanvas` 重绘覆盖残留扫描线；可选真暂停状态机归入扩展方案。 |
| `FE-05` | `index.html` (`resolveRosterCp`, `syncSeriesFilterState`, `boot`, `zbpFileInput`) | `manifest.json` 缺少 `cp` 导致全部落入 `'pack'` 桶、作品均衡失效；`.zbp` 模式下 `#selSeriesFilter` 未禁用且 `boot()` 未同步状态。 | **Q1A** | **已修复**：`manifest.json` 已补全 `cp`/`series`/`dims`；前端新增 `resolveRosterCp` 按 `ROSTER` 兜底映射 `cp`；新增 `syncSeriesFilterState()` 在 `.zbp` 模式下禁用作品筛选并更新提示。 |
| `FE-06` | `index.html` (`zbpFileInput` change 事件) | 重复导入同名本地 `.zbp` 文件时直接数组拼接，导致 `zbpDeck` 出现重复条目。 | — | **已修复**：导入时使用 `Map` 按 `id`（`local:<fileName>`）去重覆盖后再均衡洗牌。 |
| `FE-07` | `index.html` (Encoder Workshop：`encFileInput`, `btnEncRandomDanbooru`, `btnBuildZbp`, `btnDownloadZbp`, `btnCopySnippet`, `btnTestMyZbp`) | 本地上传缺 `onerror` 反馈且未清空 `value` 与残留 `encMetaSeries`/`encMetaCp`；生成时未保留拉图元数据、未校验空/重复选项且 `choices[0]` 恒为答案；下载文件名写死 `zbp-v3-`；`btnTestMyZbp` 未互斥 `game.loading`；复制剪贴板降级不稳。 | — | **已修复**：全部 5 项均已修复（本地上传清 `value` 与残留元数据、增加 `onerror`、`btnBuildZbp` 校验 4 项非空且互不重复并 `fisherYatesShuffle` 洗牌、`btnDownloadZbp` 按格式区分 `zbp-v3-`/`zbp-v2-`、剪贴板优先 `navigator.clipboard` 并安全降级）。 |
| `FE-08` | `index.html` (`btnRevealFull`) | 点击「⚡ 解锁原图」后 `#kpiLayer` 仍停留在旧层名，且未包裹 `try/catch`。 | — | **已修复**：同步更新 `#kpiLayer` 为 `'原比例高清'`、更新阶梯与进度条至 100%，并增加 `try/catch` 错误提示。 |
| `FE-09` | `index.html` (`#danbooruPoolLabel`, `boot`, 设置项) | ① 静态标签写死 `128 角色`（实际 131）；② `file://` 双击跳过 `fetch` 且停在必然失败的 `danbooru` 模式，强依赖 Tailwind CDN；③ 滑块与设置未做 `localStorage` 持久化。 | **Q4A** | **部分已修复，扩展项归入后续方案**：① 文案已修正为 `131 角色`；② `file://` 下自动默认切至 `.zbp` 模式并在画布/顶栏/Toast 给出导入或 HTTP 启动引导（保留 Tailwind CDN）；③ 设置持久化归入 `FE-11`（`P2`）。 |
| `FE-10` | `index.html` (`prepareImageDataReveal`, `buildPixelOrder`) | `edge_in`（防秒杀）模式在 L1 完成后全图糊底显示，L2–L4 在其上由外向内锐化，中心轮廓仍可见。 | **Q5bA** | **已确认保持现状**：维持 L1 全图糊底 + L2–L4 由外向内渐进锐化；强遮罩变体作为可选玩法扩展归入后续方案。 |
| `FE-11` | `index.html` | 本地历史战绩统计与错题复盘、自定义挑战分享、移动端触控与 Web Audio 反馈优化、参数 `localStorage` 持久化。 | — | **归入后续扩展方案**（见第二部分 `FE-11`，含 `P0`/`P1`/`P2` 分级）。 |

---

### 3. 题库（`roster.json`）与制谱工具链（`build_danbooru_zbp_pack.py`）（`PACK-01` – `PACK-07`）

| ID | 位置（文件与函数/区域） | 问题描述与根因 | R5 决策 | 最终状态与落点 |
| :--- | :--- | :--- | :--- | :--- |
| `PACK-01` | `zbp_pack/manifest.json`, `zbp_pack/quiz_01..24_*.zbp` | 预置 24 个 `.zbp` 为旧版 v2 `512×512` 格式（含 1 题 `score=0`），`manifest.json` 缺少 `version`/`cp`/`series`/`dims`/`format`，导致前端作品防连抽失效。 | **Q1A** | **已修复**：保留现有 24 个 `.zbp` 文件原样不变以维持完全兼容，为 `zbp_pack/manifest.json` 补全 `version: 2`、`format: "v2"` 及逐题 `cp`/`series`/`dims: [512, 512]`；v3 题包刷新列为后续可选事项。 |
| `PACK-02` | `build_danbooru_zbp_pack.py` (`main`, `http_get`, `write_manifest_atomic`) | 预先截断 `count` 个角色导致 `SKIP`/`ERR` 不递补；`http_get` 无 429/5xx 退避重试；错误与请求间隙缺 `delay` 节流；中断不写 `manifest.json`；缺少 CLI 参数边界校验。 | — | **已修复**：主循环改为全池均衡递补直到凑满 `--count`；`http_get` 增加 3 次指数退避（含 `Retry-After`）；所有路径统一补足 `delay`；每生成 1 题及 `finally` 原子写入 `manifest.json`；增加 `--count > 0`、`--max-dim >= 64`、`--min-score >= 0`、`--delay >= 0` 校验。 |
| `PACK-03` | `build_danbooru_zbp_pack.py` (`cleanup_stale_files`, `load_prior_manifest_files`, `main`) | 重复向同一 `--out` 生成较少题目时残留旧 `quiz_*.zbp` 孤儿文件，且序号固定 2 位在 `--count >= 100` 时对齐不一致。 | — | **已修复**：成功产出 `>= 1` 题时安全清理旧 `manifest.json` 记载或匹配 `^quiz_\d+_\d+\.zbp$` 的陈旧文件（不触碰用户其他文件）；序号按 `max(2, len(str(args.count)))` 动态补零。 |
| `PACK-04` | `build_danbooru_zbp_pack.py` (`parse_posts_json`, `fetch_character_image`), `index.html` (`fetchRandomDanbooruFemaleImage`) | 调用过滤前未校验 API 返回是否为列表（错误对象直接抛 `TypeError`/`AttributeError`）；首轮/次轮 `limit` 偏小易触发无序低分回退；前端图片 `fetch` 失败后对同 URL 发起冗余 `<img>` 请求。 | — | **已修复**：前后端均新增数组/列表校验并给出清晰 API 错误；前后端 `limit` 统一提升至 `100`；前端移除冗余同 URL `<img>` 回退，直接提示配置 Worker 或切回 `.zbp`。 |
| `PACK-05` | `build_danbooru_zbp_pack.py` (`main` L425-427) | `--max-dim > 768` 时 `meta.dims` 写入 `max_dim` 但 L4 仍被硬截断为 `768`，造成尺寸不一致。 | — | **已修复**：L4 的 `eff_edge` 统一采用 `args.max_dim`（L1–L3 按 `min(lsize, args.max_dim)` 钳位），保证 `meta.dims` 与 L4 实测像素严格一致。 |
| `PACK-06` | `roster.json` (L5, L34, L77 等) | ① `hsr` 布洛妮娅误标 `bronya_zaychik`（崩坏 3 tag）；② `kasane_teto` 缺 `drill_hair`、`hakurei_reimu` 缺 `ribbon` 导致特征孤立；③ 32 部作品中有 8 部仅 1 位角色。 | — | **部分已修复，扩展项归入后续方案**：① 已修正为 `bronya_rand`；② 已为 `kasane_teto` 补 `drill_hair`、为 `hakurei_reimu` 补 `ribbon`；③ 扩充单角色作品与外部题库导入归入后续扩展（`P1`）。 |
| `PACK-07` | `build_danbooru_zbp_pack.py` vs `index.html` | `tagWeight`、`pickSimilarDistractors`、`filterValidPosts`、`encodeLayerToDelays` 在 Python 与 JS 双端独立实现，存在漂移风险。 | — | **归入后续扩展方案**（见第二部分 `PACK-07`，优先级 `P2`）。 |

---

### 4. 部署脚本（`cloudflare-worker/worker.js`）与文档（`DEPLOY-01` – `DEPLOY-06`）

| ID | 位置（文件与函数/区域） | 问题描述与根因 | R5 决策 | 最终状态与落点 |
| :--- | :--- | :--- | :--- | :--- |
| `DEPLOY-01` | `cloudflare-worker/worker.js` (`isAllowedPathForHost`, `fetch`) | 未拦截非默认端口（`:8443`）与 URL 凭证（`user:pass@`）；未按域名收窄路径（任意反代风险）；`fetch` 未设 `redirect: "manual"` 可能跟随 30x 外跳。 | **Q3A** | **已修复**：拒绝非空 `port` 与 `username`/`password`；绑定分域名路径白名单（`danbooru.donmai.us` 仅 `/posts.json`、`/posts/<id>.json`；`cdn.donmai.us` 仅 `/data/`、`/original/`、`/sample/`）；设置 `redirect: "manual"` 并对 30x 返回带 CORS 头的 `502`。 |
| `DEPLOY-02` | `cloudflare-worker/worker.js` (`fetch`, `jsonResponse`) | 对 3xx/4xx/5xx 同样设置长达 86400s 的 CDN/浏览器缓存；`fetch` 缺超时与 `try/catch` 导致 1101 无 CORS 头；未剥离上游 `Access-Control-*`/`Set-Cookie*`；`HEAD`/`204`/`304` 未置空响应体。 | — | **已修复**：改用 `cacheTtlByStatus: { "200-299": cacheTtl, "300-599": 0 }` 且非 2xx 强制 `Cache-Control: no-store`；包裹 `try/catch` + `AbortSignal.timeout(15000)` 返回 CORS 化 `502`；剥离上游 CORS/Cookie 头；`HEAD`/`204`/`304` 严格传 `null` body。 |
| `DEPLOY-03` | `cloudflare-worker/worker.js` (`buildCorsHeaders`, `fetch`) | 配置 `ALLOWED_ORIGINS` 时放行无 `Origin` 代理请求，且阻断检查早于健康检查；`OPTIONS` 缺 `Access-Control-Max-Age`。 | **Q3A** | **已修复**：先判断 `?url=` 参数——根路径 `/` 健康检查无 `Origin` 仍返回 `200`；带 `?url=` 的代理请求若缺少或不在 `ALLOWED_ORIGINS` 内一律返回 `403`；`OPTIONS` 补充 `Access-Control-Max-Age: 86400`。 |
| `DEPLOY-04` | `README.md` | 仍描述早期 v2 双击手动导入流程，未说明 HTTP 自动加载、v3/v2 参数、Worker 部署与完整快捷键。 | **Q4A** | **已修复**：已全面重写 `README.md`，准确说明 HTTP/GitHub Pages 自动加载与 `file://` 离线引导、玩法快捷键、CLI 参数、Worker 安全策略及测试命令。 |
| `DEPLOY-05` | `HANDOFF.md` | 原文未区分 `file://` 限制、未说明 `ALLOWED_ORIGINS` 边界与 `zbp_pack/` 保留 v2 补元数据现状，也缺少自动化测试记录。 | **Q1A / Q3A / Q6A** | **已修复**：已同步更新 `HANDOFF.md` 至当前最终仓态、Q1–Q6 决策及验证输出，并互链 `ROADMAP.md`。 |
| `DEPLOY-06` | `cloudflare-worker/`、仓库根目录 | 补充 `wrangler.toml`、Cloudflare Rate Limiting 配置与 GitHub Actions CI。 | — | **归入后续扩展方案**（见第二部分 `DEPLOY-06`，优先级 `P1`/`P2`）。 |

---

## 第二部分：后续优化与扩展演进方案（R3 Roadmap）

> 以下方案严格属于**未来演进规划**，当前仓库未实现相关新功能代码。建议按 **`P0 → P1 → P2`** 梯次推进，保持既有单文件零构建与 `.zbp` 双格式兼容性。

### 推荐实施顺序总览

1. **阶段 A（`P0` 高性价比体验闭环）**：本地战绩统计与错题复盘（`FE-11`）
2. **阶段 B（`P1` 题库质量与性能/工程化主力升级）**：单角色作品扩充（`PACK-06`）→ GitHub Actions CI + `wrangler.toml`（`DEPLOY-06`）→ Web Worker 离线程编解码（`PROT-09`）→ 挑战链接分享与移动/音频优化（`FE-11`）→ 可选 `zbp_pack/` v3 体积刷新（`PACK-01`）
3. **阶段 C（`P2` 深度仿真与长期可维护性）**：真实 HTTP `204` 实验端点与 `.zbpk` 多包归档（`PROT-09`）→ 参数 `localStorage` 持久化（`FE-09`/`FE-11`）→ 外部题库导入与双端算法契约抽离（`PACK-06`/`PACK-07`）→ 可选真暂停/强遮罩变体（`FE-04`/`FE-10`）→ Cloudflare Rate Limiting 指南（`DEPLOY-06`）

---

### 1. 协议与编解码管线演进（`PROT-09`）

#### 1.1 Web Worker 离线程编解码与像素排序
- **核心价值**：将制谱工坊的 `encodeFullZBP`（四层缩放 + WebP 压缩 + CRC32 + 哈夫曼映射）以及显影阶段的 `buildPixelOrder`、`prepareImageDataReveal`（借助 `OffscreenCanvas`）迁出主线程，避免移动端或高分辨率图在制谱/开局瞬间造成 UI 掉帧。
- **改造边界与兼容性影响**：
  - 仅修改 `index.html`（可通过内联 `Blob` Worker 维持「单文件零构建」部署特性，无需拆出独立 `.js` 文件）；
  - 需对不支持 `OffscreenCanvas` 的旧环境保留主线程降级路径；不改变 `.zbp` 线格式与 `parseZBP` 契约。
- **推荐优先级**：**`P1`**

#### 1.2 真实 HTTP `204 No Content` 延迟调制实验端点
- **核心价值**：当前为前端时钟模拟（`baseRtt + slot * effStep + gauss() * jitter`）。若在 `cloudflare-worker/worker.js` 或轻量测试服务增加 `/204?slot=0..15&step=25`（服务端延迟响应严格 `204` 空体），可让玩家直观在浏览器 DevTools Network 面板观测真实的零载荷 `204` 计时通信，大幅提升协议教学与展示说服力。
- **改造边界与兼容性影响**：
  - 需在 `worker.js` 新增独立路由开关并在 `index.html` 设置中提供「仿真信道 / 真实 204 端点」可选开关；
  - Cloudflare Workers 免费版有并发连接与 CPU/墙钟限制，高并发（如 64 lanes）需受浏览器 HTTP/2 复用与 Worker 子请求限制，**不可替代默认本地仿真模式**。
- **推荐优先级**：**`P2`**

#### 1.3 `.zbpk` 多题归档容器格式
- **核心价值**：将多道 `.zbp` 与 `manifest.json` 打包为单个 `.zbpk`（轻量 ZIP 或带头部的 JSON/NDJSON 容器），解决同好分享离线包或 `file://` 下需要多选几十个文件的问题。
- **改造边界与兼容性影响**：
  - 需在 `build_danbooru_zbp_pack.py` 增加打包子命令/参数，在 `index.html` 的 `zbpFileInput` 增加 `.zbpk` 解包分支（纯 JS 无压缩 ZIP 解析或 STORE 模式仅约百行，无需引入外部重库）；
  - 必须保持现有单题 `.zbp` 文件与 `zbp_pack/manifest.json` 懒加载 100% 兼容。
- **推荐优先级**：**`P2`**

---

### 2. 前端玩法与交互体验扩展（`FE-11`、`FE-09` #3、`FE-04` / `FE-10` 可选增强）

#### 2.1 本地历史战绩统计与错题复盘面板（`FE-11`）
- **核心价值**：记录总答题数、总正确率、最高连胜、平均抢答清晰度阶梯（L1–L4 分布），并在答错或局末提供「本轮错题/回看记录」，展示角色作品、特征标签及原画 post ID / Danbooru 跳转链接，显著提升单局游戏正反馈与同好分享趣味性。
- **改造边界与兼容性影响**：
  - 仅在 `index.html` 新增 `localStorage` 统计键（如 `zbp204_stats_v1`）与轻量抽屉/弹窗 UI；
  - 严禁污染现有 `HISTORY_KEY`（`zbp204_recent_history_v1`）近期 30 题去重数据结构，且旧版无该键时应平稳初始化。
- **推荐优先级**：**`P0`**

#### 2.2 可分享挑战链接与拖拽导入 `.zbp`（`FE-11`）
- **核心价值**：支持将本地 `.zbp` 拖拽直接投喂进画布/页面开玩，以及通过 URL Hash/Query 参数分享固定种子、指定作品专场或外部托管题包清单 URL，方便同好群内「同题竞速」。
- **改造边界与兼容性影响**：
  - 仅改 `index.html`；若支持远程题包 URL 参数，须限制仅加载同源或经确认的 CORS JSON/ZBP，且继续严格经过 `parseZBP` 校验与 `textContent` 防 XSS 渲染；
  - 默认无参数访问行为与现有流程完全一致。
- **推荐优先级**：**`P1`**

#### 2.3 移动端触控布局与 Web Audio 音画增强（`FE-11`）
- **核心价值**：优化窄屏下画布高度与 4 选 1 卡片拇指热区；将当前单频正弦波提示音升级为五声音阶/和弦反馈及答对/连胜专属音效（保持静音默认与全局开关）。
- **改造边界与兼容性影响**：
  - 仅改 `index.html` CSS 类与 `playSymbolTone` 音频合成逻辑；不改变桌面端既有快捷键与 DOM ID 契约。
- **推荐优先级**：**`P1`**

#### 2.4 游戏参数 `localStorage` 持久化与重置默认值（`FE-09` #3 / `FE-11`）
- **核心价值**：保存用户常用的 `selRevealMode`、`rngLanes`、`rngMult`、`rngJitter`、`chkPg13` 及偏好 `poolMode`，刷新页面后无需重复调节。
- **改造边界与兼容性影响**：
  - 仅改 `index.html`，建议附带「恢复默认参数」按钮；
  - **关键边界**：持久化 `poolMode` 时不可破坏 `boot()` 的开箱即用兜底——当处于 `file://` 或无 Worker 且无持久化偏好时，仍应默认切至 `.zbp` 模式，避免新手刷新后掉入必然报错的 Danbooru 模式。
- **推荐优先级**：**`P2`**

#### 2.5 可选「真暂停 / 继续」与「中心强遮罩防秒杀」模式（`FE-04` / `FE-10` 后续变体）
- **核心价值**：在已将当前终止按钮正确定名为「停止」的前提下，若后续需要更精细的竞技/演示控制，可独立引入「暂停 / 继续」状态机（挂起帧循环并保留 `chunkQueue` 与 `pxCursor`），以及新增第 5 种显影模式「中心蒙版防秒杀」（L1–L3 对中心 40% 区域先施加马赛克/遮挡，L4 再渐进揭晓）。
- **改造边界与兼容性影响**：
  - 需修改 `index.html` 中 `runProgressive204Decode` 的异步循环挂起信号与倒计时/计分冻结逻辑，以及新增 `prepareImageDataReveal` 遮罩选项；
  - 新增第 5 种显影模式而不改动既有 `edge_in` 语义，可完全兼容现有玩法与测试。
- **推荐优先级**：**`P2`**

---

### 3. 题库与制谱工具链演进（`PACK-06`、`PACK-07`、可选 `PACK-01` v3 刷新）

#### 3.1 扩充单角色作品池至 ≥3 位角色（`PACK-06`）
- **核心价值**：当前 `roster.json` 中 `nier`、`violet`、`steins_gate`、`railgun`、`date_a_live`、`bunny_girl`、`bisque_doll`、`kusuriya` 共 8 部作品仅各有 1 位角色，在 Danbooru 专场筛选下会连续抽到同一人物。为每部补充至 3–4 位热门女角色可立即激活所有 32 个专场的可玩性。
- **改造边界与兼容性影响**：
  - 仅增量追加 `roster.json` 条目（须确保 `tag`、`name` 全局唯一，并逐一验证 Danbooru `1girl` + `tag_count_character=1` 实际出图率）；
  - 不影响现有 131 位角色与已生成的 `zbp_pack/` 题包。
- **推荐优先级**：**`P1`**

#### 3.2 可选将 `zbp_pack/` 刷新为 v3 原比例紧凑题包（`PACK-01` 后续选项）
- **核心价值**：本次按 `Q1A` 保留了 24 个 v2 `512×512` 旧题包（总计 ~9.03 MB，含 `quiz_05` `score=0` 约 855 KB）。若后续希望降低静态托管带宽、统一展示原图纵横比并提升整体画质，可随时直接运行已修复的 `build_danbooru_zbp_pack.py`（如 `--count 32 --max-dim 768 --min-score 10`）将题包替换为约 2–3 MB 的 v3 紧凑谱。
- **改造边界与兼容性影响**：
  - 仅替换 `zbp_pack/` 下 `.zbp` 文件与 `manifest.json`，无需改动 `index.html`（已原生兼容 v2/v3）；
  - 会更换现有 24 道内置题图与 `post_id`，需在替换后重跑 `pytest` 校验新包完整性（并将 `test_zbp_codec_and_pack.py` 中写死 `version == 2` / `count == 24` 的基线断言同步更新）。
- **推荐优先级**：**`P1`**

#### 3.3 外部自定义 JSON 角色库导入（`PACK-06`）
- **核心价值**：允许用户在网页「设置」或制谱工坊导入自定义 `roster.json`（如特定番剧/画师/VTB 专场），无需修改仓库源码即可扩展 Danbooru 随机池与干扰项词库。
- **改造边界与兼容性影响**：
  - 在 `index.html` 增加 JSON Schema 校验（校验 `tag`、`name`、`cp`、`series`、`app` 非空数组，并去重）与「恢复内置 131 人题库」按钮；
  - 不影响默认内置 `roster.json` 加载流程。
- **推荐优先级**：**`P2`**

#### 3.4 抽离 Python / JS 共享规则配置与跨语言契约测试（`PACK-07`）
- **核心价值**：将 `tagWeight` 权重表、`BAD_TAGS`、`LAYER_SPECS`、干扰项相似度参数与 `filterValidPosts` 阈值抽离为仓库根目录共享 JSON（或构建期常量），并增加 Python 与 Node/Playwright 对同一输入输出一致的契约测试，根除双端算法漂移。
- **改造边界与兼容性影响**：
  - 需注意 `file://` 离线环境下无法 `fetch` 外部 JSON，因此前端仍需保留一份内联默认规则常量，仅在 HTTP 环境下同步加载或通过 CI 校验双端常量完全一致。
- **推荐优先级**：**`P2`**

---

### 4. 部署与工程化自动化（`DEPLOY-06`）

#### 4.1 补充 `cloudflare-worker/wrangler.toml` 一键部署配置
- **核心价值**：提供标准 Wrangler 配置文件（`name`、`main = "worker.js"`、`compatibility_date` 及注释说明 `ALLOWED_ORIGINS` 变量配置），让同好无需手动在网页控制台复制粘贴即可 `npx wrangler deploy` 一键上线。
- **改造边界与兼容性影响**：
  - 仅在 `cloudflare-worker/` 新增声明文件，不改动 `worker.js` 运行时逻辑与无构建特性。
- **推荐优先级**：**`P1`**

#### 4.2 GitHub Actions CI 自动验证流水线
- **核心价值**：在 PR 与 `main` 分支推送时自动运行 `pytest -q tests/test_zbp_codec_and_pack.py tests/test_frontend_e2e.py` 与 `node --test tests/test_worker.mjs`，防止后续改动引入协议解析回归、XSS 漏洞或 Worker 代理逃逸。
- **改造边界与兼容性影响**：
  - 新增 `.github/workflows/ci.yml`，零运行时影响；Playwright Chromium 阶段建议开启缓存以控制单次运行在 1–2 分钟内。
- **推荐优先级**：**`P1`**

#### 4.3 Cloudflare Rate Limiting / 滥用防护配置指南
- **核心价值**：当同好站公开发布时，单靠 `ALLOWED_ORIGINS` 可防浏览器跨域盗刷但仍可能遭遇伪造 `Origin` 的脚本高频请求。在文档或 `wrangler` 说明中补充 Cloudflare Dashboard WAF / Rate Limiting 规则（按 IP 对 `/?url=` 限频）及上游 `429` 观测建议。
- **改造边界与兼容性影响**：
  - 属 Cloudflare 平台层配置文档补充，无需在 `worker.js` 内维护易受边缘节点重置的内存计数器，也不影响本地 `node --test` 单测。
- **推荐优先级**：**`P2`**
