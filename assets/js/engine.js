// ============== Ping2Pixel · High-Performance Reveal Engine & Game State ==============

const playCanvas = document.getElementById('playCanvas');
const playCtx = playCanvas.getContext('2d');
const histCanvas = document.getElementById('histCanvas');
const histCtx = histCanvas.getContext('2d');

// Crisp high-contrast studio palette for bright gallery oscilloscope & waterfall
const slotColors = [
  '#1d4ed8', '#0284c7', '#0891b2', '#0d9488',
  '#059669', '#4f46e5', '#7c3aed', '#9333ea',
  '#d97706', '#ea580c', '#e11d48', '#be123c',
  '#c026d3', '#6366f1', '#64748b', '#475569'
];
const slotColorsDark = [
  '#38bdf8', '#22d3ee', '#34d399', '#4ade80',
  '#60a5fa', '#818cf8', '#a78bfa', '#c084fc',
  '#fbbf24', '#fb923c', '#fb7185', '#f43f5e',
  '#e879f9', '#93c5fd', '#94a3b8', '#64748b'
];

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

const game = {
  poolMode: 'danbooru',
  seriesFilter: 'all',
  danbooruDeck: [],
  danbooruPtr: 0,
  zbpDeck: [], // items: { id, fileName, cp, url?, pkg?, loadingPromise? }
  zbpPtr: 0,
  pkg: null,
  running: false,
  loading: false,
  answered: false,
  hintUsed: false,
  currentLayerIdx: 0,
  layerProgress: 0,
  decodeProgress: 0,
  decodeCompleted: false,
  roundRevealMode: 'scanline',
  totalScore: 0,
  streak: 0,
  reqCount: 0,
  headerBytes: 0,
  crcOk: 0,
  crcRetry: 0,
  arqFallbacks: 0,
  activeReveal: null,
  slotCounts: new Uint32Array(16),
  lanes: 32,
  mult: 12,
  jitter: 2,
  revealMode: 'scanline',
  live204Mode: 'sw', // 'sw' (local Service Worker real 204) | 'vps' (remote ECS/Worker /zbp204) | 'off'
  lastLive204At: 0,
  burstJitterUntil: 0,
  runToken: 0
};

function emitLive204Probe(layerName, chunkIdx, slot, simDelayMs) {
  if (game.live204Mode === 'off') return;
  if (location.protocol === 'file:') return;

  const now = performance.now();
  const minInterval = game.live204Mode === 'vps' ? 240 : 85;
  if (now - game.lastLive204At < minInterval) return;

  const clampedDelay = Math.max(5, Math.min(260, Math.round(simDelayMs)));
  const qs = `l=${encodeURIComponent(layerName)}&c=${chunkIdx}&slot=${slot}&d=${clampedDelay}&t=${Math.floor(now)}`;

  if (game.live204Mode === 'sw') {
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) return;
    game.lastLive204At = now;
    fetch(`./zbp204?${qs}`, { cache: 'no-store' }).catch(() => {});
  } else if (game.live204Mode === 'vps') {
    const base = getConfiguredProxyUrl();
    if (!base) return;
    game.lastLive204At = now;
    fetch(`${base}/zbp204?${qs}`, { mode: 'cors', cache: 'no-store' }).catch(() => {});
  }
}

const LAYER_SCORE_TIERS = [
  { max: 1600, min: 1200 }, // L1: 64px 轮廓盲猜
  { max: 1050, min: 750 },  // L2: 128px 五官显影
  { max: 600, min: 360 },   // L3: 256px 细节已明
  { max: 260, min: 100 }    // L4: 原比例高清保底
];
const COMPLETED_BASE_SCORE = 80;
const HINT_SCORE_FACTOR = 0.7; // -30%

function streakMultiplier(s) {
  if (s >= 12) return 2.2;
  if (s >= 8) return 1.8;
  if (s >= 5) return 1.5;
  if (s >= 3) return 1.25;
  if (s >= 2) return 1.1;
  return 1.0;
}

function formatMultiplier(m) {
  return Number.isInteger(m * 10) ? m.toFixed(1) : m.toFixed(2);
}

function revealDifficultyMultiplier(mode) {
  if (mode === 'edge_in') return 1.25;
  if (mode === 'scatter') return 1.1;
  return 1.0;
}

function currentBaseTierScore(layerIdx = game.currentLayerIdx, layerProg = game.layerProgress, completed = game.decodeCompleted) {
  if (completed) return COMPLETED_BASE_SCORE;
  const idx = Math.max(0, Math.min(LAYER_SCORE_TIERS.length - 1, layerIdx));
  const tier = LAYER_SCORE_TIERS[idx];
  const p = Math.max(0, Math.min(1, layerProg));
  return Math.round(tier.max - (tier.max - tier.min) * p);
}

function currentPotentialScore() {
  return currentBaseTierScore(game.currentLayerIdx, game.layerProgress, game.decodeCompleted);
}

function computeScoreGrade(layerIdx, completed, hintUsed) {
  if (completed) return { code: 'C', label: '高清保底' };
  if (layerIdx <= 0) return hintUsed ? { code: 'S', label: '极速锁定' } : { code: 'SSS', label: '盲猜瞬杀' };
  if (layerIdx === 1) return hintUsed ? { code: 'A', label: '精准识别' } : { code: 'S', label: '极速锁定' };
  if (layerIdx === 2) return hintUsed ? { code: 'B', label: '稳健命中' } : { code: 'A', label: '精准识别' };
  return { code: 'B', label: '稳健命中' };
}

function computeRoundScoreBreakdown() {
  const base = currentPotentialScore();
  const diffMult = revealDifficultyMultiplier(game.roundRevealMode);
  const streakMult = streakMultiplier(game.streak);
  const hintMult = game.hintUsed ? HINT_SCORE_FACTOR : 1.0;
  const total = Math.max(40, Math.round(base * diffMult * streakMult * hintMult));
  const grade = computeScoreGrade(game.currentLayerIdx, game.decodeCompleted, game.hintUsed);
  return { base, diffMult, streakMult, hintMult, total, grade };
}

