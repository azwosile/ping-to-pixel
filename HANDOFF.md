# ZBP-204 项目交接文档（HANDOFF）

> 本文档同步反映全项目审查与修复完成后的当前仓库状态。
> - 快速上手与参数说明见 [README.md](./README.md)
> - 全部 33 项审查台账与后续演进方案见 [ROADMAP.md](./ROADMAP.md)

---

## 1. 当前仓库文件清单

| 路径 | 规模 / 现状 | 职责说明 |
| :--- | :--- | :--- |
| `index.html` | 1965 行（单文件零构建） | 纯前端猜角色与制谱工坊（Tailwind CDN v3.4.17 + 内联 JS），含 v2/v3 编解码与校验、`ImageData` 显影引擎、16 槽示波器与 204 瀑布流 |
| `roster.json` | 133 行（32 部作品、131 位角色） | 前后端共享女角色池（`tag`, `name`, `cp`, `series`, `app`） |
| `build_danbooru_zbp_pack.py` | 485 行 | Python 离线批量制谱脚本（仅依赖 `pillow`），支持 v3 `S:<hex>` 与 `--v2` `C:<ms>` |
| `zbp_pack/manifest.json` | 343 行（`version: 2`, `count: 24`） | 24 题内置题包索引，含 `cp`、`series`、`dims: [512, 512]`、`format: "v2"` 等完整元数据 |
| `zbp_pack/quiz_01..24_*.zbp` | 24 个文件（总计 9,032,689 字节） | 完整保留的预置 v2 `512×512` 题包（CRC32 全校验通过，与 `roster.json` 对齐） |
| `cloudflare-worker/worker.js` | 224 行 | Danbooru API 与 CDN CORS 代理 Worker（含严格 `ALLOWED_ORIGINS` 与分域名路径白名单） |
| `tests/test_zbp_codec_and_pack.py` | 611 行 | 现有 24 题包兼容校验、`roster.json` 完整性及制谱脚本离线 Mock 集成测试 |
| `tests/test_frontend_e2e.py` | 736 行 | Playwright Chromium 前端启动、游玩交互、性能、竞态、XSS/校验与制谱工坊 E2E 测试 |
| `tests/test_worker.mjs` | 307 行 | Node.js Worker 代理安全策略、缓存状态码、重定向拦截与异常响应单元测试 |
| `README.md` | 使用说明文档 | 两种开箱游玩方式、快捷键、CLI 参数、Worker 部署与测试命令 |
| `HANDOFF.md` | 交接文档（本文件） | 仓态盘点、修复摘要、R5 用户决策记录、兼容性不变量与验证结果 |
| `ROADMAP.md` | 审查台账与演进方案 | 纯文档承载 R1 全部 33 项审查与处置台账、R3 后续扩展方案与 `P0`–`P2` 优先级 |

---

## 2. 本轮已落地的核心修复（严格遵循 R2 不提前实装新功能）

### 2.1 前端与协议编解码（`index.html`）
- **协议安全与完整性校验（`PROT-01`, `PROT-02`）**：强化 `parseZBP` 对行序、重复 `META`、Base64/JSON、`META.answer`/`choices`/`dims`、MIME 白名单、`rawLength`、`mapHex` 16 进制全排列、`S:`/`C:` 格式、载荷总字节数与每块 CRC32 的预校验；`runProgressive204Decode` 按实际块长累加偏移；`decodeLayerInstant` 强制逐块校验 CRC32；`btnRevealFull` 增加 `try/catch` 错误保护。
- **诚实 204 遥测与帧预算优化（`PROT-03`, `PROT-05`, `PROT-06`）**：ARQ 4 次退避耗尽后的兜底数据不再虚假累加 `crcOk++`，改为独立统计 `game.arqFallbacks` 并展示 `CRC OK: X · ARQ: Y · Fallback: Z`；引入 ~16ms 帧时间预算累加器解决高倍速被 `16ms/chunk` 钳位及音画/DOM 过载问题；`buildPixelOrder` 的 `spiral`/`edge_in` 改用 16-bit 量化计数排序，消除 `768×768` 主线程阻塞（`< 20ms`）。
- **竞态、分辨率与透明通道（`PROT-04`, `PROT-07`, `PROT-08`, `FE-08`）**：`drawLayerBytesToCanvas` 增加 `expectedToken` 核验防旧层异步覆写；`prepareImageDataReveal` 异常不再静默吞噬；`#kpiLayer` 展示真实解码图层像素尺寸而非写死 `768px`；`canvasToBytes` 仅在降级 JPEG 时合成 `#070b14` 背景；`btnRevealFull` 同步更新 `#kpiLayer` 为 `'原比例高清'`。
- **XSS 防护与状态机修复（`FE-01`, `FE-02`, `FE-03`, `FE-04`, `FE-05`, `FE-06`, `FE-09`）**：`renderQuizChoices` 与 `pushWaterfall` 全面改用 `document.createElement` + `textContent`；`ensureZbpLoaded` 在 `.catch` 清空 `loadingPromise` 允许失败重试；抽离 `prepareRoundReset` 在抽题开始即清除旧 `pkg` 与交互按钮；`handleAnswer` 立即刷新 `#liveDecayBadge` 为 `已结算`；`#btnPlayStop` 定名为「停止」并清除残留扫描线；新增 `resolveRosterCp` 兜底映射 `cp` 并通过 `syncSeriesFilterState` 在 `.zbp` 模式禁用 `#selSeriesFilter`；重复导入同名 `.zbp` 按 `id` 去重；修正静态文案 `131 角色` 并完善 `file://` 自动切 `.zbp` 与引导提示。
- **制谱工坊与 Danbooru 拉取稳健性（`FE-07`, `PACK-04`）**：本地上传清空 `value` 与残留 `encMetaSeries`/`encMetaCp`、补充 `img.onerror`；`btnBuildZbp` 校验 4 项非空且互不重复并执行 `fisherYatesShuffle` 洗牌；下载文件名按勾选区分 `zbp-v3-`/`zbp-v2-`；前后端 Danbooru API 请求统一 `limit=100` 且校验数组响应，前端移除冗余同 URL `<img>` 试探。

