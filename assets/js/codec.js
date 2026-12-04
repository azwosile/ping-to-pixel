// ============== Ping2Pixel · ZBP-204 v2 / v3 Codec & Validator ==============

const LAYER_SPECS = [
  { name: 'L1', size: 64, q: 0.38 },
  { name: 'L2', size: 128, q: 0.55 },
  { name: 'L3', size: 256, q: 0.72 },
  { name: 'L4', size: 768, q: 0.85 }
];
const CHUNK_PAYLOAD = 64;
const ALLOWED_LAYER_MIMES = new Set(['image/webp', 'image/jpeg', 'image/png']);

function canvasToBytes(srcCanvas, maxEdge, quality) {
  const sw = srcCanvas.width || 512;
  const sh = srcCanvas.height || 512;
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const tw = Math.max(16, Math.round(sw * scale));
  const th = Math.max(16, Math.round(sh * scale));
  const tmp = document.createElement('canvas');
  tmp.width = tw;
  tmp.height = th;
  const ctx = tmp.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcCanvas, 0, 0, tw, th);

  let mime = 'image/webp';
  let dataUrl = tmp.toDataURL(mime, quality);
  if (!dataUrl.startsWith('data:image/webp')) {
    mime = 'image/jpeg';
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = tw;
    bgCanvas.height = th;
    const bctx = bgCanvas.getContext('2d');
    bctx.fillStyle = '#070b14';
    bctx.fillRect(0, 0, tw, th);
    bctx.drawImage(tmp, 0, 0);
    dataUrl = bgCanvas.toDataURL(mime, quality);
  }
  const bin = atob(dataUrl.split(',')[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime };
}

function encodeLayerToDelays(rawBytes, stepMs) {
  const chunks = [];
  for (let off = 0; off < rawBytes.length; off += CHUNK_PAYLOAD) {
    const slice = rawBytes.subarray(off, Math.min(off + CHUNK_PAYLOAD, rawBytes.length));
    const c = crc32(slice);
    const packed = new Uint8Array(slice.length + 4);
    packed.set(slice, 0);
    packed[slice.length] = (c >>> 24) & 0xFF;
    packed[slice.length + 1] = (c >>> 16) & 0xFF;
    packed[slice.length + 2] = (c >>> 8) & 0xFF;
    packed[slice.length + 3] = c & 0xFF;
    chunks.push(packed);
  }
  const freq = new Uint32Array(16);
  for (const ch of chunks) {
    for (let i = 0; i < ch.length; i++) {
      freq[(ch[i] >> 4) & 0x0F]++;
      freq[ch[i] & 0x0F]++;
    }
  }
  const order = Array.from({ length: 16 }, (_, i) => i).sort((a, b) => freq[b] - freq[a]);
  const symToSlot = new Uint8Array(16);
  const slotToSym = new Uint8Array(16);
  order.forEach((sym, slot) => {
    symToSlot[sym] = slot;
    slotToSym[slot] = sym;
  });

  let uSum = 0;
  let hSum = 0;
  const chunkSlots = chunks.map((ch) => {
    const slots = new Uint8Array(ch.length * 2);
    for (let i = 0; i < ch.length; i++) {
      const hi = (ch[i] >> 4) & 0x0F;
      const lo = ch[i] & 0x0F;
      slots[i * 2] = symToSlot[hi];
      slots[i * 2 + 1] = symToSlot[lo];
      uSum += (hi + lo) * stepMs;
      hSum += (symToSlot[hi] + symToSlot[lo]) * stepMs;
    }
    return slots;
  });
  return {
    rawLength: rawBytes.length,
    slotToSym,
    chunkSlots,
    totalSymbols: chunkSlots.reduce((acc, a) => acc + a.length, 0),
    savedPct: uSum > 0 ? Math.max(0, (1 - hSum / uSum) * 100) : 0
  };
}

function encodeFullZBP(srcCanvas, meta, stepMs = 25) {
  const layers = LAYER_SPECS.map((sp) => {
    const { bytes, mime } = canvasToBytes(srcCanvas, sp.size, sp.q);
    return { ...encodeLayerToDelays(bytes, stepMs), name: sp.name, size: sp.size, mime };
  });
  return { meta, stepMs, layers };
}

function serializeZBP(pkg, compactV3 = true) {
  const header = compactV3
    ? '# ZBP-204 Delay Score v3 (Compact Hex-Slot + Adaptive Progressive + Huffman + CRC32)'
    : '# ZBP-204 Delay Score v2 (Adaptive Progressive + Huffman + CRC32)';
  const lines = [header, `META:${utf8ToB64(JSON.stringify(pkg.meta))}`, `STEP:${pkg.stepMs}`];
  for (const l of pkg.layers) {
    lines.push(`LAYER:${l.name}:${l.mime}:${l.rawLength}:${Array.from(l.slotToSym).map((v) => v.toString(16)).join('')}`);
    for (const ch of l.chunkSlots) {
      if (compactV3) {
        let hex = '';
        for (let i = 0; i < ch.length; i++) hex += ch[i].toString(16);
        lines.push(`S:${hex}`);
      } else {
        const msArr = new Array(ch.length);
        for (let i = 0; i < ch.length; i++) msArr[i] = ch[i] * pkg.stepMs;
        lines.push(`C:${msArr.join(',')}`);
      }
    }
  }
  return lines.join('\n');
}