function updateLiveScoreBadge() {
  const el = document.getElementById('liveDecayBadge');
  if (!el) return;
  if (game.answered) {
    el.textContent = '已结算';
    return;
  }
  const { total } = computeRoundScoreBreakdown();
  const tierLabel = game.decodeCompleted
    ? '保底'
    : (LAYER_SPECS[Math.min(game.currentLayerIdx, LAYER_SPECS.length - 1)]?.name || 'L1');
  el.textContent = `${tierLabel} · 可获 +${total}${game.hintUsed ? ' (-30%)' : ''}`;
}

function updateScoreHUD() {
  document.getElementById('kpiTotalScore').textContent = String(game.totalScore);
  document.getElementById('kpiStreak').textContent = `🔥 ${game.streak}`;
  document.getElementById('kpiMultBadge').textContent = `×${formatMultiplier(streakMultiplier(game.streak))}`;
}

function syncSeriesFilterState() {
  const sel = document.getElementById('selSeriesFilter');
  if (!sel) return;
  const isZbp = game.poolMode === 'zbp';
  sel.disabled = isZbp;
  sel.title = isZbp
    ? '当前为 .zbp 题池模式，作品筛选仅在 Danbooru 实时 API 模式下可用'
    : '筛选作品专场（仅 Danbooru 模式）';
}

function syncQuickPoolToggle() {
  const isZbp = game.poolMode === 'zbp';
  const hasProxy = Boolean(getConfiguredProxyUrl());

  const zbpRadio = document.querySelector('input[name="poolMode"][value="zbp"]');
  const danRadio = document.querySelector('input[name="poolMode"][value="danbooru"]');
  if (zbpRadio) zbpRadio.checked = isZbp;
  if (danRadio) danRadio.checked = !isZbp;

  const btnZbp = document.getElementById('btnQuickZbp');
  const btnDan = document.getElementById('btnQuickDanbooru');
  const dot = document.getElementById('quickProxyDot');

  if (btnZbp) {
    btnZbp.classList.toggle('is-active', isZbp);
    btnZbp.setAttribute('aria-pressed', String(isZbp));
  }
  if (btnDan) {
    btnDan.classList.toggle('is-active-accent', !isZbp);
    btnDan.setAttribute('aria-pressed', String(!isZbp));
    btnDan.title = hasProxy
      ? '一键切换至 Danbooru 实时抽图（代理已配置）'
      : '切换至 Danbooru 实时抽图（尚未配置代理，点击将打开配置指引）';
  }
  if (dot) {
    dot.classList.toggle('is-ready', hasProxy);
  }
}

function updatePoolHeader() {
  const el = document.getElementById('headerPoolStatus');
  const hasProxy = Boolean(getConfiguredProxyUrl());
  if (game.poolMode === 'zbp') {
    if (location.protocol === 'file:' && game.zbpDeck.length === 0) {
      el.textContent = 'file:// 本地模式 · 请在「设置」导入 .zbp 或改用 python -m http.server';
    } else {
      el.textContent = `内置 / 本地 .zbp 题池 (${game.zbpDeck.length} 题 · 按需懒加载)`;
    }
  } else {
    const filtered = getFilteredRoster();
    el.textContent = `Danbooru 实时 API (${filtered.length} 角色${hasProxy ? ' · 代理已就绪' : ' · 未配代理'})`;
  }
  const zbpLabel = document.getElementById('zbpPoolLabel');
  const danLabel = document.getElementById('danbooruPoolLabel');
  if (zbpLabel) zbpLabel.textContent = `内置 / 本地 .zbp 题池 (${game.zbpDeck.length} 题)`;
  if (danLabel) danLabel.textContent = `Danbooru 实时 API (${ROSTER.length} 角色)`;
  syncQuickPoolToggle();
}

function setPoolMode(mode, { openProxyGuideIfEmpty = false, toast = false } = {}) {
  const next = mode === 'danbooru' ? 'danbooru' : 'zbp';
  const changed = game.poolMode !== next;
  game.poolMode = next;
  syncSeriesFilterState();
  updatePoolHeader();

  if (next === 'danbooru') {
    const hasProxy = Boolean(getConfiguredProxyUrl());
    if (!hasProxy && openProxyGuideIfEmpty) {
      const guide = document.getElementById('proxyGuideCallout');
      if (guide) guide.classList.remove('hidden');
      if (typeof openSettingsModal === 'function') openSettingsModal();
      else {
        const modal = document.getElementById('settingsModal');
        if (modal) modal.classList.remove('hidden');
      }
      const inp = document.getElementById('inpWorkerUrl');
      if (inp) {
        setTimeout(() => inp.focus(), 40);
      }
      showToast('已切换至 Danbooru 模式，请填写 HTTPS 代理地址（如香港 ECS）', 'amber');
      return;
    }
    if (toast && changed) {
      showToast('已切换至 Danbooru 实时 API，按 Space 或点击「下一题」抽图', 'cyan');
    }
  } else if (toast && changed) {
    showToast(`已切换至内置 .zbp 题池 (${game.zbpDeck.length} 题)`, 'cyan');
  }
}

function getFilteredRoster() {
  if (game.seriesFilter === 'all') return ROSTER;
  return ROSTER.filter((c) => c.cp === game.seriesFilter);
}

function rebuildDanbooruDeck() {
  game.danbooruDeck = buildBalancedDeck(getFilteredRoster(), (c) => c.cp, (c) => `char:${c.tag}`);
  game.danbooruPtr = 0;
}