### 2.2 题库与制谱工具链（`roster.json`, `build_danbooru_zbp_pack.py`, `zbp_pack/manifest.json`）
- **`roster.json`（`PACK-06`）**：修正 `hsr` 布洛妮娅 tag 为 `bronya_rand`；为 `kasane_teto` 补 `drill_hair`、为 `hakurei_reimu` 补 `ribbon` 消除孤立特征标签。
- **`build_danbooru_zbp_pack.py`（`PACK-02`, `PACK-03`, `PACK-04`, `PACK-05`, `PROT-08`）**：增加 CLI 参数范围校验；`http_get` 支持 429/5xx 指数退避重试（识别 `Retry-After`）；遇 `SKIP`/`ERR` 从平衡池递补抽样并全程遵守 `--delay`；每题产出及 `finally` 原子写入 `manifest.json`；安全清理残留 `quiz_\d+_\d+\.zbp` 与旧 manifest 记载文件；`to_rgb_dark_bg` 将透明图合成至 `#070b14`；L4 `eff_edge` 与 `--max-dim` 对齐确保 `meta.dims` 与 L4 实测尺寸一致。
- **`zbp_pack/manifest.json`（`PACK-01`）**：保留 24 个现有 `.zbp` 文件不变，补全 `version: 2`、`format: "v2"` 与逐题 `cp`、`series`、`dims: [512, 512]`。

### 2.3 Cloudflare Worker（`cloudflare-worker/worker.js`）
- **`DEPLOY-01`, `DEPLOY-02`, `DEPLOY-03`**：拒绝非空端口与 URL 凭证；配置 `ALLOWED_ORIGINS` 时保留根路径 `/` 无 `Origin` 健康检查返回 `200`，对所有 `?url=` 请求强制要求白名单 `Origin`（缺失或非法返回 `403`）；按域名收窄路径白名单（`danbooru.donmai.us` 仅 `/posts.json`、`/posts/<id>.json`；`cdn.donmai.us` 仅 `/data/`、`/original/`、`/sample/`）；上游 `fetch` 设置 `redirect: "manual"` + `15s` 超时并返回带 CORS 头的 `502`；通过 `cacheTtlByStatus` 与 `Cache-Control: no-store` 禁止缓存 3xx/4xx/5xx；剥离上游 `Access-Control-*`/`Set-Cookie*`；`HEAD`/`204`/`304` 严格返回 `null` body；`OPTIONS` 补充 `Access-Control-Max-Age: 86400`。

---

## 3. 已确认的项目方向决策（R5：`1A 2A 3A 4A 5aB 5bA 6A`）