function getValidDims(dims) {
  if (!Array.isArray(dims) || dims.length !== 2) return null;
  const w = dims[0];
  const h = dims[1];
  if (Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0) return [w, h];
  return null;
}

function parseZBP(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('无效的 .zbp 延迟谱文件');
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  let meta = null;
  let stepMs = 25;
  let curLayer = null;
  let seenData = false;
  const layers = [];

  for (const line of lines) {
    if (line.startsWith('META:')) {
      if (meta !== null) throw new Error('无效的 .zbp 文件: 存在重复的 META 行');
      let jsonStr;
      try {
        jsonStr = b64ToUtf8(line.slice(5).trim());
      } catch (_) {
        throw new Error('META Base64 解码失败');
      }
      let parsed;
      try {
        parsed = JSON.parse(jsonStr);
      } catch (_) {
        throw new Error('META JSON 解析失败');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('META 必须为 JSON 对象');
      }
      if (typeof parsed.answer !== 'string' || !parsed.answer.trim()) {
        throw new Error('META.answer 必须为非空字符串');
      }
      if (!Array.isArray(parsed.choices) || parsed.choices.length === 0 || !parsed.choices.every((c) => typeof c === 'string' && c.trim().length > 0)) {
        throw new Error('META.choices 必须为非空字符串数组');
      }
      if (parsed.dims !== undefined && !getValidDims(parsed.dims)) {
        throw new Error('META.dims 必须为正整数二元组 [w, h]');
      }
      meta = parsed;
    } else if (line.startsWith('STEP:')) {
      if (seenData) throw new Error('STEP 行不能出现在 LAYER/S/C 数据之后');
      const rawStep = line.slice(5).trim();
      if (!/^\d+$/.test(rawStep)) throw new Error('STEP 必须为正整数');
      const parsedStep = parseInt(rawStep, 10);
      if (parsedStep <= 0) throw new Error('STEP 必须为正整数');
      stepMs = Math.max(10, parsedStep);
    } else if (line.startsWith('LAYER:')) {
      seenData = true;
      const parts = line.split(':');
      if (parts.length !== 5) throw new Error('LAYER 行格式错误（必须恰好包含 5 段）');
      const [, name, mime, rawLenStr, mapHex] = parts;
      if (!name) throw new Error('LAYER 名称不能为空');
      if (!ALLOWED_LAYER_MIMES.has(mime)) throw new Error(`不支持的 LAYER MIME 类型: ${mime}`);
      if (!/^\d+$/.test(rawLenStr)) throw new Error(`LAYER ${name} 长度无效`);
      const rawLength = parseInt(rawLenStr, 10);
      if (!Number.isSafeInteger(rawLength) || rawLength <= 0) throw new Error(`LAYER ${name} 长度必须为正整数`);
      if (!/^[0-9a-f]{16}$/i.test(mapHex)) throw new Error(`LAYER ${name} 映射表 mapHex 格式无效`);
      const slotToSym = new Uint8Array(16);
      const seenSyms = new Set();
      for (let i = 0; i < 16; i++) {
        const sym = parseInt(mapHex[i], 16);
        if (seenSyms.has(sym)) throw new Error(`LAYER ${name} 映射表存在重复符号`);
        seenSyms.add(sym);
        slotToSym[i] = sym;
      }
      const sp = LAYER_SPECS.find((x) => x.name === name) || { size: 768 };
      curLayer = { name, mime, rawLength, size: sp.size, slotToSym, chunkSlots: [], totalSymbols: 0, savedPct: 0, _u: 0, _h: 0 };
      layers.push(curLayer);
    } else if (line.startsWith('S:')) {
      seenData = true;
      if (!curLayer) throw new Error('S: 数据行出现在首个 LAYER 之前');
      const hex = line.slice(2).trim();
      if (!/^[0-9a-f]{10,}$/i.test(hex) || hex.length % 2 !== 0) {
        throw new Error(`LAYER ${curLayer.name} S: 符号串格式或长度无效`);
      }
      const slots = new Uint8Array(hex.length);
      let uSum = 0;
      let hSum = 0;
      for (let i = 0; i < hex.length; i++) {
        const slot = parseInt(hex[i], 16);
        slots[i] = slot;
        hSum += slot;
        uSum += curLayer.slotToSym[slot];
      }
      curLayer.chunkSlots.push(slots);
      curLayer.totalSymbols += slots.length;
      curLayer._u += uSum;
      curLayer._h += hSum;
    } else if (line.startsWith('C:')) {
      seenData = true;
      if (!curLayer) throw new Error('C: 数据行出现在首个 LAYER 之前');
      const rawC = line.slice(2).trim();
      const parts = rawC ? rawC.split(',').map((s) => s.trim()) : [];
      if (parts.length < 10 || parts.length % 2 !== 0) {
        throw new Error(`LAYER ${curLayer.name} C: 延迟序列长度无效`);
      }
      const slots = new Uint8Array(parts.length);
      let uSum = 0;
      let hSum = 0;
      for (let i = 0; i < parts.length; i++) {
        if (!/^\d+$/.test(parts[i])) throw new Error(`LAYER ${curLayer.name} C: 包含非整数延迟值`);
        const val = parseInt(parts[i], 10);
        const slot = Math.max(0, Math.min(15, Math.round(val / stepMs)));
        slots[i] = slot;
        hSum += slot;
        uSum += curLayer.slotToSym[slot];
      }
      curLayer.chunkSlots.push(slots);
      curLayer.totalSymbols += slots.length;
      curLayer._u += uSum;
      curLayer._h += hSum;
    } else {
      throw new Error(`无效的 .zbp 指令行: ${line.slice(0, 24)}`);
    }
  }

  if (!meta || layers.length === 0) throw new Error('无效的 .zbp 延迟谱文件');

  for (const l of layers) {
    if (l.chunkSlots.length === 0) throw new Error(`LAYER ${l.name} 缺少数据块`);
    let payloadTotal = 0;
    for (let ci = 0; ci < l.chunkSlots.length; ci++) {
      const slots = l.chunkSlots[ci];
      const byteLen = slots.length / 2;
      const dataLen = byteLen - 4;
      if (dataLen <= 0) throw new Error(`LAYER ${l.name} 第 ${ci + 1} 块长度过短`);
      const chunkBytes = new Uint8Array(byteLen);
      for (let i = 0; i < byteLen; i++) {
        chunkBytes[i] = (l.slotToSym[slots[i * 2]] << 4) | l.slotToSym[slots[i * 2 + 1]];
      }
      const payload = chunkBytes.subarray(0, dataLen);
      const expectedCrc = ((chunkBytes[dataLen] << 24) | (chunkBytes[dataLen + 1] << 16) | (chunkBytes[dataLen + 2] << 8) | chunkBytes[dataLen + 3]) >>> 0;
      if (crc32(payload) !== expectedCrc) {
        throw new Error(`LAYER ${l.name} 第 ${ci + 1} 块 CRC32 校验失败`);
      }
      payloadTotal += dataLen;
    }
    if (payloadTotal !== l.rawLength) {
      throw new Error(`LAYER ${l.name} 载荷总字节数 (${payloadTotal}) 与声明长度 (${l.rawLength}) 不一致`);
    }
    l.savedPct = l._u > 0 ? Math.max(0, (1 - l._h / l._u) * 100) : 0;
    delete l._u;
    delete l._h;
  }

  return { meta, stepMs, layers };
}