function populateSeriesFilter() {
  const sel = document.getElementById('selSeriesFilter');
  const prev = sel.value;
  const counts = new Map();
  const labels = new Map();
  for (const c of ROSTER) {
    counts.set(c.cp, (counts.get(c.cp) || 0) + 1);
    labels.set(c.cp, c.series || c.cp);
  }
  sel.textContent = '';
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = `全作品 (${ROSTER.length})`;
  sel.appendChild(allOpt);

  [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([cp, cnt]) => {
      const opt = document.createElement('option');
      opt.value = cp;
      opt.textContent = `${labels.get(cp)} (${cnt})`;
      sel.appendChild(opt);
    });
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function gauss() {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function drawSlotHistogram() {
  const ctx = histCtx;
  const w = histCanvas.width;
  const h = histCanvas.height;
  const dark = isDarkTheme();
  const palette = dark ? slotColorsDark : slotColors;
  ctx.clearRect(0, 0, w, h);
  const maxC = Math.max(1, ...game.slotCounts);
  const padL = 6;
  const padR = 6;
  const padB = 20;
  const padT = 8;
  const bw = (w - padL - padR) / 16;

  ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(17, 22, 34, 0.08)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const y = padT + ((h - padT - padB) * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
  }
  for (let s = 0; s < 16; s++) {
    const barH = (game.slotCounts[s] / maxC) * (h - padT - padB);
    const x = padL + s * bw;
    ctx.fillStyle = palette[s];
    ctx.fillRect(x + 2, h - padB - barH, Math.max(4, bw - 4), barH);
    if (s % 2 === 0 || s === 15) {
      ctx.fillStyle = dark ? '#94a3b8' : '#5b677c';
      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(s === 0 ? '0ms' : `S${s}`, x + bw / 2, h - 4);
    }
  }
  document.getElementById('histMeta').textContent = `${game.reqCount} reqs`;
}

function pushWaterfall(layerName, chunkIdx, symIdx, delayMs, slot, isRetry) {
  const list = document.getElementById('waterfallList');
  if (list.firstChild && list.firstChild.textContent.includes('等待')) list.textContent = '';
  const row = document.createElement('div');
  row.className = 'wf-row';
  const pct = Math.min(100, Math.max(5, (delayMs / (15 * (game.pkg ? game.pkg.stepMs : 25) + 35)) * 100));

  const colPath = document.createElement('div');
  colPath.className = `wf-path truncate${isRetry ? ' is-retry' : ''}`;
  colPath.textContent = `/zbp?l=${layerName}&c=${chunkIdx}${isRetry ? ' [ARQ]' : ''}`;

  const colStatus = document.createElement('div');
  colStatus.className = 'wf-status';
  colStatus.textContent = '204';

  const colDelay = document.createElement('div');
  colDelay.className = 'wf-delay';
  colDelay.textContent = `${delayMs.toFixed(0)}ms`;

  const colBarWrap = document.createElement('div');
  const barTrack = document.createElement('div');
  barTrack.className = 'wf-bar-track';
  const barFill = document.createElement('div');
  barFill.className = 'wf-bar-fill';
  barFill.style.width = `${pct}%`;
  barFill.style.background = slotColors[slot] || slotColors[0];
  barTrack.appendChild(barFill);
  colBarWrap.appendChild(barTrack);

  row.append(colPath, colStatus, colDelay, colBarWrap);
  list.prepend(row);
  while (list.children.length > 32) list.removeChild(list.lastChild);
}

function updateLadderUI(activeIdx, completedLayers) {
  ['ladderL1', 'ladderL2', 'ladderL3', 'ladderL4'].forEach((id, i) => {
    const el = document.getElementById(id);
    const meta = el.querySelector('[data-meta]');
    const layer = game.pkg ? game.pkg.layers[i] : null;
    const kb = layer ? `${(layer.rawLength / 1024).toFixed(1)} KB` : '';
    el.classList.remove('is-done', 'is-active');
    if (completedLayers.has(i)) {
      el.classList.add('is-done');
      meta.textContent = `已解码 · ${kb}`;
    } else if (i === activeIdx && game.running) {
      el.classList.add('is-active');
      meta.textContent = `接收中 · ${kb}`;
    } else {
      meta.textContent = layer ? `排队中 · ${kb}` : '待机';
    }
  });
}

function setChoicesGridMessage(msg) {
  const grid = document.getElementById('choicesGrid');
  grid.textContent = '';
  const info = document.createElement('div');
  info.className = 'choices-empty';
  info.textContent = msg;
  grid.appendChild(info);
}

function renderQuizChoices() {
  const grid = document.getElementById('choicesGrid');
  grid.textContent = '';
  if (!game.pkg) return;
  game.hintUsed = false;
  const hintEl = document.getElementById('simTagHint');
  hintEl.textContent = '提示已隐藏（按 H 解锁）';
  hintEl.classList.remove('is-unlocked');
  document.getElementById('btnHint').disabled = false;

  const opts = fisherYatesShuffle(game.pkg.meta.choices);
  const labels = ['A', 'B', 'C', 'D'];
  opts.forEach((opt, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.choice = opt;
    btn.dataset.idx = String(idx);
    btn.className = 'choice-card';

    const badge = document.createElement('span');
    badge.className = 'choice-key mono';
    badge.textContent = labels[idx] || String(idx + 1);

    const label = document.createElement('span');
    label.className = 'truncate';
    label.textContent = opt;

    btn.append(badge, label);
    btn.addEventListener('click', () => handleAnswer(opt, btn));
    grid.appendChild(btn);
  });
}

const HINT_TAG_LABELS = {
  black_hair: '黑发', blonde_hair: '金发', blue_hair: '蓝发', brown_hair: '棕发',
  green_hair: '绿发', grey_hair: '灰发', orange_hair: '橙发', pink_hair: '粉发',
  purple_hair: '紫发', red_hair: '红发', silver_hair: '银发', white_hair: '白发',
  aqua_hair: '青发', multicolored_hair: '挑染/多色发', 'two-tone_hair': '双色发', gradient_hair: '渐变发',
  amber_eyes: '琥珀瞳', aqua_eyes: '青瞳', black_eyes: '黑瞳', blue_eyes: '蓝瞳',
  brown_eyes: '棕瞳', green_eyes: '绿瞳', grey_eyes: '灰瞳', orange_eyes: '橙瞳',
  pink_eyes: '粉瞳', purple_eyes: '紫瞳', red_eyes: '红瞳', yellow_eyes: '黄瞳', heterochromia: '异色瞳',
  twintails: '双马尾', ponytail: '单马尾', side_ponytail: '侧马尾', braid: '麻花辫',
  hair_bun: '丸子头', short_hair: '短发', long_hair: '长发', very_long_hair: '超长发',
  ahoge: '呆毛', hat: '戴帽', ribbon: '丝带', red_ribbon: '红丝带',
  hairband: '发箍', hair_ornament: '发饰', horns: '有角', halo: '光环',
  animal_ears: '兽耳', cat_ears: '猫耳', fox_ears: '狐耳', elf: '精灵耳',
  glasses: '眼镜', maid: '女仆装', tail: '尾巴', blindfold: '眼罩', eyepatch: '独眼罩',
  black_dress: '黑礼服'
};

const NOISY_HINT_TAGS = new Set([
  '1girl', 'solo', 'hair_between_eyes', 'closed_eyes', 'half-closed_eyes', 'empty_eyes',
  'sparkling_eyes', 'rolling_eyes', 'wide-eyed', 'floating_hair', 'messy_hair',
  'hair_over_one_eye', 'hair_over_shoulder', 'short_hair_with_long_locks', 'looking_at_viewer'
]);

function buildSmartHint(meta) {
  if (!meta) return '线索暂缺';
  const rawTags = String(meta.tags || '')
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Filter out noisy / generic Danbooru tags while preserving clean known traits & custom non-ASCII tags
  const cleanTags = [];
  const seen = new Set();
  for (const t of rawTags) {
    const key = t.toLowerCase();
    if (NOISY_HINT_TAGS.has(key) || seen.has(key)) continue;
    const isKnown = Object.prototype.hasOwnProperty.call(HINT_TAG_LABELS, key);
    const isCustomLabel = !/^[a-z0-9_-]+$/i.test(t);
    if (isKnown || isCustomLabel) {
      seen.add(key);
      cleanTags.push({ raw: t, key, label: HINT_TAG_LABELS[key] || t });
    }
  }

  // Fallback to target's ROSTER traits if meta.tags had only noise
  const targetRoster = ROSTER.find((c) => c.name === meta.answer);
  if (cleanTags.length === 0 && targetRoster && Array.isArray(targetRoster.app)) {
    for (const t of targetRoster.app) {
      const key = String(t).toLowerCase();
      if (NOISY_HINT_TAGS.has(key) || seen.has(key)) continue;
      if (Object.prototype.hasOwnProperty.call(HINT_TAG_LABELS, key)) {
        seen.add(key);
        cleanTags.push({ raw: t, key, label: HINT_TAG_LABELS[key] });
      }
    }
  }

  // Inspect distractors in ROSTER to pick ONE clue that helps narrow choices without spoiling instantly
  const distractors = (meta.choices || [])
    .filter((name) => name !== meta.answer)
    .map((name) => ROSTER.find((c) => c.name === name))
    .filter(Boolean);

  const seriesText = (meta.series || targetRoster?.series || '').trim();
  const distractorSameSeries = seriesText
    ? distractors.filter((d) => (d.series || '') === seriesText).length
    : 0;

  if (cleanTags.length > 0) {
    // Score each tag: prefer moderate discrimination (eliminates 1-2 distractors, doesn't trivially leak unique answer when avoidable)
    const scored = cleanTags.map((item) => {
      const matchCount = distractors.filter((d) => Array.isArray(d.app) && d.app.includes(item.key)).length;
      let rank = 1;
      if (distractors.length > 0) {
        if (matchCount === 1) rank = 4;       // Best: narrows 4 choices down to ~2
        else if (matchCount === 2) rank = 3;  // Still narrows gently
        else if (matchCount === 0) rank = 2;  // Stronger clue if no overlap exists
        else rank = 0;                        // Shared by all distractors -> unhelpful
      }
      return { item, rank, jitter: Math.random() * 0.5 };
    }).sort((a, b) => (b.rank + b.jitter) - (a.rank + a.jitter));

    const best = scored[0];
    if (best && (best.rank > 0 || !seriesText)) {
      return `特征 · ${best.item.label}`;
    }
  }

  // Only show series as sole clue when no better single trait is available (and not all choices share the same series)
  if (seriesText && (distractors.length === 0 || distractorSameSeries < distractors.length)) {
    return `作品 · ${seriesText}`;
  }
  if (cleanTags.length > 0) {
    return `特征 · ${cleanTags[0].label}`;
  }
  return '特征 · 单人角色';
}

function unlockHint() {
  if (!game.pkg || game.answered || game.hintUsed) return;
  game.hintUsed = true;
  document.getElementById('btnHint').disabled = true;
  const hintText = buildSmartHint(game.pkg.meta);
  const el = document.getElementById('simTagHint');
  el.textContent = `提示: ${hintText}`;
  el.classList.add('is-unlocked');
  updateLiveScoreBadge();
  showToast('已解锁 1 条线索（本题得分 ×0.7）', 'amber');
}

function handleAnswer(selected, clickedBtn) {
  if (game.answered || !game.pkg) return;
  game.answered = true;
  document.getElementById('btnHint').disabled = true;
  document.getElementById('liveDecayBadge').textContent = '已结算';
  const correct = selected === game.pkg.meta.answer;
  const breakdown = computeRoundScoreBreakdown();
  const gained = correct ? breakdown.total : 0;

  document.querySelectorAll('.choice-card').forEach((b) => {
    b.disabled = true;
    const txt = b.dataset.choice;
    if (txt === game.pkg.meta.answer) {
      b.classList.add('is-correct');
    } else if (b === clickedBtn && !correct) {
      b.classList.add('is-wrong');
    } else {
      b.classList.add('is-dimmed');
    }
  });

  const banner = document.getElementById('resultBanner');
  banner.classList.remove('hidden', 'is-correct', 'is-wrong');
  const layerName = game.decodeCompleted
    ? '高清保底'
    : (LAYER_SPECS[Math.min(game.currentLayerIdx, 3)] || LAYER_SPECS[0]).name;
  if (correct) {
    game.totalScore += gained;
    game.streak++;
    const factors = [`基础 ${breakdown.base}`];
    if (breakdown.diffMult > 1) factors.push(`难度 ×${formatMultiplier(breakdown.diffMult)}`);
    if (breakdown.streakMult > 1) factors.push(`连胜 ×${formatMultiplier(breakdown.streakMult)}`);
    if (breakdown.hintMult < 1) factors.push('提示 ×0.7');
    banner.classList.add('is-correct');
    banner.textContent = `[${breakdown.grade.code} ${breakdown.grade.label}] ${layerName} 命中「${game.pkg.meta.answer}」· ${factors.join(' · ')} = +${gained} 分`;
    showToast(`${breakdown.grade.code} ${breakdown.grade.label}！+${gained} 分`, 'emerald');
  } else {
    game.streak = 0;
    banner.classList.add('is-wrong');
    banner.textContent = `答错了，正确答案：${game.pkg.meta.answer}`;
    showToast('答错了，可解锁原图或按 Space 下一题', 'rose');
  }
  updateScoreHUD();
  document.getElementById('btnRevealFull').classList.remove('hidden');
}

async function drawLayerBytesToCanvas(bytes, mime, labelPrefix, expectedToken = game.runToken) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  if (expectedToken !== game.runToken) {
    bmp.close();
    return false;
  }
  const dims = getValidDims(game.pkg?.meta?.dims);
  const targetW = dims ? dims[0] : (bmp.width >= bmp.height ? Math.max(512, bmp.width) : Math.round(Math.max(512, bmp.height) * (bmp.width / bmp.height)));
  const targetH = dims ? dims[1] : (bmp.height > bmp.width ? Math.max(512, bmp.height) : Math.round(Math.max(512, bmp.width) * (bmp.height / bmp.width)));
  if (playCanvas.width !== targetW || playCanvas.height !== targetH) {
    playCanvas.width = targetW;
    playCanvas.height = targetH;
  }
  playCtx.imageSmoothingEnabled = true;
  playCtx.imageSmoothingQuality = 'high';
  playCtx.clearRect(0, 0, playCanvas.width, playCanvas.height);
  playCtx.drawImage(bmp, 0, 0, playCanvas.width, playCanvas.height);
  document.getElementById('stageRes').textContent = `${labelPrefix} (${bmp.width}×${bmp.height})`;
  bmp.close();
  return true;
}

function buildPixelOrder(w, h, mode) {
  const n = w * h;
  const order = new Uint32Array(n);
  if (mode === 'scanline') {
    for (let i = 0; i < n; i++) order[i] = i;
    return order;
  }
  if (mode === 'scatter') {
    for (let i = 0; i < n; i++) order[i] = i;
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
    return order;
  }
  if (n <= 1) {
    if (n === 1) order[0] = 0;
    return order;
  }

  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;
  const invert = mode === 'edge_in';
  const maxDist = cx * cx + cy * cy + 1.0;
  const BUCKETS = 4096;
  const scale = (BUCKETS - 1) / maxDist;
  const qKeys = new Uint16Array(n);
  const counts = new Uint32Array(BUCKETS);

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const adx = dx < 0 ? -dx : dx;
      const ady = dy < 0 ? -dy : dy;
      const denom = adx + ady + 1e-6;
      const oct = dx >= 0
        ? (dy >= 0 ? dy / denom : 3 + adx / denom)
        : (dy >= 0 ? 1 + adx / denom : 2 + ady / denom);
      const dist = dx * dx + dy2 + oct * 0.235;
      const raw = invert ? (maxDist - dist) : dist;
      let q = (raw * scale) | 0;
      if (q < 0) q = 0;
      else if (q >= BUCKETS) q = BUCKETS - 1;
      const idx = rowOff + x;
      qKeys[idx] = q;
      counts[q]++;
    }
  }

  const offsets = new Uint32Array(BUCKETS);
  let acc = 0;
  for (let b = 0; b < BUCKETS; b++) {
    offsets[b] = acc;
    acc += counts[b];
  }
  for (let i = 0; i < n; i++) {
    order[offsets[qKeys[i]]++] = i;
  }
  return order;
}

