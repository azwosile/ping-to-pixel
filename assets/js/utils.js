// ============== Ping2Pixel · Utilities, Audio & Smart Roster Engine ==============

function showToast(msg, tone = 'cyan') {
  const box = document.getElementById('toastBox');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast-item tone-${tone}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function fisherYatesShuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToUtf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

let audioCtx = null;
let audioEnabled = false;

function playSymbolTone(slot) {
  if (!audioEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 340 + slot * 72;
    gain.gain.setValueAtTime(0.022, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.045);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.05);
  } catch (_) {}
}

// ============== Shared Roster + Fallback (for file://) ==============
const FALLBACK_ROSTER = [
  { tag: 'hatsune_miku', name: '初音未来 (Hatsune Miku)', cp: 'vocaloid', series: 'Vocaloid', app: ['aqua_hair', 'twintails', 'aqua_eyes', 'long_hair'] },
  { tag: 'furina_(genshin_impact)', name: '芙宁娜 (Furina)', cp: 'genshin', series: '原神', app: ['white_hair', 'blue_hair', 'heterochromia', 'hat', 'short_hair'] },
  { tag: 'hu_tao_(genshin_impact)', name: '胡桃 (Hu Tao)', cp: 'genshin', series: '原神', app: ['brown_hair', 'twintails', 'red_eyes', 'hat', 'long_hair'] },
  { tag: 'firefly_(honkai:_star_rail)', name: '流萤 (Firefly)', cp: 'hsr', series: '崩坏：星穹铁道', app: ['silver_hair', 'long_hair', 'purple_eyes', 'hairband'] },
  { tag: 'hoshino_(blue_archive)', name: '小鸟游星野 (Hoshino)', cp: 'blue_archive', series: '蔚蓝档案', app: ['pink_hair', 'long_hair', 'ahoge', 'heterochromia', 'halo'] },
  { tag: 'artoria_pendragon_(fate)', name: '阿尔托莉雅 (Saber)', cp: 'fate', series: 'Fate', app: ['blonde_hair', 'ahoge', 'green_eyes', 'hair_bun'] },
  { tag: 'frieren', name: '芙莉莲 (Frieren)', cp: 'frieren', series: '葬送的芙莉莲', app: ['white_hair', 'silver_hair', 'twintails', 'green_eyes', 'elf'] },
  { tag: 'rem_(re:zero)', name: '雷姆 (Rem)', cp: 'rezero', series: 'Re:0', app: ['blue_hair', 'short_hair', 'blue_eyes', 'maid'] },
  { tag: 'gotoh_hitori', name: '后藤一里 (波奇酱)', cp: 'bocchi', series: '孤独摇滚', app: ['pink_hair', 'long_hair', 'blue_eyes', 'hair_ornament'] },
  { tag: 'hakurei_reimu', name: '博丽灵梦 (Reimu)', cp: 'touhou', series: '东方Project', app: ['brown_hair', 'red_ribbon', 'brown_eyes', 'long_hair'] },
  { tag: 'ellen_joe', name: '艾莲·乔 (Ellen Joe)', cp: 'zzz', series: '绝区零', app: ['black_hair', 'short_hair', 'red_eyes', 'maid', 'tail'] },
  { tag: '2b_(nier:automata)', name: '2B (NieR:Automata)', cp: 'nier', series: '尼尔：机械纪元', app: ['white_hair', 'short_hair', 'blindfold', 'black_dress'] }
];

let ROSTER = [...FALLBACK_ROSTER];

const HISTORY_KEY = 'zbp204_recent_history_v1';
const RECENT_LIMIT = 30;

function loadRecentHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function recordRecent(id) {
  if (!id) return;
  const list = loadRecentHistory().filter((x) => x !== id);
  list.unshift(id);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, RECENT_LIMIT)));
  } catch (_) {}
}

function weightedPick(items, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return items[Math.floor(Math.random() * items.length)];
  let r = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

function buildBalancedDeck(items, getCp, getId) {
  const recentSet = new Set(loadRecentHistory());
  const fresh = items.filter((x) => !recentSet.has(getId(x)));
  const stale = items.filter((x) => recentSet.has(getId(x)));

  function interleave(subset) {
    const buckets = new Map();
    for (const it of subset) {
      const cp = getCp(it) || 'other';
      if (!buckets.has(cp)) buckets.set(cp, []);
      buckets.get(cp).push(it);
    }
    for (const [k, arr] of buckets.entries()) buckets.set(k, fisherYatesShuffle(arr));
    const out = [];
    let lastCp = null;
    while (true) {
      const active = [...buckets.keys()].filter((k) => buckets.get(k).length > 0);
      if (active.length === 0) break;
      const cands = active.filter((k) => k !== lastCp);
      const pool = cands.length > 0 ? cands : active;
      const weights = pool.map((k) => Math.sqrt(buckets.get(k).length));
      const chosenCp = weightedPick(pool, weights);
      out.push(buckets.get(chosenCp).pop());
      lastCp = chosenCp;
    }
    return out;
  }
  return [...interleave(fresh), ...interleave(stale)];
}

function tagWeight(t) {
  if (t.endsWith('_hair')) return 3.0;
  if (['twintails', 'ahoge', 'short_hair', 'long_hair', 'very_long_hair', 'braid', 'ponytail', 'side_ponytail', 'hat', 'animal_ears', 'horns', 'halo'].includes(t)) return 2.0;
  if (t.endsWith('_eyes') || t === 'heterochromia') return 1.5;
  return 1.0;
}

function pickSimilarDistractors(target, liveTagsSet) {
  const tSet = new Set([...(target.app || []), ...(liveTagsSet || [])]);
  const scored = ROSTER
    .filter((c) => c.tag !== target.tag)
    .map((cand) => {
      const cSet = new Set(cand.app || []);
      const all = new Set([...tSet, ...cSet]);
      let inter = 0;
      let uni = 0;
      const shared = [];
      for (const tag of all) {
        const w = tagWeight(tag);
        uni += w;
        if (tSet.has(tag) && cSet.has(tag)) {
          inter += w;
          shared.push(tag);
        }
      }
      const appSim = uni > 0 ? inter / uni : 0;
      const sameCp = cand.cp === target.cp ? 0.22 : 0;
      return { cand, score: appSim * 0.78 + sameCp, shared };
    })
    .sort((a, b) => b.score - a.score);

  const remaining = scored.slice(0, 12);
  const picked = [];
  let sameCpCount = 0;
  const temp = 0.16;

  while (picked.length < 3 && remaining.length > 0) {
    const maxS = Math.max(...remaining.map((x) => x.score));
    const weights = remaining.map((x) => {
      let w = Math.exp((x.score - maxS) / temp);
      if (x.cand.cp === target.cp && sameCpCount >= 2) w *= 0.25;
      return w;
    });
    const chosen = weightedPick(remaining, weights);
    const idx = remaining.indexOf(chosen);
    if (idx >= 0) remaining.splice(idx, 1);
    picked.push(chosen);
    if (chosen.cand.cp === target.cp) sameCpCount++;
  }

  return {
    choices: fisherYatesShuffle([target.name, ...picked.map((x) => x.cand.name)]),
    topShared: picked[0] && picked[0].shared.length ? picked[0].shared : (target.app || []).slice(0, 3)
  };
}

function resolveRosterCp(answer, explicitCp) {
  if (explicitCp && explicitCp !== 'pack' && explicitCp !== 'local') return explicitCp;
  if (answer) {
    const hit = ROSTER.find((c) => c.name === answer);
    if (hit?.cp) return hit.cp;
  }
  return explicitCp || 'pack';
}
