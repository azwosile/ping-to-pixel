// ============== Ping2Pixel · Danbooru API, Proxy Health & Strict Filter ==============

const DEFAULT_PROXY_URL = 'https://47-243-160-24.sslip.io';
const BAD_TAGS = new Set(['1boy', '2girls', 'multiple_girls', 'multiple_boys', 'comic', '4koma', 'monochrome', 'greyscale']);

// Strict visual trait allowlist (eliminates noisy Danbooru tags like hair_between_eyes / closed_eyes / floating_hair)
const CLEAN_VISUAL_TAGS = new Set([
  'black_hair', 'blonde_hair', 'blue_hair', 'brown_hair', 'green_hair', 'grey_hair',
  'orange_hair', 'pink_hair', 'purple_hair', 'red_hair', 'silver_hair', 'white_hair',
  'aqua_hair', 'multicolored_hair', 'two-tone_hair', 'gradient_hair',
  'amber_eyes', 'aqua_eyes', 'black_eyes', 'blue_eyes', 'brown_eyes', 'green_eyes',
  'grey_eyes', 'orange_eyes', 'pink_eyes', 'purple_eyes', 'red_eyes', 'yellow_eyes', 'heterochromia',
  'twintails', 'ponytail', 'side_ponytail', 'braid', 'hair_bun', 'short_hair', 'long_hair', 'very_long_hair',
  'ahoge', 'hat', 'ribbon', 'red_ribbon', 'hairband', 'hair_ornament',
  'horns', 'halo', 'animal_ears', 'cat_ears', 'fox_ears', 'elf', 'glasses', 'maid', 'tail', 'blindfold', 'eyepatch'
]);

function getConfiguredProxyUrl() {
  return DEFAULT_PROXY_URL.replace(/\/+$/, '');
}

function wrapWithWorker(targetUrl) {
  const base = getConfiguredProxyUrl();
  return base ? `${base}/?url=${encodeURIComponent(targetUrl)}` : targetUrl;
}

function isAllowedRating(r) {
  const allowPg13 = document.getElementById('chkPg13')?.checked !== false;
  return allowPg13 ? (r === 'g' || r === 's') : (r === 'g');
}

function filterValidPosts(posts, minScore = 0) {
  return posts.filter((p) => {
    if (!isAllowedRating(p.rating) || p.tag_count_character !== 1) return false;
    if ((p.score || 0) < minScore) return false;
    if ((p.image_width || 0) < 512 || (p.image_height || 0) < 512) return false;
    if (!['jpg', 'png', 'webp'].includes(p.file_ext) || (!p.large_file_url && !p.file_url)) return false;
    const gtags = new Set((p.tag_string_general || '').split(' '));
    if (!gtags.has('1girl')) return false;
    for (const bt of BAD_TAGS) if (gtags.has(bt)) return false;
    return true;
  });
}

function pickRankWeightedPost(valid) {
  const ranked = [...valid].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 30);
  const weights = ranked.map((_, i) => 1 / Math.pow(i + 3, 0.7));
  return weightedPick(ranked, weights);
}

async function fetchRandomDanbooruFemaleImage(charObj) {
  const q = encodeURIComponent(`${charObj.tag} order:score`);
  const resp = await fetch(wrapWithWorker(`https://danbooru.donmai.us/posts.json?tags=${q}&limit=100`));
  if (!resp.ok) throw new Error(`Danbooru API HTTP ${resp.status}`);
  const posts = await resp.json();
  if (!Array.isArray(posts)) {
    throw new Error(`Danbooru API 返回异常: ${posts?.message || posts?.reason || '非数组响应'}`);
  }

  let valid = filterValidPosts(posts, 10);
  if (valid.length === 0) valid = filterValidPosts(posts, 0);
  if (valid.length === 0) {
    const allowPg13 = document.getElementById('chkPg13')?.checked !== false;
    const rTag = allowPg13 ? 'rating:g,s' : 'rating:g';
    const q2 = encodeURIComponent(`${charObj.tag} ${rTag}`);
    const r2 = await fetch(wrapWithWorker(`https://danbooru.donmai.us/posts.json?tags=${q2}&limit=100`));
    if (!r2.ok) throw new Error(`Danbooru Fallback HTTP ${r2.status}`);
    const p2 = await r2.json();
    if (!Array.isArray(p2)) {
      throw new Error(`Danbooru Fallback 返回异常: ${p2?.message || p2?.reason || '非数组响应'}`);
    }
    valid = filterValidPosts(p2, 5);
    if (valid.length === 0) valid = filterValidPosts(p2, 0);
  }
  if (valid.length === 0) throw new Error(`未找到 ${charObj.name} 的符合条件高清单人图`);

  const picked = pickRankWeightedPost(valid);
  const rawImgUrl = picked.large_file_url || picked.file_url;
  const imgUrl = wrapWithWorker(rawImgUrl);

  let bmp = null;
  try {
    const imgResp = await fetch(imgUrl, { mode: 'cors', referrerPolicy: 'no-referrer' });
    if (!imgResp.ok) throw new Error(`CDN HTTP ${imgResp.status}`);
    bmp = await createImageBitmap(await imgResp.blob());
  } catch (fetchErr) {
    throw new Error(`图片加载受限或网络异常，请稍后重试或切至内置 .zbp 题池 (${fetchErr.message})`);
  }

  const maxEdge = 768;
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const tw = Math.max(16, Math.round(bmp.width * scale));
  const th = Math.max(16, Math.round(bmp.height * scale));
  const c = document.createElement('canvas');
  c.width = tw;
  c.height = th;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, tw, th);
  if (bmp.close) bmp.close();

  const gtags = (picked.tag_string_general || '').split(' ').filter((t) => CLEAN_VISUAL_TAGS.has(t));
  return { canvas: c, postId: picked.id, score: picked.score || 0, liveTags: new Set(gtags) };
}