async function prepareImageDataReveal(layer, baseCanvas) {
  const bmp = await createImageBitmap(new Blob([decodeLayerInstant(layer)], { type: layer.mime }));
  const dims = getValidDims(game.pkg?.meta?.dims);
  const targetW = dims ? dims[0] : (bmp.width >= bmp.height ? Math.max(512, bmp.width) : Math.round(Math.max(512, bmp.height) * (bmp.width / bmp.height)));
  const targetH = dims ? dims[1] : (bmp.height > bmp.width ? Math.max(512, bmp.height) : Math.round(Math.max(512, bmp.width) * (bmp.height / bmp.width)));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = bmp.width;
  srcCanvas.height = bmp.height;
  const sctx = srcCanvas.getContext('2d');
  sctx.drawImage(bmp, 0, 0);
  const srcImgData = sctx.getImageData(0, 0, bmp.width, bmp.height);
  const src32 = new Uint32Array(srcImgData.data.buffer);

  const workCanvas = document.createElement('canvas');
  workCanvas.width = bmp.width;
  workCanvas.height = bmp.height;
  const wctx = workCanvas.getContext('2d');
  if (baseCanvas) {
    wctx.imageSmoothingEnabled = true;
    wctx.drawImage(baseCanvas, 0, 0, bmp.width, bmp.height);
  } else {
    wctx.fillStyle = '#111622';
    wctx.fillRect(0, 0, bmp.width, bmp.height);
  }
  const workImgData = wctx.getImageData(0, 0, bmp.width, bmp.height);
  const work32 = new Uint32Array(workImgData.data.buffer);
  const w = bmp.width;
  const h = bmp.height;
  bmp.close();

  return { w, h, targetW, targetH, src32, workCanvas, wctx, workImgData, work32 };
}

