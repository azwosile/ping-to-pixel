# Ping2Pixel（ZBP-204）审查台账与演进路线（ROADMAP）

> 本文档汇总全项目审查与迭代处置状态（**第一部分**），以及尚未实装的后续演进方向（**第二部分**）。
> - 项目对外宣传介绍见 [PROJECT_INTRO.md](./PROJECT_INTRO.md)
> - 快速上手见 [README.md](./README.md) · 工程交接见 [HANDOFF.md](./HANDOFF.md)

---

## 第一部分：全项目审查与迭代落地台账

### 1. 协议与编解码流水线（`PROT-01` – `PROT-09`）

| ID | 涉及模块 | 原始问题 / 需求 | 当前状态 |
| :--- | :--- | :--- | :--- |
| `PROT-01` | `assets/js/codec.js` | 原 `parseZBP` 缺少格式、行序、MIME、映射全排列、载荷长度与逐块 CRC32 校验。 | **已完成**：全面强化严格校验并输出清晰中文错误。 |
| `PROT-02` | `assets/js/codec.js`, `engine.js` | 偏移量硬编码 64B、`decodeLayerInstant` 跳过 CRC32、解锁原图缺异常捕获。 | **已完成**：改为累加实际块偏移、强制逐块 CRC32 与 `try/catch` 保护。 |
| `PROT-03` | `assets/js/engine.js` | 高抖动 ARQ 耗尽兜底后虚假计入 `crcOk++`。 | **已完成（Q2A）**：保留防卡死兜底，独立展示 `CRC OK · ARQ · Fallback`。 |
| `PROT-04` | `assets/js/engine.js` | 异步解码竞态覆写新画布、异常被空 `catch` 吞噬。 | **已完成**：引入 `expectedToken` 核验与错误提示。 |
| `PROT-05` | `assets/js/engine.js` | 每块强制 `setTimeout(16ms)` 导致高倍速失真与 DOM 过载。 | **已完成**：引入 ~16ms 帧预算累加器，每帧至多提交一次像素与 UI。 |
| `PROT-06` | `assets/js/engine.js` | `buildPixelOrder` 在 `768×768` 下耗时 95ms 掉帧。 | **已完成**：升级为单遍 4096 桶计数排序，实测 `< 10ms`。 |
| `PROT-07` | `assets/js/codec.js`, `engine.js` | `meta.dims` 缺正整数校验，HUD 写死 `768px`。 | **已完成**：增加 `getValidDims` 并在 HUD 展示图层真实像素尺寸。 |
| `PROT-08` | `build_danbooru_zbp_pack.py`, `codec.js` | 透明通道直接转 RGB/JPEG 出现纯黑边。 | **已完成**：统一合成至 `#070b14` 深色底（保留 WebP RGBA）。 |
| `PROT-09` | `sw.js`, `worker.js`, `vps-proxy/` | 真实 HTTP `204` 实验端点、Web Worker 离线程编解码、`.zbpk` 多题归档。 | **部分已完成**：已上线 `sw.js` 与 ECS/Worker `/zbp204` 真实 `204` 端点；离线程 Worker 与 `.zbpk` 留作后续规划。 |

---

### 2. 前端交互、视觉与玩法机制（`FE-01` – `FE-12`）

| ID | 涉及模块 | 原始问题 / 需求 | 当前状态 |
| :--- | :--- | :--- | :--- |
| `FE-01` | `assets/js/engine.js` | 选项与瀑布流拼接 `innerHTML` 存在 DOM XSS。 | **已完成**：全面改用 `createElement` + `textContent`。 |
| `FE-02` | `assets/js/engine.js` | `.zbp` 加载失败后永久缓存 rejected Promise。 | **已完成**：失败时清空 `loadingPromise` 允许重试。 |
| `FE-03` | `assets/js/engine.js` | 切题/拉取失败残留旧 `pkg` 与 HUD 未复位。 | **已完成**：抽离 `prepareRoundReset` 统一复位状态与控件。 |
| `FE-04` | `assets/js/app.js`, `index.html` | 「暂停」按钮实为终止且残留扫描线。 | **已完成（Q5aB）**：更名为「停止」并在终止时重绘干净画面。 |
| `FE-05` | `assets/js/engine.js`, `zbp_pack/manifest.json` | 预置题包缺 `cp` 致均衡失效、`.zbp` 模式下筛选框未禁用。 | **已完成（Q1A）**：补全 `manifest.json`、前端 `resolveRosterCp` 兜底并联动禁用筛选。 |
| `FE-06` | `assets/js/app.js`, `decoder.js` | 重复导入同名 `.zbp` 导致题池重复。 | **已完成**：按 `id`（`local:<fileName>`）去重覆盖。 |
| `FE-07` | `assets/js/workshop.js` | 工坊上传缺异常/重置、选项未校验去重洗牌、下载前缀错位、不支持拖拽。 | **已完成**：全部修复并新增拖拽/点击/`Ctrl+V` 粘贴上传与构建格式绑定。 |
| `FE-08` | `assets/js/app.js` | 解锁原图后 `#kpiLayer` 不更新且无异常保护。 | **已完成**：同步更新 HUD 为 `原比例高清` 并增加 `try/catch`。 |
| `FE-09` | `index.html`, `assets/style.css`, `app.js` | 单文件近两千行、强依赖 Tailwind CDN、`file://` 离线退化、设置缺少持久化与易被广告拦截器误杀 `.modal-backdrop`。 | **已完成**：拆分为零构建纯手写模块（无外部 CDN）、上线白天/黑夜双主题、抗拦截右侧设置抽屉、PG-13/主题/代理持久化与 `file://` 离线引导。 |
| `FE-10` | `assets/js/engine.js` | `edge_in` 防秒杀显影细节与计分/提示区分度偏低。 | **已完成**：保持 L1 糊底渐进锐化（Q5bA）；上线 L1–L4 悬殊阶梯计分 + 显影难度倍率 + 评级算式，以及噪声过滤后的单条中文线索提示（`-30%`）。 |
| `FE-11` | `assets/js/decoder.js`, `index.html` | 独立 `.zbp` 解码器、顶栏 Danbooru 一键切换、可折叠 204 遥测栏。 | **已完成**：已全部上线并通过 Playwright E2E 验证。 |
| `FE-12` | 待规划 | 本地历史战绩统计与错题复盘、挑战链接分享、五声音阶/多音色 Web Audio、真暂停状态机。 | **归入后续演进方案**（见第二部分）。 |

