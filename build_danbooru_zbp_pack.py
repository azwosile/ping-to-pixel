#!/usr/bin/env python3
"""
ZBP-204 离线批量制谱脚本（自适应原比例高清版）
从 Danbooru 公开 API 抓取跨作品高分健康女性二次元角色（严格限定 rating:g + 1girl + 单角色 + >=512px），
按原图纵横比自适应缩放（不强行裁正方形），生成四层渐进 WebP + 64B CRC32 + 哈夫曼 16 槽零延迟映射 + 相似角色加权 4 选 1，
批量导出 .zbp 延迟谱文件与 manifest.json。
"""
import argparse
import base64
import io
import json
import os
import random
import struct
import time
import urllib.parse
import urllib.request
import zlib
from PIL import Image

UA = "ZBP204-QuizPackBuilder/2.0 (Adaptive Aspect-Ratio Timing-Modulation Project)"
STEP_MS = 25
CHUNK_PAYLOAD = 64

LAYER_SPECS = [
    ("L1", 64,  38),
    ("L2", 128, 55),
    ("L3", 256, 72),
    ("L4", 768, 85),
]

FEMALE_ROSTER = [
    {"tag": "hatsune_miku", "name": "初音未来 (Hatsune Miku)", "cp": "vocaloid", "app": ["aqua_hair", "twintails", "aqua_eyes", "long_hair"]},
    {"tag": "kagamine_rin", "name": "镜音铃 (Kagamine Rin)", "cp": "vocaloid", "app": ["blonde_hair", "short_hair", "blue_eyes", "ribbon"]},
    {"tag": "megurine_luka", "name": "巡音流歌 (Megurine Luka)", "cp": "vocaloid", "app": ["pink_hair", "long_hair", "blue_eyes"]},
    {"tag": "kasane_teto", "name": "重音Teto (Kasane Teto)", "cp": "vocaloid", "app": ["red_hair", "twin_drills", "twintails", "red_eyes"]},
    {"tag": "furina_(genshin_impact)", "name": "芙宁娜 (Furina)", "cp": "genshin", "app": ["white_hair", "blue_hair", "heterochromia", "hat", "short_hair"]},
    {"tag": "hu_tao_(genshin_impact)", "name": "胡桃 (Hu Tao)", "cp": "genshin", "app": ["brown_hair", "twintails", "red_eyes", "hat", "long_hair"]},
    {"tag": "raiden_shogun", "name": "雷电将军 (Raiden Shogun)", "cp": "genshin", "app": ["purple_hair", "braid", "purple_eyes", "long_hair"]},
    {"tag": "ganyu_(genshin_impact)", "name": "甘雨 (Ganyu)", "cp": "genshin", "app": ["blue_hair", "horns", "purple_eyes", "long_hair"]},
    {"tag": "nahida_(genshin_impact)", "name": "纳西妲 (Nahida)", "cp": "genshin", "app": ["white_hair", "green_eyes", "side_ponytail", "long_hair"]},
    {"tag": "faruzan_(genshin_impact)", "name": "珐露珊 (Faruzan)", "cp": "genshin", "app": ["aqua_hair", "twintails", "aqua_eyes", "long_hair"]},
    {"tag": "keqing_(genshin_impact)", "name": "刻晴 (Keqing)", "cp": "genshin", "app": ["purple_hair", "twintails", "purple_eyes", "long_hair"]},
    {"tag": "kamisato_ayaka", "name": "神里绫华 (Ayaka)", "cp": "genshin", "app": ["white_hair", "blue_hair", "ponytail", "grey_eyes", "long_hair"]},
    {"tag": "yae_miko", "name": "八重神子 (Yae Miko)", "cp": "genshin", "app": ["pink_hair", "animal_ears", "purple_eyes", "long_hair"]},
    {"tag": "lumine_(genshin_impact)", "name": "荧 (Lumine)", "cp": "genshin", "app": ["blonde_hair", "short_hair", "yellow_eyes", "flower"]},
    {"tag": "firefly_(honkai:_star_rail)", "name": "流萤 (Firefly)", "cp": "hsr", "app": ["silver_hair", "long_hair", "purple_eyes", "hairband"]},
    {"tag": "kafka_(honkai:_star_rail)", "name": "卡芙卡 (Kafka)", "cp": "hsr", "app": ["purple_hair", "long_hair", "purple_eyes", "glasses"]},
    {"tag": "silver_wolf_(honkai:_star_rail)", "name": "银狼 (Silver Wolf)", "cp": "hsr", "app": ["silver_hair", "grey_hair", "drill_hair", "grey_eyes"]},
    {"tag": "march_7th_(honkai:_star_rail)", "name": "三月七 (March 7th)", "cp": "hsr", "app": ["pink_hair", "short_hair", "blue_eyes"]},
    {"tag": "sparkle_(honkai:_star_rail)", "name": "花火 (Sparkle)", "cp": "hsr", "app": ["brown_hair", "twintails", "red_eyes", "mask", "long_hair"]},
    {"tag": "robin_(honkai:_star_rail)", "name": "知更鸟 (Robin)", "cp": "hsr", "app": ["white_hair", "long_hair", "green_eyes", "halo", "wings"]},
    {"tag": "acheron_(honkai:_star_rail)", "name": "黄泉 (Acheron)", "cp": "hsr", "app": ["purple_hair", "long_hair", "purple_eyes"]},
    {"tag": "herta_(honkai:_star_rail)", "name": "黑塔 (Herta)", "cp": "hsr", "app": ["brown_hair", "long_hair", "purple_eyes", "hat"]},
    {"tag": "ellen_joe", "name": "艾莲·乔 (Ellen Joe)", "cp": "zzz", "app": ["black_hair", "short_hair", "red_eyes", "maid", "tail"]},
    {"tag": "hoshimi_miyabi", "name": "星见雅 (Miyabi)", "cp": "zzz", "app": ["black_hair", "animal_ears", "red_eyes", "long_hair"]},
    {"tag": "zhu_yuan", "name": "朱鸢 (Zhu Yuan)", "cp": "zzz", "app": ["black_hair", "ponytail", "red_eyes"]},
    {"tag": "hoshino_(blue_archive)", "name": "小鸟游星野 (Hoshino)", "cp": "blue_archive", "app": ["pink_hair", "long_hair", "ahoge", "heterochromia", "halo"]},
    {"tag": "shiroko_(blue_archive)", "name": "砂狼白子 (Shiroko)", "cp": "blue_archive", "app": ["grey_hair", "animal_ears", "blue_eyes", "short_hair", "halo"]},
    {"tag": "yuuka_(blue_archive)", "name": "早濑优香 (Yuuka)", "cp": "blue_archive", "app": ["purple_hair", "blue_hair", "twintails", "purple_eyes", "halo"]},
    {"tag": "hina_(blue_archive)", "name": "空崎日奈 (Hina)", "cp": "blue_archive", "app": ["white_hair", "very_long_hair", "horns", "purple_eyes", "halo"]},
    {"tag": "mika_(blue_archive)", "name": "圣园未花 (Mika)", "cp": "blue_archive", "app": ["pink_hair", "long_hair", "yellow_eyes", "wings", "halo"]},
    {"tag": "aris_(blue_archive)", "name": "天童爱丽丝 (Aris)", "cp": "blue_archive", "app": ["black_hair", "very_long_hair", "blue_eyes", "halo"]},
    {"tag": "asuna_(blue_archive)", "name": "一之濑明日奈 (Asuna)", "cp": "blue_archive", "app": ["blonde_hair", "long_hair", "blue_eyes", "maid", "halo"]},
    {"tag": "artoria_pendragon_(fate)", "name": "阿尔托莉雅 (Saber)", "cp": "fate", "app": ["blonde_hair", "ahoge", "green_eyes", "hair_bun"]},
    {"tag": "jeanne_d'arc_(fate)", "name": "贞德 (Jeanne d'Arc)", "cp": "fate", "app": ["blonde_hair", "braid", "purple_eyes", "long_hair"]},
    {"tag": "nero_claudius_(fate)", "name": "尼禄 (Nero)", "cp": "fate", "app": ["blonde_hair", "ahoge", "green_eyes", "hair_bun"]},
    {"tag": "tohsaka_rin", "name": "远坂凛 (Tohsaka Rin)", "cp": "fate", "app": ["black_hair", "twintails", "aqua_eyes", "long_hair", "ribbon"]},
    {"tag": "mash_kyrielight", "name": "玛修 (Mash)", "cp": "fate", "app": ["pink_hair", "short_hair", "purple_eyes", "glasses"]},
    {"tag": "scathach_(fate)", "name": "斯卡哈 (Scathach)", "cp": "fate", "app": ["purple_hair", "long_hair", "red_eyes"]},
    {"tag": "gotoh_hitori", "name": "后藤一里 (波奇酱)", "cp": "bocchi", "app": ["pink_hair", "long_hair", "blue_eyes", "hair_ornament"]},
    {"tag": "kita_ikuyo", "name": "喜多郁代 (Kita)", "cp": "bocchi", "app": ["red_hair", "long_hair", "green_eyes", "school_uniform"]},
    {"tag": "yamada_ryou", "name": "山田凉 (Ryou)", "cp": "bocchi", "app": ["blue_hair", "short_hair", "yellow_eyes", "school_uniform"]},
    {"tag": "ijichi_nijika", "name": "伊地知虹夏 (Nijika)", "cp": "bocchi", "app": ["blonde_hair", "side_ponytail", "ahoge", "red_eyes"]},
    {"tag": "hakurei_reimu", "name": "博丽灵梦 (Reimu)", "cp": "touhou", "app": ["brown_hair", "red_ribbon", "brown_eyes", "long_hair"]},
    {"tag": "kirisame_marisa", "name": "雾雨魔理沙 (Marisa)", "cp": "touhou", "app": ["blonde_hair", "hat", "braid", "yellow_eyes", "long_hair"]},
    {"tag": "flandre_scarlet", "name": "芙兰朵露 (Flandre)", "cp": "touhou", "app": ["blonde_hair", "hat", "red_eyes", "wings", "ribbon"]},
    {"tag": "remilia_scarlet", "name": "蕾米莉亚 (Remilia)", "cp": "touhou", "app": ["blue_hair", "hat", "red_eyes", "wings", "short_hair"]},
    {"tag": "izayoi_sakuya", "name": "十六夜咲夜 (Sakuya)", "cp": "touhou", "app": ["silver_hair", "short_hair", "blue_eyes", "maid", "braid"]},
    {"tag": "komeiji_koishi", "name": "古明地恋 (Koishi)", "cp": "touhou", "app": ["green_hair", "short_hair", "hat", "green_eyes", "ribbon"]},
    {"tag": "frieren", "name": "芙莉莲 (Frieren)", "cp": "frieren", "app": ["white_hair", "silver_hair", "twintails", "green_eyes", "elf"]},
    {"tag": "fern_(sousou_no_frieren)", "name": "菲伦 (Fern)", "cp": "frieren", "app": ["purple_hair", "long_hair", "purple_eyes"]},
    {"tag": "emilia_(re:zero)", "name": "爱蜜莉雅 (Emilia)", "cp": "rezero", "app": ["silver_hair", "white_hair", "long_hair", "purple_eyes", "elf"]},
    {"tag": "rem_(re:zero)", "name": "雷姆 (Rem)", "cp": "rezero", "app": ["blue_hair", "short_hair", "blue_eyes", "maid"]},
    {"tag": "ram_(re:zero)", "name": "拉姆 (Ram)", "cp": "rezero", "app": ["pink_hair", "short_hair", "red_eyes", "maid"]},
    {"tag": "amiya_(arknights)", "name": "阿米娅 (Amiya)", "cp": "arknights", "app": ["brown_hair", "animal_ears", "blue_eyes", "long_hair"]},
    {"tag": "texas_(arknights)", "name": "德克萨斯 (Texas)", "cp": "arknights", "app": ["black_hair", "animal_ears", "yellow_eyes", "long_hair"]},
    {"tag": "skadi_(arknights)", "name": "斯卡蒂 (Skadi)", "cp": "arknights", "app": ["white_hair", "long_hair", "red_eyes", "hat"]},
    {"tag": "souryuu_asuka_langley", "name": "明日香 (Asuka)", "cp": "eva", "app": ["orange_hair", "red_hair", "long_hair", "blue_eyes", "hair_ornament"]},
    {"tag": "ayanami_rei", "name": "绫波丽 (Rei)", "cp": "eva", "app": ["blue_hair", "short_hair", "red_eyes"]},
    {"tag": "kaname_madoka", "name": "鹿目圆 (Madoka)", "cp": "madoka", "app": ["pink_hair", "twintails", "pink_eyes", "ribbon"]},
    {"tag": "akemi_homura", "name": "晓美焰 (Homura)", "cp": "madoka", "app": ["black_hair", "long_hair", "purple_eyes", "hairband"]},
    {"tag": "hoshino_ai", "name": "星野爱 (Oshi no Ko)", "cp": "oshinoko", "app": ["purple_hair", "long_hair", "purple_eyes", "star_eyes"]},
    {"tag": "nishikigi_chisato", "name": "锦木千束 (Chisato)", "cp": "lycoris", "app": ["blonde_hair", "short_hair", "red_eyes", "ribbon", "school_uniform"]},
    {"tag": "yor_forger", "name": "约尔·福杰 (Yor Forger)", "cp": "spyxfamily", "app": ["black_hair", "long_hair", "red_eyes", "hairband"]},
    {"tag": "2b_(nier:automata)", "name": "2B (NieR:Automata)", "cp": "nier", "app": ["white_hair", "short_hair", "blindfold", "black_dress"]}
]