function updateCrcHUD() {
  document.getElementById('kpiCrc').textContent = `CRC OK: ${game.crcOk} · ARQ: ${game.crcRetry} · Fallback: ${game.arqFallbacks}`;
}

async function runProgressive204Decode(pkg) {
  const token = ++game.runToken;
  game.pkg = pkg;
  game.running = true;
  game.answered = false;
  game.hintUsed = false;
  game.currentLayerIdx = 0;
  game.layerProgress = 0;
  game.decodeProgress = 0;
  game.decodeCompleted = false;
  game.roundRevealMode = game.revealMode;
  game.reqCount = 0;
  game.headerBytes = 0;
  game.crcOk = 0;
  game.crcRetry = 0;
  game.arqFallbacks = 0;
  game.activeReveal = null;
  game.slotCounts.fill(0);

  document.getElementById('resultBanner').classList.add('hidden');
  document.getElementById('btnRevealFull').classList.add('hidden');
  document.getElementById('btnPlayStop').disabled = false;
  document.getElementById('waterfallList').textContent = '';
  document.getElementById('kpiHeaderBurn').textContent = 'Header: 0.0 KB';
  updateCrcHUD();
  document.getElementById('layerBar').style.width = '0%';
  document.getElementById('stageRes').textContent = 'READY';
  updateLiveScoreBadge();
  drawSlotHistogram();
  renderQuizChoices();

  const completedLayers = new Set();
  const totalSymsAll = pkg.layers.reduce((a, l) => a + l.totalSymbols, 0);
  let doneSymsAll = 0;

  for (let li = 0; li < pkg.layers.length; li++) {
    if (token !== game.runToken) return;
    const layer = pkg.layers[li];
    game.currentLayerIdx = li;
    game.layerProgress = 0;
    updateLiveScoreBadge();
    document.getElementById('kpiLayer').textContent = `${layer.name} · 解码中`;
    document.getElementById('kpiHuffSave').textContent = `哈夫曼 -${layer.savedPct.toFixed(1)}%`;
    updateLadderUI(li, completedLayers);

    const layerBuf = new Uint8Array(layer.rawLength);
    const chunkOffsets = new Uint32Array(layer.chunkSlots.length);
    let accOff = 0;
    for (let ci = 0; ci < layer.chunkSlots.length; ci++) {
      chunkOffsets[ci] = accOff;
      accOff += Math.max(0, layer.chunkSlots[ci].length / 2 - 4);
    }

    const chunkQueue = layer.chunkSlots.map((_, ci) => ({ ci, retry: false, attempts: 0 }));
    let rev = null;
    let pxOrder = null;
    let pxCursor = 0;
    const totalChunks = layer.chunkSlots.length;
    let chunksDoneInLayer = 0;

    try {
      rev = await prepareImageDataReveal(layer, li > 0 ? playCanvas : null);
      if (token !== game.runToken) return;
      game.activeReveal = rev;
      document.getElementById('kpiLayer').textContent = `${layer.name} · ${rev.w}×${rev.h}`;
      if (li === 0) {
        playCanvas.width = rev.targetW;
        playCanvas.height = rev.targetH;
        playCtx.fillStyle = '#111622';
        playCtx.fillRect(0, 0, playCanvas.width, playCanvas.height);
      }
      pxOrder = buildPixelOrder(rev.w, rev.h, game.revealMode);
    } catch (err) {
      if (token !== game.runToken) return;
      console.warn(`[Ping2Pixel] ${layer.name} 渐进显影准备失败:`, err);
      document.getElementById('kpiLayer').textContent = `${layer.name} · ${layer.size}px`;
      showToast(`${layer.name} 渐进显影异常，将在本层完成时重绘: ${err.message}`, 'amber');
    }

    while (chunkQueue.length > 0) {
      if (token !== game.runToken) return;
      const tFrameStart = performance.now();
      let frameSimMs = 0;
      let lastChunkInfo = null;
      let pixelsAdvanced = false;

      while (chunkQueue.length > 0 && frameSimMs < 16) {
        const job = chunkQueue.shift();
        const slots = layer.chunkSlots[job.ci];
        const rxSlots = new Uint8Array(slots.length);
        const effStep = pkg.stepMs * (1 + Math.min(job.attempts, 3) * 0.6);
        const baseRtt = 14;
        let simDelaySum = 0;
        let lastDelay = baseRtt;
        let lastSlot = 0;

        for (let si = 0; si < slots.length; si++) {
          const activeJitter = performance.now() < game.burstJitterUntil ? Math.max(12, game.jitter * 3) : game.jitter;
          const simDelay = Math.max(4, baseRtt + slots[si] * effStep + gauss() * activeJitter);
          const decodedSlot = Math.max(0, Math.min(15, Math.round((simDelay - baseRtt) / effStep)));
          rxSlots[si] = decodedSlot;
          simDelaySum += simDelay;
          lastDelay = simDelay;
          lastSlot = decodedSlot;
          game.reqCount++;
          game.headerBytes += 224;
          game.slotCounts[decodedSlot]++;
          if (!job.retry) doneSymsAll++;
        }

        const chunkDelay = Math.min(130, (simDelaySum / Math.max(1, game.lanes)) / Math.max(1, game.mult));
        frameSimMs += chunkDelay;
        lastChunkInfo = { layerName: layer.name, ci: job.ci, symIdx: slots.length - 1, delay: lastDelay, slot: lastSlot, retry: job.retry };

        const chunkByteLen = slots.length / 2;
        const dataLen = chunkByteLen - 4;
        const decodedBytes = new Uint8Array(chunkByteLen);
        for (let i = 0; i < chunkByteLen; i++) {
          decodedBytes[i] = (layer.slotToSym[rxSlots[i * 2]] << 4) | layer.slotToSym[rxSlots[i * 2 + 1]];
        }
        const payloadSlice = decodedBytes.subarray(0, dataLen);
        const expectedCrc = ((decodedBytes[dataLen] << 24) | (decodedBytes[dataLen + 1] << 16) | (decodedBytes[dataLen + 2] << 8) | decodedBytes[dataLen + 3]) >>> 0;
        const actualCrc = crc32(payloadSlice);

        if (actualCrc !== expectedCrc && job.attempts < 4) {
          game.crcRetry++;
          chunkQueue.push({ ci: job.ci, retry: true, attempts: job.attempts + 1 });
        } else {
          let cleanSlice = payloadSlice;
          if (actualCrc === expectedCrc) {
            game.crcOk++;
          } else {
            const fb = new Uint8Array(dataLen);
            for (let i = 0; i < dataLen; i++) {
              fb[i] = (layer.slotToSym[slots[i * 2]] << 4) | layer.slotToSym[slots[i * 2 + 1]];
            }
            cleanSlice = fb;
            game.arqFallbacks++;
          }
          const offset = chunkOffsets[job.ci];
          layerBuf.set(cleanSlice.subarray(0, Math.min(dataLen, layer.rawLength - offset)), offset);
          chunksDoneInLayer++;

          if (rev && pxOrder) {
            const targetIdx = Math.min(pxOrder.length, Math.ceil((chunksDoneInLayer / totalChunks) * pxOrder.length));
            const src32 = rev.src32;
            const work32 = rev.work32;
            for (; pxCursor < targetIdx; pxCursor++) {
              const pIdx = pxOrder[pxCursor];
              work32[pIdx] = src32[pIdx];
            }
            pixelsAdvanced = true;
          }
        }
      }

      game.decodeProgress = doneSymsAll / Math.max(1, totalSymsAll);
      game.layerProgress = chunksDoneInLayer / Math.max(1, totalChunks);
      if (lastChunkInfo) {
        playSymbolTone(lastChunkInfo.slot);
        pushWaterfall(lastChunkInfo.layerName, lastChunkInfo.ci, lastChunkInfo.symIdx, lastChunkInfo.delay, lastChunkInfo.slot, lastChunkInfo.retry);
        emitLive204Probe(lastChunkInfo.layerName, lastChunkInfo.ci, lastChunkInfo.slot, lastChunkInfo.delay);
      }
      document.getElementById('kpiHeaderBurn').textContent = `Header: ${(game.headerBytes / 1024).toFixed(1)} KB`;
      updateCrcHUD();
      document.getElementById('layerBar').style.width = `${Math.min(100, game.decodeProgress * 100)}%`;
      updateLiveScoreBadge();
      drawSlotHistogram();

      if (rev && pxOrder && pixelsAdvanced) {
        rev.wctx.putImageData(rev.workImgData, 0, 0);
        playCtx.imageSmoothingEnabled = true;
        playCtx.imageSmoothingQuality = 'medium';
        playCtx.drawImage(rev.workCanvas, 0, 0, playCanvas.width, playCanvas.height);

        if (game.revealMode === 'scanline' && pxCursor < pxOrder.length) {
          const scanY = Math.floor(pxOrder[pxCursor] / rev.w) * (playCanvas.height / rev.h);
          playCtx.fillStyle = 'rgba(56, 189, 248, 0.78)';
          playCtx.fillRect(0, scanY, playCanvas.width, 2);
        }
        document.getElementById('stageRes').textContent = `${layer.name} 显影 ${Math.round((pxCursor / pxOrder.length) * 100)}%`;
      }

      const elapsedReal = performance.now() - tFrameStart;
      const sleepMs = Math.max(0, Math.min(130, Math.round(frameSimMs - elapsedReal)));
      if (sleepMs > 0 || chunkQueue.length > 0) {
        await new Promise((r) => setTimeout(r, sleepMs));
      }
      if (token !== game.runToken) return;
    }

    game.activeReveal = null;
    completedLayers.add(li);
    try {
      const drawn = await drawLayerBytesToCanvas(layerBuf, layer.mime, `${layer.name} 完成`, token);
      if (!drawn || token !== game.runToken) return;
    } catch (err) {
      if (token !== game.runToken) return;
      console.warn(`[Ping2Pixel] ${layer.name} 渲染失败:`, err);
      showToast(`${layer.name} 图像渲染失败: ${err.message}`, 'rose');
      game.running = false;
      document.getElementById('btnPlayStop').disabled = true;
      document.getElementById('kpiLayer').textContent = `${layer.name} 解码失败`;
      return;
    }
    updateLadderUI(li + 1, completedLayers);
    drawSlotHistogram();
  }

  if (token === game.runToken) {
    game.running = false;
    game.activeReveal = null;
    game.layerProgress = 1;
    game.decodeCompleted = true;
    document.getElementById('btnPlayStop').disabled = true;
    document.getElementById('kpiLayer').textContent = '高清解码完成';
    document.getElementById('layerBar').style.width = '100%';
    updateLiveScoreBadge();
    updateLadderUI(-1, completedLayers);
  }
}

