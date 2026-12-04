// ============== Ping2Pixel · Standalone .zbp Decoder View ==============

let decodedInspectPkg = null;
let decodedInspectName = '';
let decodedInspectLayers = []; // [{ name, mime, rawLength, bytes, blobUrl, width, height, chunks, totalSymbols, savedPct }]
let decodedAnswerVisible = false;

function clearDecodedLayerUrls() {
  for (const item of decodedInspectLayers) {
    if (item.blobUrl) URL.revokeObjectURL(item.blobUrl);
  }
  decodedInspectLayers = [];
}

function selectDecodedPreviewLayer(idx) {
  const item = decodedInspectLayers[idx];
  if (!item) return;
  const img = document.getElementById('decStageImg');
  const empty = document.getElementById('decStageEmpty');
  const caption = document.getElementById('decStageCaption');
  if (img) {
    img.src = item.blobUrl;
    img.alt = `${item.name} 解码图像`;
    img.classList.remove('hidden');
  }
  if (empty) empty.classList.add('hidden');
  if (caption) {
    caption.textContent = `${item.name} · ${item.width}×${item.height} · ${(item.rawLength / 1024).toFixed(1)} KB · ${item.mime} · CRC32 校验通过`;
  }
  document.querySelectorAll('.dec-layer-card').forEach((card, i) => {
    card.classList.toggle('is-selected', i === idx);
  });
}

function renderDecodedMeta(pkg, fileName, rawText) {
  const isV3 = /^S:/m.test(rawText);
  const totalSyms = pkg.layers.reduce((a, l) => a + l.totalSymbols, 0);
  const avgSave = pkg.layers.reduce((a, l) => a + l.savedPct, 0) / Math.max(1, pkg.layers.length);
  const dims = getValidDims(pkg.meta?.dims);

  document.getElementById('decMetaFile').textContent = fileName || '粘贴文本.zbp';
  document.getElementById('decMetaFormat').textContent = isV3 ? 'v3 (十六进制 S:)' : 'v2 (延迟毫秒 C:)';
  document.getElementById('decMetaDims').textContent = dims ? `${dims[0]}×${dims[1]}` : '自适应';
  document.getElementById('decMetaStep').textContent = `${pkg.stepMs}ms · ${totalSyms.toLocaleString()} 符号 · 省时 -${avgSave.toFixed(1)}%`;

  decodedAnswerVisible = false;
  const ansEl = document.getElementById('decMetaAnswer');
  const toggleBtn = document.getElementById('btnDecToggleAnswer');
  ansEl.textContent = '已隐藏（防剧透）';
  toggleBtn.textContent = '显示答案';
  toggleBtn.disabled = false;

  const choicesEl = document.getElementById('decMetaChoices');
  choicesEl.textContent = Array.isArray(pkg.meta?.choices) ? pkg.meta.choices.join(' / ') : '--';

  const seriesTags = [pkg.meta?.series, pkg.meta?.tags].filter(Boolean).join(' · ') || '--';
  document.getElementById('decMetaTags').textContent = seriesTags;

  document.getElementById('decMetaCard').classList.remove('hidden');
  document.getElementById('btnDecDownloadImg').disabled = false;
  document.getElementById('btnDecSendPlay').disabled = false;
  document.getElementById('btnDecAddDeck').disabled = false;
}

async function inspectZbpText(rawText, fileName = 'uploaded.zbp') {
  try {
    const pkg = parseZBP(rawText);
    clearDecodedLayerUrls();

    const layerResults = [];
    for (const layer of pkg.layers) {
      const bytes = decodeLayerInstant(layer);
      const blob = new Blob([bytes], { type: layer.mime });
      const blobUrl = URL.createObjectURL(blob);
      let width = layer.size;
      let height = layer.size;
      try {
        const bmp = await createImageBitmap(blob);
        width = bmp.width;
        height = bmp.height;
        bmp.close();
      } catch (_) {}
      layerResults.push({
        name: layer.name,
        mime: layer.mime,
        rawLength: layer.rawLength,
        bytes,
        blobUrl,
        width,
        height,
        chunks: layer.chunkSlots.length,
        totalSymbols: layer.totalSymbols,
        savedPct: layer.savedPct
      });
    }

    decodedInspectPkg = pkg;
    decodedInspectName = fileName;
    decodedInspectLayers = layerResults;

    renderDecodedMeta(pkg, fileName, rawText);

    const grid = document.getElementById('decLayersGrid');
    grid.textContent = '';
    layerResults.forEach((item, idx) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'dec-layer-card';
      card.addEventListener('click', () => selectDecodedPreviewLayer(idx));

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'dec-thumb-wrap';
      const img = document.createElement('img');
      img.src = item.blobUrl;
      img.alt = `${item.name} 缩略图`;
      thumbWrap.appendChild(img);

      const info = document.createElement('div');
      info.className = 'dec-layer-info';

      const head = document.createElement('div');
      head.className = 'dec-layer-head mono';
      const title = document.createElement('span');
      title.textContent = `${item.name} · ${item.width}×${item.height}`;
      const size = document.createElement('span');
      size.textContent = `${(item.rawLength / 1024).toFixed(1)} KB`;
      head.append(title, size);

      const sub = document.createElement('div');
      sub.className = 'dec-layer-sub mono';
      sub.textContent = `${item.chunks} 块 · 哈夫曼 -${item.savedPct.toFixed(1)}% · CRC OK`;

      info.append(head, sub);
      card.append(thumbWrap, info);
      grid.appendChild(card);
    });

    selectDecodedPreviewLayer(layerResults.length - 1);
    showToast(`成功解码 ${fileName}（${layerResults.length} 层 CRC32 校验全通过）`, 'emerald');
  } catch (err) {
    showToast(`解码失败: ${err.message}`, 'rose');
  }
}

