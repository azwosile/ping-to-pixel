// ============== Ping2Pixel · Encoder Workshop ==============

const encCanvas = document.getElementById('encPreview');
const encCtx = encCanvas.getContext('2d');
let encHasImage = false;
let builtPkg = null;
let builtText = '';
let builtCompact = true;
let encMetaSeries = '';
let encMetaCp = '';

function drawEmptyEncoderCanvas() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  encCanvas.width = 512;
  encCanvas.height = 512;
  encCtx.fillStyle = dark ? '#131924' : '#f4f6f9';
  encCtx.fillRect(0, 0, 512, 512);
  encCtx.fillStyle = dark ? '#cbd5e1' : '#5b677c';
  encCtx.font = '600 24px sans-serif';
  encCtx.textAlign = 'center';
  encCtx.fillText('拖拽或点击上传图片', 256, 246);
  encCtx.fillStyle = dark ? '#8b99b0' : '#7c889c';
  encCtx.font = '18px sans-serif';
  encCtx.fillText('也支持 Ctrl+V 粘贴或随机拉图', 256, 282);
}

function loadWorkshopImageFile(file) {
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) {
    showToast('请拖入有效的图片文件（PNG / JPG / WebP）', 'amber');
    return;
  }
  encMetaSeries = '';
  encMetaCp = '';
  const reader = new FileReader();
  reader.onerror = () => showToast('读取本地图片失败', 'rose');
  reader.onload = (ev) => {
    const img = new Image();
    img.onerror = () => showToast('图片解码失败，请确认文件为有效图片格式', 'rose');
    img.onload = () => {
      const scale = Math.min(1, 768 / Math.max(img.width, img.height));
      const tw = Math.max(16, Math.round(img.width * scale));
      const th = Math.max(16, Math.round(img.height * scale));
      encCanvas.width = tw;
      encCanvas.height = th;
      encCtx.clearRect(0, 0, tw, th);
      encCtx.imageSmoothingEnabled = true;
      encCtx.imageSmoothingQuality = 'high';
      encCtx.drawImage(img, 0, 0, tw, th);
      encHasImage = true;
      document.getElementById('encDimLabel').textContent = `原比例: ${tw}×${th}`;
      showToast(`已载入 (${tw}×${th})`, 'cyan');
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

function initWorkshopBindings() {
  const fileInput = document.getElementById('encFileInput');
  const dropZone = document.getElementById('encDropZone');

  fileInput.addEventListener('change', (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) loadWorkshopImageFile(f);
  });

  if (dropZone) {
    dropZone.addEventListener('click', () => fileInput.click());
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
      if (f) loadWorkshopImageFile(f);
    });
  }

  document.addEventListener('paste', (e) => {
    if (document.getElementById('viewEncode')?.classList.contains('hidden')) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          e.preventDefault();
          loadWorkshopImageFile(f);
          return;
        }
      }
    }
  });

  document.getElementById('btnEncRandomDanbooru').addEventListener('click', async () => {
    const btn = document.getElementById('btnEncRandomDanbooru');
    btn.disabled = true;
    btn.textContent = '拉取中...';
    try {
      const target = ROSTER[Math.floor(Math.random() * ROSTER.length)];
      const fetched = await fetchRandomDanbooruFemaleImage(target);
      const { choices, topShared } = pickSimilarDistractors(target, fetched.liveTags);
      const distractors = choices.filter((x) => x !== target.name);
      encCanvas.width = fetched.canvas.width;
      encCanvas.height = fetched.canvas.height;
      encCtx.clearRect(0, 0, encCanvas.width, encCanvas.height);
      encCtx.drawImage(fetched.canvas, 0, 0);
      encHasImage = true;
      encMetaSeries = target.series || '';
      encMetaCp = target.cp || '';
      document.getElementById('encDimLabel').textContent = `原比例: ${encCanvas.width}×${encCanvas.height}`;
      document.getElementById('inpAns').value = target.name;
      document.getElementById('inpD1').value = distractors[0] || '';
      document.getElementById('inpD2').value = distractors[1] || '';
      document.getElementById('inpD3').value = distractors[2] || '';
      document.getElementById('inpTags').value = [...fetched.liveTags].slice(0, 2).join(', ') || topShared.slice(0, 2).join(', ');
      showToast(`已拉取 ${target.name}`, 'emerald');
    } catch (err) {
      showToast(`拉取失败: ${err.message}`, 'rose');
    } finally {
      btn.disabled = false;
      btn.textContent = '随机拉图';
    }
  });

  document.getElementById('btnBuildZbp').addEventListener('click', () => {
    if (!encHasImage) {
      showToast('请先上传图片或随机拉图', 'amber');
      return;
    }
    const ans = document.getElementById('inpAns').value.trim();
    const d1 = document.getElementById('inpD1').value.trim();
    const d2 = document.getElementById('inpD2').value.trim();
    const d3 = document.getElementById('inpD3').value.trim();
    if (!ans || !d1 || !d2 || !d3) {
      showToast('请完整填写正确答案与 3 个干扰项', 'amber');
      return;
    }
    if (new Set([ans, d1, d2, d3]).size < 4) {
      showToast('正确答案与 3 个干扰项不能重复', 'amber');
      return;
    }
    const tags = document.getElementById('inpTags').value.trim() || '1girl';
    const compact = document.getElementById('chkCompactV3').checked;
    const meta = {
      answer: ans,
      choices: fisherYatesShuffle([ans, d1, d2, d3]),
      tags,
      dims: [encCanvas.width, encCanvas.height]
    };
    if (encMetaSeries) meta.series = encMetaSeries;
    if (encMetaCp) meta.cp = encMetaCp;

    builtPkg = encodeFullZBP(encCanvas, meta, 25);
    builtCompact = compact;
    builtText = serializeZBP(builtPkg, compact);
    const totalBytes = builtPkg.layers.reduce((a, l) => a + l.rawLength, 0);
    const totalSyms = builtPkg.layers.reduce((a, l) => a + l.totalSymbols, 0);
    const avgSave = builtPkg.layers.reduce((a, l) => a + l.savedPct, 0) / builtPkg.layers.length;
    document.getElementById('stBytes').textContent = `${(totalBytes / 1024).toFixed(1)} KB`;
    document.getElementById('stSyms').textContent = totalSyms.toLocaleString();
    document.getElementById('stSave').textContent = `-${avgSave.toFixed(1)}%`;
    document.getElementById('stFileSize').textContent = `${(builtText.length / 1024).toFixed(1)} KB`;
    document.getElementById('zbpPreviewBox').value = builtText.length > 2600
      ? builtText.slice(0, 2600) + `\n\n... [完整延迟谱共 ${(builtText.length / 1024).toFixed(1)} KB]`
      : builtText;
    document.getElementById('btnDownloadZbp').disabled = false;
    document.getElementById('btnTestMyZbp').disabled = false;
    document.getElementById('btnCopySnippet').disabled = false;
    showToast(`已生成 ${compact ? '紧凑 v3' : '经典 v2'} 延迟谱`, 'emerald');
  });

  document.getElementById('btnDownloadZbp').addEventListener('click', () => {
    if (!builtText) return;
    const prefix = builtCompact ? 'zbp-v3' : 'zbp-v2';
    const url = URL.createObjectURL(new Blob([builtText], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${prefix}-${Date.now().toString(36)}.zbp`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 .zbp 延迟谱', 'emerald');
  });

  document.getElementById('btnCopySnippet').addEventListener('click', async () => {
    const box = document.getElementById('zbpPreviewBox');
    const snippet = box.value.slice(0, 600);
    if (!snippet) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(snippet);
        showToast('已复制延迟谱片段', 'cyan');
        return;
      }
    } catch (_) {}
    try {
      box.focus();
      box.setSelectionRange(0, snippet.length);
      const ok = document.execCommand('copy');
      showToast(ok ? '已复制延迟谱片段' : '复制失败，请手动选中复制', ok ? 'cyan' : 'amber');
    } catch (_) {
      showToast('复制失败，请手动选中复制', 'amber');
    }
  });

  document.getElementById('btnTestMyZbp').addEventListener('click', () => {
    if (!builtPkg || game.loading) return;
    switchTab('play');
    document.getElementById('postCredit').textContent = '自定义制谱试玩';
    runProgressive204Decode(builtPkg);
  });
}