// ============== Lazy-Loading .zbp & Background Prefetch ==============
async function ensureZbpLoaded(item) {
  if (item.pkg) return item.pkg;
  if (!item.loadingPromise && item.url) {
    item.loadingPromise = fetch(item.url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      })
      .then((txt) => {
        item.pkg = parseZBP(txt);
        item.cp = resolveRosterCp(item.pkg.meta?.answer, item.pkg.meta?.cp || item.cp);
        return item.pkg;
      })
      .catch((err) => {
        item.loadingPromise = null;
        throw err;
      });
  }
  return item.loadingPromise;
}

function prefetchNextZbp() {
  if (game.poolMode !== 'zbp' || game.zbpDeck.length === 0) return;
  const nextIdx = game.zbpPtr < game.zbpDeck.length ? game.zbpPtr : 0;
  const nextItem = game.zbpDeck[nextIdx];
  if (nextItem && !nextItem.pkg && nextItem.url) ensureZbpLoaded(nextItem).catch(() => {});
}

function prepareRoundReset(layerStatusText) {
  game.runToken++;
  game.running = false;
  game.pkg = null;
  game.activeReveal = null;
  game.answered = false;
  game.hintUsed = false;
  game.currentLayerIdx = 0;
  game.layerProgress = 0;
  game.decodeCompleted = false;
  document.getElementById('btnHint').disabled = true;
  document.getElementById('btnPlayStop').disabled = true;
  document.getElementById('resultBanner').classList.add('hidden');
  document.getElementById('btnRevealFull').classList.add('hidden');
  document.getElementById('kpiLayer').textContent = layerStatusText;
  setChoicesGridMessage('正在加载题目...');
}

