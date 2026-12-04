#!/usr/bin/env python3
"""
ZBP-204 离线批量制谱脚本 v3（自适应原比例高清 + 紧凑十六进制槽位 + 均衡随机）
从共享 roster.json 读取跨作品热门女角色池，经 Danbooru 公开 API 抓取高分健康单人图，
按原图纵横比自适应缩放，生成四层渐进 WebP + 64B CRC32 + 哈夫曼 16 槽零延迟映射，
默认输出紧凑 v3 格式（体积缩减 ~75-80%），也支持 --v2 兼容旧版逗号毫秒谱。
"""
import argparse
import base64
import io
import json
import math
import os
import random
import re
import struct
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from PIL import Image

UA = "ZBP204-QuizPackBuilder/3.0 (Adaptive Aspect-Ratio Timing-Modulation Project)"
STEP_MS = 25
CHUNK_PAYLOAD = 64

LAYER_SPECS = [
    ("L1", 64,  38),
    ("L2", 128, 55),
    ("L3", 256, 72),
    ("L4", 768, 85),
]

BAD_TAGS = {"1boy", "2girls", "multiple_girls", "multiple_boys", "comic", "4koma", "monochrome", "greyscale"}
STALE_ZBP_RE = re.compile(r"^quiz_\d+_\d+\.zbp$")


def load_roster(roster_path: str) -> list[dict]:
    with open(roster_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, list) or not data:
        raise ValueError("roster.json 为空或格式无效")
    return data


def http_get(url: str, max_retries: int = 3, base_backoff: float = 0.8) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    last_err: Exception | None = None
    for attempt in range(max_retries):
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            last_err = e
            if e.code == 429 or 500 <= e.code < 600:
                if attempt + 1 < max_retries:
                    wait_s = base_backoff * (2 ** attempt)
                    retry_after = e.headers.get("Retry-After") if e.headers else None
                    if retry_after:
                        try:
                            wait_s = max(wait_s, float(retry_after))
                        except ValueError:
                            pass
                    time.sleep(min(10.0, wait_s))
                    continue
            raise RuntimeError(f"HTTP {e.code} {e.reason} for {url}") from e
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            last_err = e
            if attempt + 1 < max_retries:
                time.sleep(min(10.0, base_backoff * (2 ** attempt)))
                continue
            raise RuntimeError(f"Network error after {max_retries} attempts for {url}: {e}") from e
    raise RuntimeError(f"Request failed after {max_retries} attempts for {url}: {last_err}")


def tag_weight(tag: str) -> float:
    if tag.endswith("_hair"):
        return 3.0
    if tag in {"twintails", "ahoge", "short_hair", "long_hair", "very_long_hair", "braid", "ponytail", "side_ponytail", "hat", "animal_ears", "horns", "halo"}:
        return 2.0
    if tag.endswith("_eyes") or tag == "heterochromia":
        return 1.5
    return 1.0


def pick_balanced_roster(roster: list[dict], count: int) -> list[dict]:
    """按作品均衡轮转 + 随机抽样，避免连续多题来自同一作品。"""
    buckets: dict[str, list[dict]] = {}
    for ch in roster:
        buckets.setdefault(ch.get("cp", "other"), []).append(ch)
    for items in buckets.values():
        random.shuffle(items)

    selected: list[dict] = []
    last_cp = None
    while len(selected) < count:
        available_cps = [cp for cp, items in buckets.items() if items]
        if not available_cps:
            break
        candidates = [cp for cp in available_cps if cp != last_cp] or available_cps
        weights = [math.sqrt(len(buckets[cp])) for cp in candidates]
        chosen_cp = random.choices(candidates, weights=weights, k=1)[0]
        selected.append(buckets[chosen_cp].pop())
        last_cp = chosen_cp
    return selected


def pick_similar_distractors(target: dict, live_tags: list[str], roster: list[dict]) -> list[str]:
    """分层温度加权采样：从 Top 12 最相似候选中按 Softmax 权重抽取 3 位干扰项，避免选项僵化。"""
    t_set = set(target.get("app", [])) | set(live_tags)
    scored = []
    for cand in roster:
        if cand["tag"] == target["tag"]:
            continue
        c_set = set(cand.get("app", []))
        all_tags = t_set | c_set
        inter = sum(tag_weight(x) for x in (t_set & c_set))
        uni = sum(tag_weight(x) for x in all_tags) or 1.0
        app_sim = inter / uni
        same_cp = 0.22 if cand.get("cp") == target.get("cp") else 0.0
        score = app_sim * 0.78 + same_cp
        scored.append((score, cand))

    scored.sort(key=lambda x: x[0], reverse=True)
    pool = scored[:12]
    temp = 0.16
    picked_names: list[str] = []
    same_cp_count = 0
    remaining = list(pool)

    while len(picked_names) < 3 and remaining:
        max_s = max(s for s, _ in remaining)
        weights = []
        for s, cand in remaining:
            w = math.exp((s - max_s) / temp)
            if cand.get("cp") == target.get("cp") and same_cp_count >= 2:
                w *= 0.25
            weights.append(w)
        idx = random.choices(range(len(remaining)), weights=weights, k=1)[0]
        _, chosen = remaining.pop(idx)
        picked_names.append(chosen["name"])
        if chosen.get("cp") == target.get("cp"):
            same_cp_count += 1

    choices = [target["name"]] + picked_names
    random.shuffle(choices)
    return choices


