# ZBP-204 项目交接文档（Zero-Body Protocol 自适应高清猜角色）

## 1. 项目概览与当前状态

- **本地 Git 仓库**：`D:\DeepSeek Harness WorkSpace\zbp-204-quiz`（分支：`main`）
- **核心理念**：基于纯 **HTTP `204 No Content`（Response Body 严格 `0 B`）** 毫秒级时间调制原理的互动猜角色网页与离线 `.zbp` 延迟谱工具链。
- **已完成里程碑**：
  - `4171687`：完成自适应原比例缩放、首批 24 份 Danbooru `.zbp` 延迟谱迁移及 Git 仓库初始化。
  - `ad3954c`：升级逐像素实时显影引擎（支持逐行扫描、随机星尘显影、中心扩散三种模式）。
  - `2bd6c53`：新增 Cloudflare Worker 跨域代理、解锁 PG-13（`g + s`）分级、扩容至 64 位跨作品女角色池、支持 GitHub Pages 同源自动加载 `zbp_pack/manifest.json`。

## 2. 目录结构与文件职责

| 路径 | 职责说明 |
| :--- | :--- |
| `index.html` | 单文件纯前端应用（无需构建工具，可直接部署 GitHub Pages），内置解码猜角色、加码制谱工坊（`.zbp` 导入/导出）、示波器与模拟 DevTools 204 瀑布流 |
| `build_danbooru_zbp_pack.py` | 离线批量制谱脚本（仅依赖 `pillow`），从 Danbooru 抓取高分健康单人女角色图，按原图纵横比批量导出四层 `.zbp` 与 `manifest.json` |
| `cloudflare-worker/worker.js` | Cloudflare Worker 免费代理脚本，严格仅放行 `danbooru.donmai.us` 与 `cdn.donmai.us`，解决浏览器直连图片 CDN 跨域拦截 |
| `zbp_pack/` | 已生成的 24 份真实 Danbooru `.zbp` 延迟谱 + `manifest.json`（首批为 512×512 正方形，后续可用脚本重跑为自适应原比例） |
| `README.md` / `.gitignore` | 项目说明与 Git 忽略规则 |

## 3. 核心编解码与出题设计

### 3.1 ZBP-204 v2 编解码流水线
1. **自适应四层渐进压制**：保持原图纵横比不裁正方形，按最长边分四层输出 WebP：`L1 (64px, Q=38)` → `L2 (128px, Q=55)` → `L3 (256px, Q=72)` → `L4 (≤768px, Q=85)`。
2. **分块 CRC32 + 退避重传**：每 64 字节数据拼接 4 字节 CRC32；遇公网抖动校验失败时仅重传该分块并自适应拉大步长，避免重传死循环。
3. **哈夫曼 16 槽零延迟映射**：统计每层 4-bit 半字节频率，将最高频符号映射到 `0ms` 槽位，显著压低平均延迟。
4. **逐像素实时显影**：每完成一个 64B 分块即按所选模式（逐行扫描/随机星尘/中心扩散）将对应像素实时绘制到画布上，避免黑屏干等。
5. **`.zbp` 文本格式**：`META:<Base64混淆题面与dims>` + `STEP:25` + 四层 `LAYER:<名>:<mime>:<字节数>:<16槽逆表hex>` + 逐行 `C:<毫秒延迟逗号序列>`。

### 3.2 题库筛选与相似干扰项算法
- **角色池**：64 位跨作品热门女性角色（涵盖 Vocaloid、原神、崩铁、绝区零、蔚蓝档案、Fate、孤独摇滚、东方、芙莉莲、Re:0、明日方舟、EVA、魔圆、我推、莉可丽丝、间谍过家家、尼尔）。
- **分级与画质过滤**：匿名 2-tag 查询 `<char> order:score` 优先拿高分精品图，本地严格过滤 `rating ∈ {g, s}`（全年龄 + PG-13，严禁 `q`/`e`）、`tag_count_character == 1`、`1girl`、排除多人/漫画/黑白、分辨率 ≥512px。
- **相似干扰项匹配**：综合发色（权重 `3.0`）、核心发型/配饰（`2.0`）、瞳色（`1.5`）与同作品加成（`+0.28`），从 Top 5 最像女角色中随机抽取 3 位干扰项，并用 Fisher-Yates 洗牌打乱题池与选项顺序。

## 4. 部署与使用指南（全程免费）

### 4.1 Cloudflare Worker 免费部署（零费用）
Cloudflare Workers 免费套餐提供 **10 万次/天**请求额度，无需绑卡：
1. 登录 Cloudflare 控制台 → **Workers & Pages** → **Create Worker**。
2. 粘贴 `cloudflare-worker/worker.js` 全部内容并点击 **Deploy**。
3. 复制分配的 `https://<name>.workers.dev`，填入网页顶部的 **「CF Worker 代理」** 输入框（自动保存在浏览器本地）。国内网络若访问 `workers.dev` 较慢，可免费绑定自己的域名到 Custom Domain。

### 4.2 GitHub Pages 上线（零费用）
1. 在 GitHub 新建仓库并推送本目录：`git remote add origin <你的仓库URL> && git push -u origin main`。
2. 在仓库 **Settings → Pages** 选择 `main` 分支根目录保存。
3. 上线后页面会自动检测并加载同目录 `zbp_pack/manifest.json`，无需手动导入即可直接离线随机玩。

### 4.3 离线扩充自适应比例 `.zbp` 题库
```bash
pip install pillow
python build_danbooru_zbp_pack.py --count 40 --max-dim 768 --out ./zbp_pack
```
（如需切回严格全年龄 `rating:g`，追加 `--strict-g` 参数即可。）

## 5. 后续建议迭代方向（Next Steps）

1. **重跑自适应比例题包**：用新版 `build_danbooru_zbp_pack.py` 重新覆盖生成 `zbp_pack/`，让内置题库全部升级为不裁头的原比例高清图。
2. **固定代理默认值**：部署完你的 Cloudflare Worker 后，可直接将 Worker URL 写死为 `index.html` 中 `inpWorkerUrl` 的默认 `value`，方便访客开箱即用。
3. **可选真实 204 服务端**：若未来需要让访客按 F12 看到网络层真实 `204 No Content (0 B)` 瀑布流，可接入之前生成的 Go 零依赖后端并用 Caddy 开启 HTTP/2。
