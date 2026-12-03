# ZBP-204 // Zero-Body Protocol 自适应高清延迟谱猜角色

基于纯 **HTTP 204 No Content（响应体严格 0 字节）** 毫秒级时间调制原理的互动猜角色网页与离线 `.zbp` 延迟谱工具链。

## 核心特性
- **自适应原比例分辨率**：不再裁成固定正方形，按原图纵横比自适应缩放（L1 64px → L2 128px → L3 256px → L4 最长边 ≤768px 超清）。
- **四层渐进 WebP + 哈夫曼零延迟重映射**：统计每层 4-bit 符号频率，将最高频符号映射到 `0ms` 延迟槽，显著降低平均等待时间。
- **分块 CRC32 校验 + 自适应退避重传**：64B 分块校验，抗公网突发抖动，保证压缩流 100% 无损还原。
- **Danbooru 健康单人女角色题库与加权相似干扰项**：严格过滤 `rating:g` + `1girl` + 单角色，按发色/发型/瞳色/同作品加权匹配最像的 3 位女角色干扰项，并支持 Fisher-Yates 真随机洗牌。

## 快速开始

### 1. 直接玩（纯静态零后端）
双击打开 `index.html`，点击 **「批量导入 .zbp」**，全选 `zbp_pack/` 目录里的 `.zbp` 文件即可离线随机抽题畅玩。

### 2. 批量生成更多自适应 `.zbp` 延迟谱
```bash
pip install pillow
python build_danbooru_zbp_pack.py --count 30 --max-dim 768 --out ./zbp_pack
```

### 3. 免费托管到 GitHub Pages
将本仓库推送到 GitHub，在仓库 **Settings → Pages** 中选择 `main` 分支根目录保存即可上线。