def filter_valid_posts(posts: list[dict], allowed_ratings: set[str], min_score: int = 0) -> list[dict]:
    valid = []
    for p in posts:
        if p.get("rating") not in allowed_ratings:
            continue
        if p.get("tag_count_character") != 1:
            continue
        if (p.get("score") or 0) < min_score:
            continue
        if (p.get("image_width") or 0) < 512 or (p.get("image_height") or 0) < 512:
            continue
        if p.get("file_ext") not in ("jpg", "png", "webp"):
            continue
        if not (p.get("large_file_url") or p.get("file_url")):
            continue
        gtags = set((p.get("tag_string_general") or "").split())
        if "1girl" not in gtags:
            continue
        if gtags & BAD_TAGS:
            continue
        valid.append(p)
    return valid


def pick_rank_weighted_post(valid: list[dict]) -> dict:
    """按分数排序后在前 30 张内做平滑衰减权重随机，兼顾高画质与多样性。"""
    ranked = sorted(valid, key=lambda p: p.get("score", 0), reverse=True)[:30]
    weights = [1.0 / (i + 3) ** 0.7 for i in range(len(ranked))]
    return random.choices(ranked, weights=weights, k=1)[0]


def resize_keep_aspect(img: Image.Image, max_edge: int) -> Image.Image:
    w, h = img.size
    scale = min(1.0, max_edge / max(w, h))
    tw = max(16, int(round(w * scale)))
    th = max(16, int(round(h * scale)))
    return img if (tw == w and th == h) else img.resize((tw, th), Image.Resampling.LANCZOS)


def to_rgb_dark_bg(img: Image.Image) -> Image.Image:
    has_alpha = (
        img.mode in ("RGBA", "LA", "PA")
        or (img.mode == "P" and "transparency" in img.info)
        or ("transparency" in img.info)
    )
    if has_alpha:
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (7, 11, 20, 255))
        return Image.alpha_composite(bg, rgba).convert("RGB")
    return img.convert("RGB")


def parse_posts_json(raw_bytes: bytes, context: str) -> list[dict]:
    data = json.loads(raw_bytes.decode("utf-8"))
    if not isinstance(data, list):
        msg = data.get("message") or data.get("error") if isinstance(data, dict) else repr(data)
        raise ValueError(f"Danbooru API 返回非列表数据 ({context}): {msg}")
    return data