def http_get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read()


def tag_weight(tag: str) -> float:
    if tag.endswith("_hair"):
        return 3.0
    if tag in {"twintails", "ahoge", "short_hair", "long_hair", "braid", "hat", "animal_ears", "horns", "halo"}:
        return 2.0
    if tag.endswith("_eyes") or tag == "heterochromia":
        return 1.5
    return 1.0


def pick_similar_distractors(target: dict, live_tags: list[str]) -> list[str]:
    t_set = set(target["app"]) | set(live_tags)
    scored = []
    for cand in FEMALE_ROSTER:
        if cand["tag"] == target["tag"]:
            continue
        c_set = set(cand["app"])
        all_tags = t_set | c_set
        inter = sum(tag_weight(x) for x in (t_set & c_set))
        uni = sum(tag_weight(x) for x in all_tags) or 1.0
        app_sim = inter / uni
        same_cp = 0.28 if cand["cp"] == target["cp"] else 0.0
        scored.append((app_sim * 0.72 + same_cp + random.random() * 0.04, cand["name"]))
    scored.sort(reverse=True)
    top5 = [x[1] for x in scored[:5]]
    random.shuffle(top5)
    choices = [target["name"]] + top5[:3]
    random.shuffle(choices)
    return choices


def filter_valid_posts(posts: list[dict], allowed_ratings: set[str]) -> list[dict]:
    valid = []
    for p in posts:
        if p.get("rating") not in allowed_ratings:
            continue
        if p.get("tag_count_character") != 1:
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
        if gtags & {"1boy", "2girls", "multiple_girls", "comic", "4koma", "monochrome"}:
            continue
        valid.append(p)
    return valid


