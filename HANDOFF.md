# Ping2Pixel（ZBP-204）工程与运维交接文档（HANDOFF）

> 本文档记录仓库最新结构、线上部署与运维命令、兼容性不变量及自动化验证基线，便于项目维护与后续交接。
> - 项目对外宣传介绍见 [PROJECT_INTRO.md](./PROJECT_INTRO.md)
> - 快速使用指南见 [README.md](./README.md)
> - 历史审查台账与后续演进路线见 [ROADMAP.md](./ROADMAP.md)

---

## 1. 当前仓库文件全景

| 路径 | 职责与现状 |
| :--- | :--- |
| `index.html` | 零构建纯静态主页面（无外部 CDN），含猜角色、制谱工坊、独立解码器三视图、顶栏 Danbooru 快捷开关、暗夜/白天防闪白初始化与抗拦截右侧设置抽屉（资源带 `?v=20261204e` 缓存版本号） |
| `assets/style.css` | 纯手写 CSS 语义变量体系，完整支持白天冷银画廊与黑夜暗室显影双主题（断网 `file://` 亦可完整渲染） |
| `assets/js/utils.js` | Toast、Fisher-Yates 洗牌、CRC32、Base64 UTF-8、Web Audio、`FALLBACK_ROSTER`、均衡出题与相似干扰项算法 |
| `assets/js/codec.js` | ZBP-204 v2/v3 编码、序列化、严格格式与逐块 CRC32 校验（`parseZBP` / `decodeLayerInstant`） |
| `assets/js/danbooru.js` | Danbooru API 拉取、默认代理 `DEFAULT_PROXY_URL`、代理连通检测 `testProxyConnection` 与精确视觉特征白名单 `CLEAN_VISUAL_TAGS` |
| `assets/js/engine.js` | 显影引擎（4096 桶计数排序 `< 10ms`、16ms 帧预算）、L1–L4 阶梯计分/评级、单条智能中文提示、亮/暗双色示波器、诚实 ARQ 遥测与 F12 真实 `204` 探针 |
| `assets/js/workshop.js` | 制谱工坊（拖拽/点击/`Ctrl+V` 粘贴/随机拉图、选项去重洗牌、按构建格式导出 v3/v2 `.zbp` 与立即试玩） |
| `assets/js/decoder.js` | 独立 `.zbp` 解码器（拖拽/上传/粘贴解码、CRC32 校验、防剧透答案切换、L1–L4 逐层缩略图预览、下载原图、送去试玩/加入本地题池） |
| `assets/js/app.js` | 应用控制器、模块级异常隔离启动、设置抽屉与 `localStorage` 持久化（代理、主题、PG-13）、快捷键与 Service Worker 注册 |
| `sw.js` | 轻量 Service Worker，仅拦截同源 `./zbp204` 并延迟返回真实 `HTTP 204 No Content（0 B）` |
| `roster.json` | **204 位经实测验活的二次元女角色、覆盖 36 部作品**，前后端共享 |
| `zbp_pack/` | 24 份向后兼容 v2 `512×512` `.zbp` 文件与补全元数据后的 `manifest.json` |
| `build_danbooru_zbp_pack.py` | Python 离线批处理制谱脚本（仅依赖 `pillow`），含 429/5xx 指数退避、平衡递补、RGBA 暗底合成与增量原子写 manifest |
| `cloudflare-worker/worker.js` | 代理安全策略单一事实源（`ALLOWED_ORIGINS`、分域名路径白名单、防重定向、`/zbp204` 实时端点） |
| `vps-proxy/` | 自建海外 VPS 零依赖 Node 20 代理（`server.mjs` 直接复用 `worker.js`，叠加单 IP 限流与 64 MB 内存 LRU 缓存）及 `Caddyfile.example`、`ping2pixel-proxy.service` |
| `tests/` | `test_zbp_codec_and_pack.py`、`test_frontend_e2e.py`、`test_worker.mjs`、`test_vps_proxy.mjs` |
| `.nojekyll` | 禁用 GitHub Pages Jekyll 处理，加速纯静态部署 |

---

## 2. 线上部署与香港 ECS 运维速查

- **GitHub Pages**：仓库 `azwosile/ping-to-pixel` 的 `main` 分支根目录，线上地址 https://azwosile.github.io/ping-to-pixel/ 。
- **香港阿里云 ECS 代理（Ubuntu 22.04）**：
  - 公网 HTTPS 入口：`https://47-243-160-24.sslip.io`（已写入 `assets/js/danbooru.js` 默认值 `DEFAULT_PROXY_URL`）。
  - 内部服务：`systemd` 托管 `ping2pixel-proxy.service`，仅监听 `127.0.0.1:8787`，`ALLOWED_ORIGINS=https://azwosile.github.io`，由 Caddy 自动申请并续期 Let's Encrypt 证书。
  - **常用运维命令**：
    ```bash
    # 更新 ECS 代理代码并重启
    sudo git -C /opt/ping-to-pixel pull --ff-only
    sudo systemctl restart ping2pixel-proxy

    # 验活与状态排查
    curl -s https://47-243-160-24.sslip.io/ && echo
    sudo systemctl status ping2pixel-proxy caddy --no-pager -l
    ```
  - **安全组要求**：仅放行入方向 `TCP 22`、`TCP 80`、`TCP 443`，切勿将 `8787` 暴露至公网。

---

## 3. 兼容性与安全不变量

1. **预置 24 题包零回归**：`zbp_pack/quiz_01..24_*.zbp` 保持原文件内容不变，v2 与 v3 `.zbp` 文件均可被前端猜角色引擎、独立解码器及 Python 验证器无损解析。
2. **开箱即用与离线兜底**：HTTP/HTTPS 下首次打开默认进入内置 `.zbp` 模式（零等待、不依赖代理在线），点顶栏一键切至 Danbooru 实时模式；`file://` 双击自动切至 `.zbp` 模式并给出离线导入引导，且无任何外部 CDN 依赖。
3. **XSS 与代理安全边界**：所有外部 `.zbp` 元数据与瀑布流渲染严格禁止 `innerHTML`；代理严格校验 `Origin`、域名+路径白名单、无端口/无凭证、`redirect: "manual"` 与非 2xx 不缓存；设置抽屉采用 `.p2p-prefs-shell` / `.p2p-prefs-panel` 避开常见广告/弹窗拦截规则误伤。
4. **缓存一致性**：更新 `assets/style.css` 或 `assets/js/*.js` 后同步递增 `index.html` 中的 `?v=...` 版本号，防止 GitHub Pages `max-age=600` 引发资源版本错配。

---

## 4. 自动化验证基线

```bash
# Python 离线编解码/制谱集成测试 + Playwright Chromium 全链路 E2E（21 passed）
pytest -v tests/test_zbp_codec_and_pack.py tests/test_frontend_e2e.py

# Cloudflare Worker 与 VPS 代理安全、限流、缓存及 /zbp204 单元测试（10 passed）
node --test tests/test_worker.mjs tests/test_vps_proxy.mjs
```