---

### 3. 题库、制谱工具链与部署安全（`PACK-01` – `DEPLOY-06`）

| ID | 涉及模块 | 原始问题 / 需求 | 当前状态 |
| :--- | :--- | :--- | :--- |
| `PACK-01` | `zbp_pack/` | 24 份预置题包为 v2 格式、`manifest.json` 缺元数据。 | **已完成（Q1A）**：保留 24 份 v2 原文件确保零回归，补齐 `manifest.json`；可选 v3 刷新列为后续项。 |
| `PACK-02`–`05` | `build_danbooru_zbp_pack.py` | 缺参数校验、429 重试、递补、安全清理、非列表返回校验及 `--max-dim` 对齐。 | **已完成**：全部修复并覆盖离线 Mock 集成测试。 |
| `PACK-06` | `roster.json` | 角色 tag 纠错、孤立标签补全、扩充薄弱与热门作品角色。 | **已完成**：修正 `bronya_rand` 等标签，并通过线上实测扩充至恰好 **`204` 位角色 / `36` 部作品**。 |
| `PACK-07` | `build_danbooru_zbp_pack.py` / JS | Python 与 JS 双端规则常量独立维护。 | **归入后续演进方案**（`P2`）。 |
| `DEPLOY-01`–`05` | `worker.js`, `vps-proxy/`, 文档 | 代理开放转发风险、错误响应误缓存、文档与代码脱节。 | **已完成（Q3A）**：实现严格 `Origin` 与分域名路径白名单、防 30x 外跳与错误不缓存；新增零依赖 VPS 代理套件（单 IP 限流 + 64 MB 缓存）并全面翻新文档。 |
| `DEPLOY-06` | CI / 工程化 | GitHub Actions 自动跑测试、`wrangler.toml` 一键配置。 | **归入后续演进方案**（`P1`）。 |

---

## 第二部分：后续演进规划（未实装项）

### `P0` 高性价比体验升级
1. **本地历史战绩统计与错题复盘面板**
   - 独立存储键（如 `ping2pixel_stats_v1`，不污染近期 30 题去重键），记录总场次、正确率、最高连胜、L1–L4 命中分布与本轮错题回看（附角色作品与原图 Danbooru 链接）。

### `P1` 工程化与性能主力升级
2. **GitHub Actions CI + `cloudflare-worker/wrangler.toml`**
   - 在推送与 PR 时自动运行 `pytest` 与 `node --test`，防止回归；补充 Wrangler 声明文件便于一键部署 Cloudflare Worker。
3. **Web Worker 离线程编解码与像素重排**
   - 将制谱工坊 `encodeFullZBP` 与显影 `buildPixelOrder` 迁入独立 Worker（支持 `OffscreenCanvas` 并在旧浏览器自动降级），进一步提升低端移动端流畅度。
4. **挑战链接分享与可选 `zbp_pack/` v3 刷新**
   - 支持 URL 参数分享指定作品专场或同题种子；如需压缩仓库静态体积，可随时运行 `build_danbooru_zbp_pack.py` 将 24 题 v2（~9 MB）刷新为 v3 紧凑题包（~2–3 MB）。

### `P2` 深度扩展与长期可维护性
5. **`.zbpk` 多题归档容器**：将多份 `.zbp` 与 `manifest.json` 打包为单文件，方便同好打包分发与离线一次导入。
6. **外部自定义 `roster.json` 导入与双端规则配置抽离**：支持在设置抽屉导入自定义角色库（如专属番剧/VTB 专场），并抽离 Python/JS 共享规则契约测试。
7. **可选真暂停状态机、五声音阶音效与中心强遮罩变体**：在不破坏既有「停止」按钮与 `edge_in` 语义的前提下按需扩展。