| 决策编号 | 对应问题 | 用户确认结论 |
| :--- | :--- | :--- |
| **Q1 = A** | `PACK-01` | 保守兼容：保留 24 个现有 `.zbp` 二进制文本不动，仅补全 `manifest.json` 的 `version`/`cp`/`series`/`dims`/`format` 与前端 `ROSTER` `cp` 兜底。 |
| **Q2 = A** | `PROT-03` | 可玩性 + 诚实遥测：保留 4 次退避后的容错兜底，不再虚假计入 `crcOk++`，单独统计与展示 `Fallback` 数量（`CRC OK: X · ARQ: Y · Fallback: Z`）。 |
| **Q3 = A** | `DEPLOY-01`, `DEPLOY-03` | 严格同好站防盗刷：保留 `/` 健康检查 `200`，所有 `?url=` 请求须携带 `ALLOWED_ORIGINS` 白名单 `Origin`（否则 `403`）；分域名收窄路径白名单。 |
| **Q4 = A** | `FE-09`, `DEPLOY-04` | 零构建单文件 + 改善引导：保留 Tailwind CDN；检测到 `file://` 时自动切至 `.zbp` 模式并给出「设置导入」或 `python -m http.server` 指引。 |
| **Q5a = B** | `FE-04` | 纯缺陷修复：按钮更名为「停止」以匹配不可恢复终止语义，并在点击后清除残留扫描线（不提前新增暂停/继续状态机）。 |
| **Q5b = A** | `FE-10` | 保持渐进锐化：`edge_in` 维持 L1 完成后全图糊底 + L2–L4 由外向内锐化。 |
| **Q6 = A** | R1 / R3 交付边界 | 在仓库根目录新增纯文档 `ROADMAP.md` 承载 R1 审查台账与 R3 扩展方案，并在 `README.md` 与 `HANDOFF.md` 互链。 |

---

## 4. 兼容性保证（Compatibility Invariants）

1. **预置 24 题包零破坏回归**：`zbp_pack/quiz_01..24_*.zbp` 文件内容字节级未改，所有 24 份 `v2` `512×512` 谱文件通过独立黑盒解析器与 Pillow 解码校验。
2. **双格式线协议兼容**：`parseZBP` 与 `serializeZBP` 同时完整支持 `v2`（`C:<ms,...>`）与 `v3`（`S:<hex>`），允许无 `META.dims` / `META.cp` 的旧文件通过 `ROSTER` 兜底正常工作。
3. **开箱即用链路**：HTTP 服务启动后无 Worker 自动默认切至 `.zbp` 懒加载并预读下一题；`file://` 双击自动切至 `.zbp` 并给出明确离线导入或 HTTP 启动提示。

---

## 5. 自动化验证命令与实测结果

在最终代码状态下运行以下两组自动化测试，全部通过（完整运行日志见 Teamwork 状态目录 `M4_TEST_RUN.log`）：

1. **Python 单元/集成 + Playwright Chromium 端到端测试**：
   ```bash
   pytest -q tests/test_zbp_codec_and_pack.py tests/test_frontend_e2e.py
   ```
   - **实测结果**：`19 passed, 1 warning in 18.23s`（退出码 `0`；warning 来自 `anyio` pytest 插件对 `CallSpec2` 的上游弃用提示）。
   - **覆盖范围**：24 个 `zbp_pack/*.zbp` 全块 CRC32 + Pillow 解码 + `manifest.json` 元数据校验、`roster.json` 无重与修复校验、`build_danbooru_zbp_pack.py` v3/v2 回环 / RGBA 合成 / 递补 / 429 重试 / 非列表错误处理 / `--max-dim` / 安全清理 / `KeyboardInterrupt` 增量写出 / CLI 参数边界拒绝，以及 Playwright 下 HTTP 与 `file://` 启动、完整抢答/提示/解锁原图/停止清扫描线/ARQ `Fallback` 遥测、`buildPixelOrder` `< 20ms` 性能、帧预算、`runToken` 竞态、`FE-02` 重试、`parseZBP` 11 项畸形输入拒绝、DOM XSS 防护与重复导入去重、制谱工坊全流程。

2. **Cloudflare Worker 单元测试**：
   ```bash
   node --test tests/test_worker.mjs
   ```
   - **实测结果**：`tests 7, pass 7, fail 0`（退出码 `0`，耗时 `131.36ms`）。
   - **覆盖范围**：`OPTIONS` 预检与 `Access-Control-Max-Age: 86400`、非 `GET`/`HEAD`/`OPTIONS` 返回 `405`、`ALLOWED_ORIGINS` 下 `/` 健康检查与 `?url=` `Origin` 强校验、分域名路径/端口/凭证/协议拦截、`redirect: "manual"` 拦截 302 返回 CORS 化 `502`、`cacheTtlByStatus` 与错误 `no-store`、`Access-Control-*`/`Set-Cookie*` 剥离、`HEAD`/`204` 空体安全及上游异常返回 CORS 化 `502`。