async function handleDecodeZbpFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    await inspectZbpText(text, file.name);
  } catch (err) {
    showToast(`读取 ${file.name} 失败: ${err.message}`, 'rose');
  }
}

function initDecoderBindings() {
  const dropZone = document.getElementById('decDropZone');
  const fileInput = document.getElementById('decFileInput');
  if (!dropZone || !fileInput) return;

  fileInput.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) handleDecodeZbpFile(f);
  });

  dropZone.addEventListener('click', (e) => {
    if (e.target === fileInput) return;
    fileInput.click();
  });

  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  ['dragenter', 'dragover'].forEach((evName) => {
    dropZone.addEventListener(evName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.add('is-dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evName) => {
    dropZone.addEventListener(evName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.remove('is-dragover');
    });
  });

  dropZone.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f) handleDecodeZbpFile(f);
  });

  document.getElementById('btnDecParseText').addEventListener('click', () => {
    const text = (document.getElementById('decPasteInput')?.value || '').trim();
    if (!text) {
      showToast('请先粘贴 .zbp 延迟谱文本或拖入文件', 'amber');
      return;
    }
    inspectZbpText(text, '粘贴文本.zbp');
  });

  document.getElementById('btnDecToggleAnswer').addEventListener('click', () => {
    if (!decodedInspectPkg) return;
    decodedAnswerVisible = !decodedAnswerVisible;
    document.getElementById('decMetaAnswer').textContent = decodedAnswerVisible
      ? decodedInspectPkg.meta.answer
      : '已隐藏（防剧透）';
    document.getElementById('btnDecToggleAnswer').textContent = decodedAnswerVisible ? '隐藏答案' : '显示答案';
  });

  document.getElementById('btnDecDownloadImg').addEventListener('click', () => {
    const top = decodedInspectLayers[decodedInspectLayers.length - 1];
    if (!top) return;
    const ext = top.mime === 'image/png' ? 'png' : (top.mime === 'image/jpeg' ? 'jpg' : 'webp');
    const baseName = (decodedInspectName || 'decoded').replace(/\.(zbp|txt)$/i, '');
    const a = document.createElement('a');
    a.href = top.blobUrl;
    a.download = `${baseName}-${top.name}.${ext}`;
    a.click();
    showToast(`已导出还原图像 (${top.width}×${top.height})`, 'emerald');
  });

  document.getElementById('btnDecSendPlay').addEventListener('click', () => {
    if (!decodedInspectPkg || game.loading) return;
    switchTab('play');
    document.getElementById('postCredit').textContent = `解码试玩 · ${decodedInspectName}`;
    runProgressive204Decode(decodedInspectPkg);
  });

  document.getElementById('btnDecAddDeck').addEventListener('click', () => {
    if (!decodedInspectPkg) return;
    const id = `local:${decodedInspectName}`;
    const item = {
      id,
      fileName: decodedInspectName,
      cp: resolveRosterCp(decodedInspectPkg.meta?.answer, decodedInspectPkg.meta?.cp || 'local'),
      pkg: decodedInspectPkg
    };
    const deckMap = new Map(game.zbpDeck.map((x) => [x.id, x]));
    deckMap.set(id, item);
    game.zbpDeck = buildBalancedDeck([...deckMap.values()], (x) => x.cp, (x) => x.id);
    game.zbpPtr = 0;
    updatePoolHeader();
    showToast(`已加入本地 .zbp 题池（当前共 ${game.zbpDeck.length} 题）`, 'emerald');
  });
}
