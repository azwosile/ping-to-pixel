// ============== Ping2Pixel · App Controller, Quick Switch & Boot ==============

function switchTab(which) {
  const isPlay = which === 'play';
  const isEncode = which === 'encode';
  const isDecode = which === 'decode';
  document.getElementById('viewPlay').classList.toggle('hidden', !isPlay);
  document.getElementById('viewEncode').classList.toggle('hidden', !isEncode);
  const viewDecode = document.getElementById('viewDecode');
  if (viewDecode) viewDecode.classList.toggle('hidden', !isDecode);

  const tabs = [
    ['tabPlay', isPlay],
    ['tabEncode', isEncode],
    ['tabDecode', isDecode]
  ];
  for (const [id, active] of tabs) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-selected', String(active));
  }
  const toggleBtn = document.getElementById('btnToggleTelemetry');
  if (toggleBtn) toggleBtn.classList.toggle('hidden', !isPlay);
}

function registerLive204ServiceWorker() {
  if (location.protocol === 'file:' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

function applyTheme(theme, persist = false) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  if (persist) {
    try {
      localStorage.setItem('ping2pixel_theme', next);
    } catch (_) {}
  }
  const btn = document.getElementById('btnThemeToggle');
  if (btn) {
    const dark = next === 'dark';
    btn.textContent = dark ? '白天' : '暗夜';
    btn.setAttribute('aria-pressed', String(dark));
    btn.title = dark ? '切换为白天画廊模式' : '切换为暗夜显影模式';
  }
  const btnInSettings = document.getElementById('btnSettingsTheme');
  if (btnInSettings) {
    btnInSettings.textContent = next === 'dark' ? '切换为白天' : '切换为暗夜';
  }
  if (typeof drawSlotHistogram === 'function') drawSlotHistogram();
  if (typeof encHasImage !== 'undefined' && !encHasImage && typeof drawEmptyEncoderCanvas === 'function') {
    drawEmptyEncoderCanvas();
  }
}

function toggleTelemetryRail(forceCollapsed) {
  const view = document.getElementById('viewPlay');
  const btn = document.getElementById('btnToggleTelemetry');
  const willCollapse = typeof forceCollapsed === 'boolean'
    ? forceCollapsed
    : !view.classList.contains('telemetry-collapsed');
  view.classList.toggle('telemetry-collapsed', willCollapse);
  if (btn) {
    btn.setAttribute('aria-pressed', String(!willCollapse));
    btn.textContent = willCollapse ? '展开 204 遥测' : '收起 204 遥测';
  }
}

function saveProxyUrlFromInput(showSavedToast = false) {
  const inp = document.getElementById('inpWorkerUrl');
  if (!inp) return;
  const val = inp.value.trim();
  try {
    localStorage.setItem('zbp_worker_url', val);
  } catch (_) {}
  const guide = document.getElementById('proxyGuideCallout');
  if (guide && val) guide.classList.add('hidden');
  updatePoolHeader();
  if (showSavedToast) {
    showToast(val ? '已保存 Danbooru 跨域代理地址' : '已清空代理地址', 'emerald');
  }
}

function openSettingsModal() {
  const modal = document.getElementById('settingsModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  const openBtn = document.getElementById('btnOpenSettings');
  if (openBtn) openBtn.setAttribute('aria-expanded', 'true');
  const panel = modal.querySelector('.p2p-prefs-panel');
  if (panel) panel.scrollTop = 0;
}

function closeSettingsModal() {
  const modal = document.getElementById('settingsModal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
  const openBtn = document.getElementById('btnOpenSettings');
  if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
}

function toggleSettingsModal() {
  const modal = document.getElementById('settingsModal');
  if (!modal) return;
  if (modal.classList.contains('hidden')) openSettingsModal();
  else closeSettingsModal();
}

function onEl(id, eventName, handler) {
  const el = document.getElementById(id);
  if (el) el.addEventListener(eventName, handler);
}

function initAppBindings() {
  // Settings drawer bindings first so settings always open/close cleanly
  onEl('btnOpenSettings', 'click', (e) => {
    e.preventDefault();
    toggleSettingsModal();
  });
  onEl('btnCloseSettings', 'click', closeSettingsModal);
  onEl('settingsModal', 'click', (e) => {
    if (e.target.id === 'settingsModal') closeSettingsModal();
  });

  onEl('tabPlay', 'click', () => switchTab('play'));
  onEl('tabEncode', 'click', () => switchTab('encode'));
  onEl('tabDecode', 'click', () => switchTab('decode'));

  // Top-bar quick switch between Built-in .zbp and Danbooru Live API
  onEl('btnQuickZbp', 'click', () => {
    setPoolMode('zbp', { toast: true });
  });
  onEl('btnQuickDanbooru', 'click', () => {
    setPoolMode('danbooru', { openProxyGuideIfEmpty: true, toast: true });
  });

  // Collapsible 204 Telemetry Side Rail
  onEl('btnToggleTelemetry', 'click', () => toggleTelemetryRail());

  // Light / Dark Theme Toggle (both top bar and inside Settings drawer)
  const handleThemeToggle = () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
    showToast(next === 'dark' ? '已切换至黑夜显影模式' : '已切换至白天画廊模式', 'cyan');
  };
  onEl('btnThemeToggle', 'click', handleThemeToggle);
  onEl('btnSettingsTheme', 'click', handleThemeToggle);

  // PG-13 persistence & immediate feedback
  const chkPg13 = document.getElementById('chkPg13');
  if (chkPg13) {
    try {
      const savedPg13 = localStorage.getItem('ping2pixel_pg13');
      if (savedPg13 === '0' || savedPg13 === '1') chkPg13.checked = savedPg13 === '1';
    } catch (_) {}
    chkPg13.addEventListener('change', (e) => {
      const enabled = e.target.checked;
      try {
        localStorage.setItem('ping2pixel_pg13', enabled ? '1' : '0');
      } catch (_) {}
      showToast(enabled ? 'Danbooru 已启用全年龄 + PG-13 (g + s)' : 'Danbooru 已切至严格全年龄 (仅 rating: g)', 'cyan');
    });
  }

  // Restore default built-in Hong Kong ECS proxy
  onEl('btnResetProxy', 'click', () => {
    const inp = document.getElementById('inpWorkerUrl');
    if (!inp) return;
    inp.value = DEFAULT_PROXY_URL;
    saveProxyUrlFromInput(false);
    const statusEl = document.getElementById('proxyTestStatus');
    if (statusEl) {
      statusEl.className = 'proxy-status';
      statusEl.textContent = '已恢复内置默认香港 ECS 代理地址，可点击「测试连通」验证';
    }
    showToast('已恢复默认香港 ECS 代理地址', 'emerald');
  });

  // Reset current score & streak
  onEl('btnResetScore', 'click', () => {
    game.totalScore = 0;
    game.streak = 0;
    updateScoreHUD();
    updateLiveScoreBadge();
    showToast('已重置本局积分与连胜', 'cyan');
  });

  // Play controls
  onEl('btnPlayStart', 'click', drawNextRandomQuiz);
  document.getElementById('btnPlayStop').addEventListener('click', () => {
    game.runToken++;
    game.running = false;
    document.getElementById('btnPlayStop').disabled = true;
    document.getElementById('kpiLayer').textContent = '已停止';
    if (game.activeReveal?.workCanvas) {
      playCtx.imageSmoothingEnabled = true;
      playCtx.imageSmoothingQuality = 'medium';
      playCtx.drawImage(game.activeReveal.workCanvas, 0, 0, playCanvas.width, playCanvas.height);
    }
    game.activeReveal = null;
  });
  document.getElementById('btnHint').addEventListener('click', unlockHint);
  document.getElementById('btnRevealFull').addEventListener('click', async () => {
    if (!game.pkg) return;
    const token = ++game.runToken;
    game.running = false;
    game.activeReveal = null;
    document.getElementById('btnPlayStop').disabled = true;
    const l4 = game.pkg.layers[game.pkg.layers.length - 1];
    try {
      const bytes = decodeLayerInstant(l4);
      const drawn = await drawLayerBytesToCanvas(bytes, l4.mime, '原比例高清', token);
      if (!drawn || token !== game.runToken) return;
      document.getElementById('kpiLayer').textContent = '原比例高清';
      updateLadderUI(-1, new Set([0, 1, 2, 3]));
      document.getElementById('layerBar').style.width = '100%';
    } catch (err) {
      if (token === game.runToken) {
        document.getElementById('kpiLayer').textContent = '原图解码失败';
        showToast(`原图解码失败: ${err.message}`, 'rose');
      }
    }
  });

  // Settings pool radios (keep synced with top-bar quick switch)
  document.querySelectorAll('input[name="poolMode"]').forEach((r) => {
    r.addEventListener('change', (e) => setPoolMode(e.target.value, { toast: true }));
  });

  document.getElementById('selSeriesFilter').addEventListener('change', (e) => {
    game.seriesFilter = e.target.value;
    rebuildDanbooruDeck();
    updatePoolHeader();
  });

  document.getElementById('btnClearHistory').addEventListener('click', () => {
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch (_) {}
    rebuildDanbooruDeck();
    if (game.zbpDeck.length) {
      game.zbpDeck = buildBalancedDeck(game.zbpDeck, (x) => x.cp, (x) => x.id);
      game.zbpPtr = 0;
    }
    showToast('已清空历史记录并重新均衡洗牌', 'cyan');
  });

  document.getElementById('zbpFileInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const loaded = [];
    for (const f of files) {
      try {
        const pkg = parseZBP(await f.text());
        loaded.push({
          id: `local:${f.name}`,
          fileName: f.name,
          cp: resolveRosterCp(pkg.meta?.answer, pkg.meta?.cp || 'local'),
          pkg
        });
      } catch (err) {
        showToast(`${f.name} 解析失败: ${err.message}`, 'rose');
      }
    }
    if (loaded.length) {
      const deckMap = new Map(game.zbpDeck.map((item) => [item.id, item]));
      for (const item of loaded) deckMap.set(item.id, item);
      game.zbpDeck = buildBalancedDeck([...deckMap.values()], (x) => x.cp, (x) => x.id);
      game.zbpPtr = 0;
      setPoolMode('zbp');
      document.getElementById('settingsModal').classList.add('hidden');
      showToast(`已导入 ${loaded.length} 份延迟谱`, 'emerald');
      drawNextRandomQuiz();
    }
    e.target.value = '';
  });

  // Telemetry & audio bindings
  document.getElementById('btnAudio').addEventListener('click', (e) => {
    audioEnabled = !audioEnabled;
    e.currentTarget.textContent = audioEnabled ? '🔊' : '🔇';
    e.currentTarget.setAttribute('aria-pressed', String(audioEnabled));
    if (audioEnabled) playSymbolTone(4);
  });
  document.getElementById('btnKickRouter').addEventListener('click', () => {
    game.burstJitterUntil = performance.now() + 1800;
    showToast('已注入 1.8s 突发抖动，观察 ARQ 重传', 'rose');
  });
  document.getElementById('rngLanes').addEventListener('input', (e) => {
    game.lanes = parseInt(e.target.value, 10);
    document.getElementById('valLanes').textContent = String(game.lanes);
  });
  document.getElementById('rngMult').addEventListener('input', (e) => {
    game.mult = parseInt(e.target.value, 10);
    document.getElementById('valMult').textContent = `${game.mult}x`;
  });
  document.getElementById('rngJitter').addEventListener('input', (e) => {
    game.jitter = parseInt(e.target.value, 10);
    document.getElementById('valJitter').textContent = `${game.jitter}ms`;
  });
  document.getElementById('selRevealMode').addEventListener('change', (e) => {
    game.revealMode = e.target.value;
    if (!game.running && !game.pkg) {
      game.roundRevealMode = game.revealMode;
      updateLiveScoreBadge();
    }
  });

  const selLive204 = document.getElementById('selLive204Mode');
  if (selLive204) {
    selLive204.addEventListener('change', (e) => {
      game.live204Mode = e.target.value;
      if (game.live204Mode === 'sw') {
        registerLive204ServiceWorker();
        showToast('已启用本地 Service Worker 真实 204（按 F12 → Network 筛选 zbp204）', 'cyan');
      } else if (game.live204Mode === 'vps') {
        showToast('已启用公网真实 204（向香港 ECS /zbp204 发真实 HTTP/2 204 请求）', 'cyan');
      } else {
        showToast('已关闭真实 204 网络探针，仅保留本地仿真', 'amber');
      }
    });
  }

  // Proxy URL persistence & default built-in Hong Kong ECS proxy
  try {
    const savedWorker = localStorage.getItem('zbp_worker_url');
    document.getElementById('inpWorkerUrl').value = savedWorker === null ? DEFAULT_PROXY_URL : savedWorker;
  } catch (_) {
    document.getElementById('inpWorkerUrl').value = DEFAULT_PROXY_URL;
  }

  document.getElementById('inpWorkerUrl').addEventListener('input', () => saveProxyUrlFromInput(false));
  document.getElementById('inpWorkerUrl').addEventListener('change', () => saveProxyUrlFromInput(true));

  document.getElementById('btnTestProxy').addEventListener('click', async () => {
    const btn = document.getElementById('btnTestProxy');
    const statusEl = document.getElementById('proxyTestStatus');
    const url = document.getElementById('inpWorkerUrl').value.trim();
    saveProxyUrlFromInput(false);
    btn.disabled = true;
    btn.textContent = '检测中...';
    statusEl.className = 'proxy-status';
    statusEl.textContent = '正在向代理发送健康检查...';
    const result = await testProxyConnection(url);
    btn.disabled = false;
    btn.textContent = '测试连通';
    statusEl.className = `proxy-status ${result.ok ? 'is-ok' : 'is-err'}`;
    statusEl.textContent = result.message;
    if (result.ok) {
      showToast('代理连通正常，已就绪', 'emerald');
    } else {
      showToast('代理连通检测未通过', 'rose');
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (!document.getElementById('settingsModal').classList.contains('hidden')) {
      if (e.key === 'Escape') document.getElementById('settingsModal').classList.add('hidden');
      return;
    }
    if (document.getElementById('viewPlay').classList.contains('hidden')) return;
    const key = e.key.toLowerCase();
    if (e.code === 'Space') {
      e.preventDefault();
      drawNextRandomQuiz();
      return;
    }
    if (key === 'h') {
      unlockHint();
      return;
    }
    const map = { '1': 0, a: 0, '2': 1, b: 1, '3': 2, c: 2, '4': 3, d: 3 };
    if (key in map && !game.answered && game.pkg) {
      const btn = document.querySelectorAll('.choice-card')[map[key]];
      if (btn && !btn.disabled) btn.click();
    }
  });
}

// ============== Boot: Load roster.json & Lazy-Index zbp_pack/manifest.json ==============
(async function boot() {
  registerLive204ServiceWorker();
  const initialTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  try {
    initAppBindings();
  } catch (err) {
    console.error('[Ping2Pixel] initAppBindings error:', err);
  }
  try {
    if (typeof initWorkshopBindings === 'function') initWorkshopBindings();
  } catch (err) {
    console.error('[Ping2Pixel] initWorkshopBindings error:', err);
  }
  try {
    if (typeof initDecoderBindings === 'function') initDecoderBindings();
  } catch (err) {
    console.error('[Ping2Pixel] initDecoderBindings error:', err);
  }
  applyTheme(initialTheme, false);
  drawEmptyEncoderCanvas();
  drawSlotHistogram();

  drawCanvasMessage([
    { text: '点击「下一题」或按 Space 开始 204 零载荷显影', y: 248, color: '#e2e8f0', font: '15px sans-serif' },
    { text: '1-4 / A-D 抢答 · H 解锁提示 · 顶栏可一键切换 Danbooru 实时模式', y: 278, color: '#94a3b8', font: '13px sans-serif' }
  ]);

  if (location.protocol === 'file:') {
    game.poolMode = 'zbp';
    drawCanvasMessage([
      { text: '当前为 file:// 离线打开模式，已自动切换至 .zbp 题池', y: 228, color: '#fcd34d', font: '15px sans-serif' },
      { text: '请点击右上角「设置 → 批量导入本地 .zbp 文件」开始游玩', y: 258, color: '#e2e8f0', font: '13px sans-serif' },
      { text: '或通过本地 HTTP 服务启动: python -m http.server', y: 288, color: '#94a3b8', font: '12px monospace' }
    ]);
    showToast('检测到 file:// 打开，请在「设置」导入 .zbp 或改用 python -m http.server', 'amber');
  } else {
    try {
      const rr = await fetch('./roster.json', { cache: 'no-store' });
      if (rr.ok) {
        const data = await rr.json();
        if (Array.isArray(data) && data.length > 0) ROSTER = data;
      }
    } catch (_) {}

    try {
      const mr = await fetch('./zbp_pack/manifest.json', { cache: 'no-store' });
      if (mr.ok) {
        const mf = await mr.json();
        if (Array.isArray(mf.items) && mf.items.length > 0) {
          const items = mf.items.map((it) => ({
            id: `zbp:${it.file}`,
            fileName: it.file,
            cp: resolveRosterCp(it.answer, it.cp),
            url: `./zbp_pack/${it.file}`,
            pkg: null
          }));
          game.zbpDeck = buildBalancedDeck(items, (x) => x.cp, (x) => x.id);
          game.zbpPtr = 0;
          // Default to built-in .zbp pack for instant zero-latency start; top bar switches to Danbooru in 1 click
          game.poolMode = 'zbp';
          prefetchNextZbp();
        }
      }
    } catch (_) {}
  }

  populateSeriesFilter();
  rebuildDanbooruDeck();
  syncSeriesFilterState();
  updateScoreHUD();
  updatePoolHeader();
})();