def fetch_character_image(
    char_obj: dict,
    max_dim: int = 768,
    allow_pg13: bool = True,
    min_score: int = 10,
    delay: float = 0.0,
):
    q = urllib.parse.quote(f"{char_obj['tag']} order:score")
    posts = parse_posts_json(
        http_get(f"https://danbooru.donmai.us/posts.json?tags={q}&limit=100"),
        "primary",
    )
    allowed = {"g", "s"} if allow_pg13 else {"g"}
    valid = filter_valid_posts(posts, allowed, min_score=min_score)
    if not valid and min_score > 0:
        valid = filter_valid_posts(posts, allowed, min_score=0)
    if not valid:
        if delay > 0:
            time.sleep(delay)
        rtag = "rating:g,s" if allow_pg13 else "rating:g"
        q2 = urllib.parse.quote(f"{char_obj['tag']} {rtag}")
        posts2 = parse_posts_json(
            http_get(f"https://danbooru.donmai.us/posts.json?tags={q2}&limit=100"),
            "fallback",
        )
        valid = filter_valid_posts(posts2, allowed, min_score=max(0, min_score // 2)) or filter_valid_posts(posts2, allowed, min_score=0)
    if not valid:
        return None

    picked = pick_rank_weighted_post(valid)
    img_url = picked.get("large_file_url") or picked.get("file_url")
    if delay > 0:
        time.sleep(delay)
    with Image.open(io.BytesIO(http_get(img_url))) as raw_img:
        img = to_rgb_dark_bg(raw_img)
    adaptive = resize_keep_aspect(img, max_dim)

    gtags = [
        t for t in (picked.get("tag_string_general") or "").split()
        if t.endswith("_hair") or t.endswith("_eyes") or t in {"twintails", "ahoge", "hat", "ribbon", "horns", "halo", "animal_ears"}
    ]
    return adaptive, picked["id"], picked.get("score", 0), gtags


def encode_layer_to_zbp_lines(img_base: Image.Image, layer_name: str, max_edge: int, quality: int, compact_v3: bool = True):
    resized = resize_keep_aspect(img_base, max_edge)
    buf = io.BytesIO()
    resized.save(buf, format="WEBP", quality=quality, method=6)
    raw_bytes = buf.getvalue()

    chunks = []
    for off in range(0, len(raw_bytes), CHUNK_PAYLOAD):
        sl = raw_bytes[off:off + CHUNK_PAYLOAD]
        crc = zlib.crc32(sl) & 0xFFFFFFFF
        chunks.append(sl + struct.pack(">I", crc))

    freq = [0] * 16
    for ch in chunks:
        for b in ch:
            freq[(b >> 4) & 0x0F] += 1
            freq[b & 0x0F] += 1

    order = sorted(range(16), key=lambda x: freq[x], reverse=True)
    sym_to_slot = [0] * 16
    slot_to_sym = [0] * 16
    for slot, sym in enumerate(order):
        sym_to_slot[sym] = slot
        slot_to_sym[slot] = sym

    map_hex = "".join(f"{v:x}" for v in slot_to_sym)
    lines = [f"LAYER:{layer_name}:image/webp:{len(raw_bytes)}:{map_hex}"]
    for ch in chunks:
        if compact_v3:
            hex_slots = "".join(
                f"{sym_to_slot[(b >> 4) & 0x0F]:x}{sym_to_slot[b & 0x0F]:x}"
                for b in ch
            )
            lines.append("S:" + hex_slots)
        else:
            ms_vals = []
            for b in ch:
                ms_vals.append(str(sym_to_slot[(b >> 4) & 0x0F] * STEP_MS))
                ms_vals.append(str(sym_to_slot[b & 0x0F] * STEP_MS))
            lines.append("C:" + ",".join(ms_vals))
    return lines, len(raw_bytes)


def load_prior_manifest_files(manifest_path: str) -> set[str]:
    prior: set[str] = set()
    if not os.path.isfile(manifest_path):
        return prior
    try:
        with open(manifest_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        items = data.get("items", []) if isinstance(data, dict) else []
        if isinstance(items, list):
            for it in items:
                if isinstance(it, dict):
                    fname = it.get("file")
                    if isinstance(fname, str) and fname and os.path.basename(fname) == fname and fname not in (".", ".."):
                        prior.add(fname)
    except Exception:
        pass
    return prior


def write_manifest_atomic(manifest_path: str, manifest_items: list[dict], compact_v3: bool) -> None:
    payload = {
        "version": 3 if compact_v3 else 2,
        "format": "v3" if compact_v3 else "v2",
        "count": len(manifest_items),
        "items": manifest_items,
    }
    out_dir = os.path.dirname(os.path.abspath(manifest_path))
    fd, tmp_path = tempfile.mkstemp(prefix=".manifest_", suffix=".tmp", dir=out_dir)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.replace(tmp_path, manifest_path)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def cleanup_stale_files(out_dir: str, prior_manifest_files: set[str], current_output_files: set[str]) -> list[str]:
    removed: list[str] = []
    for name in os.listdir(out_dir):
        if name == "manifest.json" or name in current_output_files:
            continue
        full = os.path.join(out_dir, name)
        if not os.path.isfile(full):
            continue
        if name in prior_manifest_files or STALE_ZBP_RE.match(name):
            os.remove(full)
            removed.append(name)
    return removed


def main():
    script_dir = os.path.dirname(os.path.abspath(__file__))
    parser = argparse.ArgumentParser(description="Batch generate adaptive ZBP-204 v3 .zbp quiz files from Danbooru")
    parser.add_argument("--roster", default=os.path.join(script_dir, "roster.json"), help="Path to shared roster.json")
    parser.add_argument("--out", default=os.path.join(script_dir, "zbp_pack"), help="Output directory (default: ./zbp_pack)")
    parser.add_argument("--count", type=int, default=32, help="Max number of quiz files to generate")
    parser.add_argument("--max-dim", type=int, default=768, help="Max longest edge in px (default: 768)")
    parser.add_argument("--min-score", type=int, default=10, help="Preferred minimum Danbooru post score (default: 10)")
    parser.add_argument("--delay", type=float, default=0.5, help="Polite delay in seconds between API calls")
    parser.add_argument("--strict-g", action="store_true", help="Only allow rating:g (default allows g + s / PG-13)")
    parser.add_argument("--v2", action="store_true", help="Export legacy comma-ms v2 format instead of compact hex v3")
    args = parser.parse_args()

    if args.count <= 0:
        parser.error("--count must be > 0")
    if args.max_dim < 64:
        parser.error("--max-dim must be >= 64")
    if args.min_score < 0:
        parser.error("--min-score must be >= 0")
    if not math.isfinite(args.delay) or args.delay < 0:
        parser.error("--delay must be >= 0")

    roster_all = load_roster(args.roster)
    os.makedirs(args.out, exist_ok=True)
    target_count = min(args.count, len(roster_all))
    pool = pick_balanced_roster(roster_all, len(roster_all))
    compact_v3 = not args.v2
    pad_width = max(2, len(str(args.count)))

    manifest_path = os.path.join(args.out, "manifest.json")
    prior_manifest_files = load_prior_manifest_files(manifest_path)

    manifest: list[dict] = []
    current_output_files: set[str] = set()
    success = 0

    try:
        for idx, ch in enumerate(pool, 1):
            if success >= target_count:
                break
            try:
                res = fetch_character_image(
                    ch,
                    max_dim=args.max_dim,
                    allow_pg13=(not args.strict_g),
                    min_score=args.min_score,
                    delay=args.delay,
                )
                if res is None:
                    print(f"[{idx:02d}/{len(pool)}] SKIP {ch['tag']}", flush=True)
                    if args.delay > 0:
                        time.sleep(args.delay)
                    continue
                img_base, post_id, score, gtags = res
                choices = pick_similar_distractors(ch, gtags, roster_all)
                tags_str = ", ".join(gtags[:4]) if gtags else ", ".join(ch.get("app", [])[:3])
                meta = {
                    "answer": ch["name"],
                    "choices": choices,
                    "tags": tags_str,
                    "series": ch.get("series", ""),
                    "cp": ch.get("cp", ""),
                    "post_id": post_id,
                    "dims": list(img_base.size),
                }
                meta_b64 = base64.b64encode(json.dumps(meta, ensure_ascii=False).encode("utf-8")).decode("ascii")

                header = "# ZBP-204 Delay Score v3 (Compact Hex-Slot + Adaptive Progressive + Huffman + CRC32)" if compact_v3 else "# ZBP-204 Delay Score v2 (Adaptive Progressive + Huffman + CRC32)"
                lines = [header, f"META:{meta_b64}", f"STEP:{STEP_MS}"]
                total_webp = 0
                for lname, lsize, lq in LAYER_SPECS:
                    eff_edge = args.max_dim if lname == "L4" else min(lsize, args.max_dim)
                    l_lines, l_len = encode_layer_to_zbp_lines(img_base, lname, eff_edge, lq, compact_v3=compact_v3)
                    lines.extend(l_lines)
                    total_webp += l_len

                fname = f"quiz_{success + 1:0{pad_width}d}_{post_id}.zbp"
                fpath = os.path.join(args.out, fname)
                fd, tmp_zbp = tempfile.mkstemp(prefix=".zbp_", suffix=".tmp", dir=args.out)
                try:
                    with os.fdopen(fd, "w", encoding="utf-8") as f:
                        f.write("\n".join(lines))
                    os.replace(tmp_zbp, fpath)
                except Exception:
                    if os.path.exists(tmp_zbp):
                        try:
                            os.remove(tmp_zbp)
                        except OSError:
                            pass
                    raise

                current_output_files.add(fname)
                manifest.append({
                    "file": fname,
                    "post_id": post_id,
                    "cp": ch.get("cp", ""),
                    "series": ch.get("series", ""),
                    "score": score,
                    "dims": list(img_base.size),
                    "format": "v3" if compact_v3 else "v2",
                    "webp_bytes": total_webp,
                    "zbp_bytes": os.path.getsize(fpath),
                })
                success += 1
                write_manifest_atomic(manifest_path, manifest, compact_v3)
                print(
                    f"[{success:0{pad_width}d}/{target_count}] OK   {fname} | {ch['name']} ({img_base.size[0]}x{img_base.size[1]}, score={score}, ZBP={os.path.getsize(fpath)/1024:.1f}KB)",
                    flush=True,
                )
                if success < target_count and args.delay > 0:
                    time.sleep(args.delay)
            except Exception as e:
                print(f"[{idx:02d}/{len(pool)}] ERR  {ch['tag']}: {e}", flush=True)
                if args.delay > 0:
                    time.sleep(args.delay)
    except KeyboardInterrupt:
        print("\nInterrupted; flushing generated manifest...", flush=True)
    finally:
        if success >= 1:
            write_manifest_atomic(manifest_path, manifest, compact_v3)
            removed = cleanup_stale_files(args.out, prior_manifest_files, current_output_files)
            if removed:
                print(f"Cleaned {len(removed)} stale file(s) from {args.out}", flush=True)
        elif not os.path.exists(manifest_path):
            write_manifest_atomic(manifest_path, manifest, compact_v3)

    print(f"\nDONE! Generated {success} adaptive {'v3' if compact_v3 else 'v2'} .zbp files in {args.out}", flush=True)


if __name__ == "__main__":
    main()