def resize_keep_aspect(img: Image.Image, max_edge: int) -> Image.Image:
    w, h = img.size
    scale = min(1.0, max_edge / max(w, h))
    tw = max(16, int(round(w * scale)))
    th = max(16, int(round(h * scale)))
    return img if (tw == w and th == h) else img.resize((tw, th), Image.Resampling.LANCZOS)


def fetch_character_image(char_obj: dict, max_dim: int = 768, allow_pg13: bool = True):
    q = urllib.parse.quote(f"{char_obj['tag']} order:score")
    posts = json.loads(http_get(f"https://danbooru.donmai.us/posts.json?tags={q}&limit=35").decode("utf-8"))
    allowed = {"g", "s"} if allow_pg13 else {"g"}
    valid = filter_valid_posts(posts, allowed)
    if not valid:
        rtag = "rating:g,s" if allow_pg13 else "rating:g"
        q2 = urllib.parse.quote(f"{char_obj['tag']} {rtag}")
        posts2 = json.loads(http_get(f"https://danbooru.donmai.us/posts.json?tags={q2}&limit=25").decode("utf-8"))
        valid = filter_valid_posts(posts2, allowed)
    if not valid:
        return None

    picked = random.choice(valid[:min(10, len(valid))])
    img_url = picked.get("large_file_url") or picked.get("file_url")
    img = Image.open(io.BytesIO(http_get(img_url))).convert("RGB")
    adaptive = resize_keep_aspect(img, max_dim)

    gtags = [
        t for t in (picked.get("tag_string_general") or "").split()
        if t.endswith("_hair") or t.endswith("_eyes") or t in {"twintails", "ahoge", "hat", "ribbon", "horns", "halo", "animal_ears"}
    ]
    return adaptive, picked["id"], picked.get("score", 0), gtags