function drawCanvasMessage(lines) {
  playCanvas.width = 512;
  playCanvas.height = 512;
  playCtx.fillStyle = '#111622';
  playCtx.fillRect(0, 0, 512, 512);
  playCtx.textAlign = 'center';
  lines.forEach(({ text, y, color, font }) => {
    playCtx.fillStyle = color;
    playCtx.font = font;
    playCtx.fillText(text, 256, y);
  });
}

async function drawNextRandomQuiz() {
  if (game.loading) return;

  if (game.poolMode === 'zbp') {
    if (game.zbpDeck.length === 0) {
      showToast('当前 .zbp 题池为空，请在「设置」中导入 .zbp 或切至 Danbooru 模式', 'amber');
      return;
    }
    if (game.zbpPtr >= game.zbpDeck.length) {
      game.zbpDeck = buildBalancedDeck(game.zbpDeck, (x) => x.cp, (x) => x.id);
      game.zbpPtr = 0;
      showToast('题池已完成一轮，已重新均衡洗牌', 'cyan');
    }
    const item = game.zbpDeck[game.zbpPtr++];
    prepareRoundReset('加载中...');
    game.loading = true;
    document.getElementById('btnPlayStart').disabled = true;
    try {
      const pkg = await ensureZbpLoaded(item);
      recordRecent(item.id);
      document.getElementById('postCredit').textContent = `${item.fileName}`;
      game.loading = false;
      document.getElementById('btnPlayStart').disabled = false;
      prefetchNextZbp();
      runProgressive204Decode(pkg);
    } catch (err) {
      game.loading = false;
      document.getElementById('btnPlayStart').disabled = false;
      document.getElementById('kpiLayer').textContent = '加载失败';
      setChoicesGridMessage(`加载 ${item.fileName} 失败，请点击「下一题」重试`);
      drawCanvasMessage([
        { text: `加载失败: ${err.message.slice(0, 48)}`, y: 256, color: '#fda4af', font: '15px sans-serif' }
      ]);
      showToast(`加载 ${item.fileName} 失败: ${err.message}`, 'rose');
    }
    return;
  }

  prepareRoundReset('拉取中...');
  game.loading = true;
  document.getElementById('btnPlayStart').disabled = true;
  drawCanvasMessage([
    { text: '正在从 Danbooru 拉取高分角色图...', y: 256, color: '#93c5fd', font: '15px sans-serif' }
  ]);

  try {
    if (game.danbooruPtr >= game.danbooruDeck.length) rebuildDanbooruDeck();
    const target = game.danbooruDeck[game.danbooruPtr++];
    const fetched = await fetchRandomDanbooruFemaleImage(target);
    recordRecent(`char:${target.tag}`);
    const { choices, topShared } = pickSimilarDistractors(target, fetched.liveTags);
    const tagLine = [...fetched.liveTags].slice(0, 2).join(', ') || topShared.slice(0, 2).join(', ');
    document.getElementById('postCredit').textContent = `#${fetched.postId} · ★${fetched.score}`;
    const pkg = encodeFullZBP(
      fetched.canvas,
      {
        answer: target.name,
        choices,
        tags: tagLine,
        series: target.series || '',
        cp: target.cp,
        dims: [fetched.canvas.width, fetched.canvas.height]
      },
      25
    );
    game.loading = false;
    document.getElementById('btnPlayStart').disabled = false;
    runProgressive204Decode(pkg);
  } catch (err) {
    game.loading = false;
    document.getElementById('btnPlayStart').disabled = false;
    document.getElementById('kpiLayer').textContent = '拉取失败';
    setChoicesGridMessage('Danbooru 拉取失败，请检查代理配置或点顶栏切回内置 .zbp 题池');
    drawCanvasMessage([
      { text: `连接受限: ${err.message.slice(0, 48)}`, y: 242, color: '#fda4af', font: '15px sans-serif' },
      { text: '点击右上角「设置」填写 HTTPS 代理，或切回内置 .zbp 题池', y: 272, color: '#cbd5e1', font: '13px sans-serif' }
    ]);
    showToast(err.message, 'rose');
  }
}