function decodeLayerInstant(layer) {
  if (!layer || !Array.isArray(layer.chunkSlots) || layer.chunkSlots.length === 0 || !Number.isInteger(layer.rawLength) || layer.rawLength <= 0) {
    throw new Error('无效的图层数据');
  }
  const out = new Uint8Array(layer.rawLength);
  let pos = 0;
  for (let ci = 0; ci < layer.chunkSlots.length; ci++) {
    const slots = layer.chunkSlots[ci];
    if (!slots || slots.length < 10 || slots.length % 2 !== 0) {
      throw new Error(`LAYER ${layer.name} 第 ${ci + 1} 块格式无效`);
    }
    const byteLen = slots.length / 2;
    const dataLen = byteLen - 4;
    if (pos + dataLen > layer.rawLength) {
      throw new Error(`LAYER ${layer.name} 第 ${ci + 1} 块超出声明长度`);
    }
    const chunkBytes = new Uint8Array(byteLen);
    for (let i = 0; i < byteLen; i++) {
      chunkBytes[i] = (layer.slotToSym[slots[i * 2]] << 4) | layer.slotToSym[slots[i * 2 + 1]];
    }
    const payload = chunkBytes.subarray(0, dataLen);
    const expectedCrc = ((chunkBytes[dataLen] << 24) | (chunkBytes[dataLen + 1] << 16) | (chunkBytes[dataLen + 2] << 8) | chunkBytes[dataLen + 3]) >>> 0;
    if (crc32(payload) !== expectedCrc) {
      throw new Error(`LAYER ${layer.name} 第 ${ci + 1} 块 CRC32 校验失败`);
    }
    out.set(payload, pos);
    pos += dataLen;
  }
  if (pos !== layer.rawLength) {
    throw new Error(`LAYER ${layer.name} 载荷长度不匹配 (${pos} !== ${layer.rawLength})`);
  }
  return out;
}