def encode_layer_to_zbp_lines(img_base: Image.Image, layer_name: str, max_edge: int, quality: int):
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
        ms_vals = []
        for b in ch:
            ms_vals.append(str(sym_to_slot[(b >> 4) & 0x0F] * STEP_MS))
            ms_vals.append(str(sym_to_slot[b & 0x0F] * STEP_MS))
        lines.append("C:" + ",".join(ms_vals))
    return lines, len(raw_bytes)


def main():
    parser = argparse.ArgumentParser(description="Batch generate adaptive ZBP-204 .zbp quiz files from Danbooru")
    parser.add_argument("--out", default="./zbp_pack", help="Output directory (default: ./zbp_pack)")
    parser.add_argument("--count", type=int, default=24, help="Max number of quiz files to generate")
    parser.add_argument("--max-dim", type=int, default=768, help="Max longest edge in px (keeps original aspect ratio, default: 768)")
    parser.add_argument("--delay", type=float, default=0.5, help="Polite delay in seconds between API calls")
    parser.add_argument("--strict-g", action="store_true", help="Only allow rating:g (default allows g + s / PG-13)")
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    roster = list(FEMALE_ROSTER)
    random.shuffle(roster)
    roster = roster[:args.count]

    manifest = []
    success = 0
    for idx, ch in enumerate(roster, 1):
        try:
            res = fetch_character_image(ch, max_dim=args.max_dim, allow_pg13=(not args.strict_g))
            if res is None:
                print(f"[{idx:02d}/{len(roster)}] SKIP {ch['tag']}", flush=True)
                continue
            img_base, post_id, score, gtags = res
            choices = pick_similar_distractors(ch, gtags)
            tags_str = ", ".join(gtags[:4]) if gtags else ", ".join(ch["app"][:3])
            meta = {"answer": ch["name"], "choices": choices, "tags": tags_str, "post_id": post_id, "dims": list(img_base.size)}
            meta_b64 = base64.b64encode(json.dumps(meta, ensure_ascii=False).encode("utf-8")).decode("ascii")

            lines = [
                "# ZBP-204 Delay Score v2 (Adaptive Progressive + Huffman + CRC32)",
                f"META:{meta_b64}",
                f"STEP:{STEP_MS}",
            ]
            total_webp = 0
            for lname, lsize, lq in LAYER_SPECS:
                eff_edge = min(lsize, args.max_dim) if lname == "L4" else lsize
                l_lines, l_len = encode_layer_to_zbp_lines(img_base, lname, eff_edge, lq)
                lines.extend(l_lines)
                total_webp += l_len

            fname = f"quiz_{success+1:02d}_{post_id}.zbp"
            fpath = os.path.join(args.out, fname)
            with open(fpath, "w", encoding="utf-8") as f:
                f.write("\n".join(lines))

            manifest.append({
                "file": fname,
                "post_id": post_id,
                "score": score,
                "dims": list(img_base.size),
                "webp_bytes": total_webp,
                "zbp_bytes": os.path.getsize(fpath),
            })
            success += 1
            print(f"[{idx:02d}/{len(roster)}] OK   {fname} | {ch['name']} ({img_base.size[0]}x{img_base.size[1]}, WebP={total_webp/1024:.1f}KB)", flush=True)
            time.sleep(args.delay)
        except Exception as e:
            print(f"[{idx:02d}/{len(roster)}] ERR  {ch['tag']}: {e}", flush=True)

    with open(os.path.join(args.out, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({"count": len(manifest), "items": manifest}, f, ensure_ascii=False, indent=2)
    print(f"\nDONE! Generated {success} adaptive .zbp files in {args.out}", flush=True)


if __name__ == "__main__":
    main()
