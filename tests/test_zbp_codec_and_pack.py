import base64
import functools
import http.server
import io
import json
import os
import re
import struct
import subprocess
import sys
import threading
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

import pytest
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

import build_danbooru_zbp_pack as packer


def parse_zbp_file(text: str) -> dict:
    """Independent black-box parser/verifier for ZBP-204 v2 and v3 files."""
    assert isinstance(text, str) and text.strip(), "Empty ZBP content"
    lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]

    meta = None
    step_ms = 25
    layers = []
    cur_layer = None
    seen_data = False

    for ln in lines:
        if ln.startswith("META:"):
            assert meta is None, "Duplicate META line"
            raw_b64 = ln[5:].strip()
            meta = json.loads(base64.b64decode(raw_b64).decode("utf-8"))
        elif ln.startswith("STEP:"):
            assert not seen_data, "STEP must appear before data lines"
            step_ms = int(ln[5:].strip())
            assert step_ms > 0
        elif ln.startswith("LAYER:"):
            seen_data = True
            parts = ln.split(":")
            assert len(parts) == 5, f"Invalid LAYER line: {ln}"
            _, name, mime, raw_len_s, map_hex = parts
            raw_len = int(raw_len_s)
            assert raw_len > 0
            assert re.fullmatch(r"[0-9a-fA-F]{16}", map_hex), f"Bad mapHex: {map_hex}"
            slot_to_sym = [int(ch, 16) for ch in map_hex]
            assert len(set(slot_to_sym)) == 16, "Duplicate symbols in mapHex"
            cur_layer = {
                "name": name,
                "mime": mime,
                "raw_length": raw_len,
                "slot_to_sym": slot_to_sym,
                "chunks": [],
                "format": None,
            }
            layers.append(cur_layer)
        elif ln.startswith("S:"):
            seen_data = True
            assert cur_layer is not None
            hex_str = ln[2:].strip()
            assert re.fullmatch(r"[0-9a-fA-F]{10,}", hex_str) and len(hex_str) % 2 == 0
            cur_layer["format"] = "v3"
            cur_layer["chunks"].append([int(ch, 16) for ch in hex_str])
        elif ln.startswith("C:"):
            seen_data = True
            assert cur_layer is not None
            parts = [p.strip() for p in ln[2:].strip().split(",") if p.strip()]
            assert len(parts) >= 10 and len(parts) % 2 == 0
            cur_layer["format"] = "v2"
            slots = [max(0, min(15, round(int(v) / step_ms))) for v in parts]
            cur_layer["chunks"].append(slots)
        else:
            raise AssertionError(f"Unknown ZBP line: {ln[:40]}")

    assert meta is not None, "Missing META"
    assert len(layers) > 0, "No LAYER found"

    decoded_layers = {}
    for layer in layers:
        assert len(layer["chunks"]) > 0, f"Layer {layer['name']} has no chunks"
        out = bytearray()
        slot_to_sym = layer["slot_to_sym"]
        for ci, slots in enumerate(layer["chunks"]):
            byte_len = len(slots) // 2
            data_len = byte_len - 4
            assert data_len > 0
            chunk_bytes = bytes(
                (slot_to_sym[slots[i * 2]] << 4) | slot_to_sym[slots[i * 2 + 1]]
                for i in range(byte_len)
            )
            payload = chunk_bytes[:data_len]
            expected_crc = struct.unpack(">I", chunk_bytes[data_len:])[0]
            actual_crc = zlib.crc32(payload) & 0xFFFFFFFF
            assert actual_crc == expected_crc, f"{layer['name']} chunk {ci} CRC32 mismatch"
            out.extend(payload)
        assert len(out) == layer["raw_length"], (
            f"{layer['name']} payload length {len(out)} != declared {layer['raw_length']}"
        )
        decoded_layers[layer["name"]] = {
            "mime": layer["mime"],
            "raw_length": layer["raw_length"],
            "format": layer["format"],
            "bytes": bytes(out),
        }

    return {"meta": meta, "step_ms": step_ms, "layers": decoded_layers}


def make_png_bytes(width: int, height: int, mode: str = "RGB", color=(120, 180, 220)) -> bytes:
    img = Image.new(mode, (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class MockDanbooruServer:
    """Thread-safe local HTTP server mocking Danbooru posts JSON + image CDN."""

    def __init__(self, handler_fn):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self_req):
                status, headers, body = handler_fn(self_req.path, self_req.headers)
                self_req.send_response(status)
                for k, v in headers.items():
                    self_req.send_header(k, v)
                self_req.end_headers()
                self_req.wfile.write(body)

            def log_message(self_req, format, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.server.shutdown()
        self.server.server_close()


def route_danbooru_to_local(monkeypatch, port: int):
    real_urlopen = urllib.request.urlopen

    def fake_urlopen(req, *args, **kwargs):
        url = req.full_url if isinstance(req, urllib.request.Request) else str(req)
        parsed = urllib.parse.urlparse(url)
        if parsed.hostname in ("danbooru.donmai.us", "cdn.donmai.us"):
            local_url = f"http://127.0.0.1:{port}{parsed.path}"
            if parsed.query:
                local_url += f"?{parsed.query}"
            if isinstance(req, urllib.request.Request):
                req = urllib.request.Request(local_url, headers=dict(req.header_items()))
            else:
                req = local_url
        return real_urlopen(req, *args, **kwargs)

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)


# ==================== 1. Existing zbp_pack/ Compatibility & Integrity ====================

def test_existing_zbp_pack_manifest_and_all_24_files():
    manifest_path = REPO_ROOT / "zbp_pack" / "manifest.json"
    roster_path = REPO_ROOT / "roster.json"

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    roster = json.loads(roster_path.read_text(encoding="utf-8"))
    by_name = {c["name"]: c for c in roster}

    assert manifest["version"] == 2
    assert manifest["format"] == "v2"
    assert manifest["count"] == 24
    assert len(manifest["items"]) == 24

    for item in manifest["items"]:
        zbp_path = REPO_ROOT / "zbp_pack" / item["file"]
        assert zbp_path.is_file(), f"Missing .zbp file: {zbp_path}"
        assert item["format"] == "v2"
        assert item["dims"] == [512, 512]
        assert item["zbp_bytes"] == zbp_path.stat().st_size

        parsed = parse_zbp_file(zbp_path.read_text(encoding="utf-8"))
        meta = parsed["meta"]

        assert isinstance(meta["answer"], str) and meta["answer"] in by_name
        assert isinstance(meta["choices"], list) and len(meta["choices"]) == 4
        assert meta["answer"] in meta["choices"]
        for ch in meta["choices"]:
            assert ch in by_name, f"Choice {ch!r} in {item['file']} missing from roster.json"

        expected_char = by_name[meta["answer"]]
        assert item["cp"] == expected_char["cp"]
        assert item["series"] == expected_char["series"]
        assert meta.get("post_id") == item["post_id"]

        layers = parsed["layers"]
        assert set(layers.keys()) == {"L1", "L2", "L3", "L4"}
        total_webp = sum(l["raw_length"] for l in layers.values())
        assert total_webp == item["webp_bytes"]

        for lname, linfo in layers.items():
            assert linfo["mime"] == "image/webp"
            assert linfo["format"] == "v2"
            with Image.open(io.BytesIO(linfo["bytes"])) as img:
                img.load()
                if lname == "L4":
                    expected_dims = meta.get("dims", [512, 512])
                    assert list(img.size) == expected_dims
                    assert list(img.size) == item["dims"]


# ==================== 2. roster.json Validation ====================

def test_roster_json_integrity_and_fixes():
    roster = json.loads((REPO_ROOT / "roster.json").read_text(encoding="utf-8"))
    assert len(roster) == 204

    tags = [c["tag"] for c in roster]
    names = [c["name"] for c in roster]
    assert len(set(tags)) == 204, "Duplicate tags in roster.json"
    assert len(set(names)) == 204, "Duplicate names in roster.json"

    for ch in roster:
        for key in ("tag", "name", "cp", "series", "app"):
            assert key in ch and ch[key], f"Missing/empty {key} in {ch}"
        assert isinstance(ch["app"], list) and all(isinstance(t, str) and t for t in ch["app"])

    by_tag = {c["tag"]: c for c in roster}
    assert "bronya_zaychik" not in by_tag
    assert "bronya_rand" in by_tag
    assert by_tag["bronya_rand"]["cp"] == "hsr"

    assert "drill_hair" in by_tag["kasane_teto"]["app"]
    assert "ribbon" in by_tag["hakurei_reimu"]["app"]


# ==================== 3. build_danbooru_zbp_pack.py Offline Integration Tests ====================

def test_packer_v3_and_v2_roundtrip_and_rgba_composite(tmp_path, monkeypatch):
    # Create an 800x600 RGBA PNG with transparent border and opaque cyan center
    img = Image.new("RGBA", (800, 600), (0, 0, 0, 0))
    for y in range(200, 400):
        for x in range(250, 550):
            img.putpixel((x, y), (40, 200, 240, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    def handler(path, headers):
        if path.startswith("/posts.json"):
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(path).query)
            tags = qs.get("tags", [""])[0]
            assert "limit=100" in path
            if "rating:g" in tags:
                return 200, {"Content-Type": "application/json"}, b"[]"
            posts = [{
                "id": 9001,
                "rating": "g",
                "tag_count_character": 1,
                "score": 42,
                "image_width": 800,
                "image_height": 600,
                "file_ext": "png",
                "large_file_url": "https://cdn.donmai.us/data/sample_rgba.png",
                "tag_string_general": "1girl blue_hair",
            }]
            return 200, {"Content-Type": "application/json"}, json.dumps(posts).encode("utf-8")
        if path.startswith("/data/sample_rgba.png"):
            return 200, {"Content-Type": "image/png"}, png_bytes
        return 404, {}, b"not found"

    with MockDanbooruServer(handler) as srv:
        route_danbooru_to_local(monkeypatch, srv.port)

        # v3 default build
        out_v3 = tmp_path / "pack_v3"
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "build_danbooru_zbp_pack.py",
                "--roster", str(REPO_ROOT / "roster.json"),
                "--out", str(out_v3),
                "--count", "2",
                "--delay", "0",
            ],
        )
        packer.main()

        mf_v3 = json.loads((out_v3 / "manifest.json").read_text(encoding="utf-8"))
        assert mf_v3["version"] == 3
        assert mf_v3["format"] == "v3"
        assert mf_v3["count"] == 2
        for item in mf_v3["items"]:
            assert item["format"] == "v3"
            assert item["dims"] == [768, 576]
            parsed = parse_zbp_file((out_v3 / item["file"]).read_text(encoding="utf-8"))
            assert parsed["meta"]["dims"] == [768, 576]
            assert parsed["layers"]["L4"]["format"] == "v3"
            with Image.open(io.BytesIO(parsed["layers"]["L4"]["bytes"])) as dec:
                assert dec.size == (768, 576)
                # Transparent corner must be composited over #070b14 (7, 11, 20), not white/black
                r, g, b = dec.getpixel((5, 5))
                assert abs(r - 7) <= 6 and abs(g - 11) <= 6 and abs(b - 20) <= 6, (r, g, b)

        # v2 legacy build
        out_v2 = tmp_path / "pack_v2"
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "build_danbooru_zbp_pack.py",
                "--roster", str(REPO_ROOT / "roster.json"),
                "--out", str(out_v2),
                "--count", "2",
                "--delay", "0",
                "--v2",
            ],
        )
        packer.main()

        mf_v2 = json.loads((out_v2 / "manifest.json").read_text(encoding="utf-8"))
        assert mf_v2["version"] == 2
        assert mf_v2["format"] == "v2"
        assert mf_v2["count"] == 2
        for item in mf_v2["items"]:
            assert item["format"] == "v2"
            parsed = parse_zbp_file((out_v2 / item["file"]).read_text(encoding="utf-8"))
            assert parsed["layers"]["L4"]["format"] == "v2"


def test_packer_skip_err_replacement_429_retry_and_non_list_error(tmp_path, monkeypatch):
    mini_roster = [
        {"tag": "char_skip", "name": "Skip Char", "cp": "a", "series": "A", "app": ["blue_hair"]},
        {"tag": "char_err_json", "name": "ErrJson Char", "cp": "b", "series": "B", "app": ["red_hair"]},
        {"tag": "char_429_ok", "name": "Retry429 Char", "cp": "c", "series": "C", "app": ["pink_hair"]},
        {"tag": "char_ok_2", "name": "Ok2 Char", "cp": "d", "series": "D", "app": ["blonde_hair"]},
        {"tag": "char_ok_3", "name": "Ok3 Char", "cp": "e", "series": "E", "app": ["black_hair"]},
    ]
    roster_file = tmp_path / "mini_roster.json"
    roster_file.write_text(json.dumps(mini_roster), encoding="utf-8")

    png_bytes = make_png_bytes(600, 600)
    attempts_429 = {"count": 0}

    def handler(path, headers):
        if path.startswith("/posts.json"):
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(path).query)
            tags = qs.get("tags", [""])[0]
            if "char_skip" in tags:
                return 200, {"Content-Type": "application/json"}, b"[]"
            if "char_err_json" in tags:
                return 200, {"Content-Type": "application/json"}, json.dumps({"success": False, "message": "Rate limited"}).encode()
            if "char_429_ok" in tags:
                attempts_429["count"] += 1
                if attempts_429["count"] <= 2:
                    return 429, {"Retry-After": "0.01"}, b"Too Many Requests"
                posts = [{
                    "id": 101, "rating": "g", "tag_count_character": 1, "score": 25,
                    "image_width": 600, "image_height": 600, "file_ext": "png",
                    "large_file_url": "https://cdn.donmai.us/data/img.png",
                    "tag_string_general": "1girl pink_hair",
                }]
                return 200, {"Content-Type": "application/json"}, json.dumps(posts).encode()
            if "char_ok_2" in tags or "char_ok_3" in tags:
                pid = 102 if "char_ok_2" in tags else 103
                posts = [{
                    "id": pid, "rating": "g", "tag_count_character": 1, "score": 30,
                    "image_width": 600, "image_height": 600, "file_ext": "png",
                    "large_file_url": "https://cdn.donmai.us/data/img.png",
                    "tag_string_general": "1girl",
                }]
                return 200, {"Content-Type": "application/json"}, json.dumps(posts).encode()
        if path.startswith("/data/img.png"):
            return 200, {"Content-Type": "image/png"}, png_bytes
        return 404, {}, b"not found"

    with MockDanbooruServer(handler) as srv:
        route_danbooru_to_local(monkeypatch, srv.port)
        # Ensure parse_posts_json raises clearly on dict error payload
        with pytest.raises(ValueError, match="Rate limited"):
            packer.parse_posts_json(b'{"message": "Rate limited"}', "test")

        out_dir = tmp_path / "out_repl"
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "build_danbooru_zbp_pack.py",
                "--roster", str(roster_file),
                "--out", str(out_dir),
                "--count", "3",
                "--delay", "0",
            ],
        )
        packer.main()

        mf = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
        assert mf["count"] == 3
        assert len(mf["items"]) == 3
        assert attempts_429["count"] >= 3
        assert {it["post_id"] for it in mf["items"]} == {101, 102, 103}


def test_packer_strict_g_and_max_dim_bounds(tmp_path, monkeypatch):
    mini_roster = [
        {"tag": "char_a", "name": "Char A", "cp": "a", "series": "A", "app": ["blue_hair"]},
        {"tag": "char_b", "name": "Char B", "cp": "b", "series": "B", "app": ["red_hair"]},
        {"tag": "char_c", "name": "Char C", "cp": "c", "series": "C", "app": ["green_hair"]},
        {"tag": "char_d", "name": "Char D", "cp": "d", "series": "D", "app": ["white_hair"]},
    ]
    roster_file = tmp_path / "mini_roster.json"
    roster_file.write_text(json.dumps(mini_roster), encoding="utf-8")

    png_large = make_png_bytes(1600, 1200)

    def handler(path, headers):
        if path.startswith("/posts.json"):
            posts = [
                {
                    "id": 2001, "rating": "s", "tag_count_character": 1, "score": 999,
                    "image_width": 1600, "image_height": 1200, "file_ext": "png",
                    "large_file_url": "https://cdn.donmai.us/data/large.png",
                    "tag_string_general": "1girl",
                },
                {
                    "id": 2002, "rating": "g", "tag_count_character": 1, "score": 15,
                    "image_width": 1600, "image_height": 1200, "file_ext": "png",
                    "large_file_url": "https://cdn.donmai.us/data/large.png",
                    "tag_string_general": "1girl",
                },
            ]
            return 200, {"Content-Type": "application/json"}, json.dumps(posts).encode()
        if path.startswith("/data/large.png"):
            return 200, {"Content-Type": "image/png"}, png_large
        return 404, {}, b""

    with MockDanbooruServer(handler) as srv:
        route_danbooru_to_local(monkeypatch, srv.port)

        # --max-dim 1024 (>768) + --strict-g
        out_1024 = tmp_path / "out_1024"
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "build_danbooru_zbp_pack.py",
                "--roster", str(roster_file),
                "--out", str(out_1024),
                "--count", "1",
                "--max-dim", "1024",
                "--strict-g",
                "--delay", "0",
            ],
        )
        packer.main()
        mf_1024 = json.loads((out_1024 / "manifest.json").read_text(encoding="utf-8"))
        item_1024 = mf_1024["items"][0]
        assert item_1024["post_id"] == 2002, "strict-g must exclude rating:s post 2001"
        assert item_1024["dims"] == [1024, 768]
        parsed_1024 = parse_zbp_file((out_1024 / item_1024["file"]).read_text(encoding="utf-8"))
        assert parsed_1024["meta"]["dims"] == [1024, 768]
        with Image.open(io.BytesIO(parsed_1024["layers"]["L4"]["bytes"])) as dec:
            assert dec.size == (1024, 768)

        # --max-dim 192 (<256)
        out_192 = tmp_path / "out_192"
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "build_danbooru_zbp_pack.py",
                "--roster", str(roster_file),
                "--out", str(out_192),
                "--count", "1",
                "--max-dim", "192",
                "--delay", "0",
            ],
        )
        packer.main()
        mf_192 = json.loads((out_192 / "manifest.json").read_text(encoding="utf-8"))
        item_192 = mf_192["items"][0]
        assert item_192["dims"] == [192, 144]
        parsed_192 = parse_zbp_file((out_192 / item_192["file"]).read_text(encoding="utf-8"))
        assert parsed_192["meta"]["dims"] == [192, 144]
        for lname, linfo in parsed_192["layers"].items():
            with Image.open(io.BytesIO(linfo["bytes"])) as dec:
                assert max(dec.size) <= 192
                if lname == "L4":
                    assert dec.size == (192, 144)


def test_packer_safe_orphan_cleanup_and_keyboard_interrupt_incremental_manifest(tmp_path, monkeypatch):
    mini_roster = [
        {"tag": "char_1", "name": "Char 1", "cp": "a", "series": "A", "app": ["blue_hair"]},
        {"tag": "char_2", "name": "Char 2", "cp": "b", "series": "B", "app": ["red_hair"]},
        {"tag": "char_3", "name": "Char 3", "cp": "c", "series": "C", "app": ["green_hair"]},
        {"tag": "char_4", "name": "Char 4", "cp": "d", "series": "D", "app": ["white_hair"]},
    ]
    roster_file = tmp_path / "mini_roster.json"
    roster_file.write_text(json.dumps(mini_roster), encoding="utf-8")

    # Test 1: Safe orphan cleanup
    out_clean = tmp_path / "out_clean"
    out_clean.mkdir()
    (out_clean / "old_custom_name.zbp").write_text("stale", encoding="utf-8")
    (out_clean / "quiz_99_999999.zbp").write_text("stale_regex", encoding="utf-8")
    (out_clean / "keep_me.txt").write_text("important", encoding="utf-8")
    (out_clean / "notes.zbp").write_text("user_file", encoding="utf-8")
    (out_clean / "manifest.json").write_text(
        json.dumps({"version": 2, "count": 1, "items": [{"file": "old_custom_name.zbp"}]}),
        encoding="utf-8",
    )

    png_bytes = make_png_bytes(512, 512)

    def handler(path, headers):
        if path.startswith("/posts.json"):
            posts = [{
                "id": 555, "rating": "g", "tag_count_character": 1, "score": 20,
                "image_width": 512, "image_height": 512, "file_ext": "png",
                "large_file_url": "https://cdn.donmai.us/data/sq.png",
                "tag_string_general": "1girl",
            }]
            return 200, {"Content-Type": "application/json"}, json.dumps(posts).encode()
        if path.startswith("/data/sq.png"):
            return 200, {"Content-Type": "image/png"}, png_bytes
        return 404, {}, b""

    with MockDanbooruServer(handler) as srv:
        route_danbooru_to_local(monkeypatch, srv.port)
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "build_danbooru_zbp_pack.py",
                "--roster", str(roster_file),
                "--out", str(out_clean),
                "--count", "2",
                "--delay", "0",
            ],
        )
        packer.main()

    assert not (out_clean / "old_custom_name.zbp").exists()
    assert not (out_clean / "quiz_99_999999.zbp").exists()
    assert (out_clean / "keep_me.txt").read_text(encoding="utf-8") == "important"
    assert (out_clean / "notes.zbp").read_text(encoding="utf-8") == "user_file"
    assert (out_clean / "quiz_01_555.zbp").is_file()
    assert (out_clean / "quiz_02_555.zbp").is_file()

    # Test 2: Incremental manifest flush on KeyboardInterrupt
    out_ki = tmp_path / "out_ki"
    call_num = {"n": 0}
    sample_img = Image.new("RGB", (512, 512), (30, 40, 50))

    def fake_fetch(ch, max_dim=768, allow_pg13=True, min_score=10, delay=0.0):
        call_num["n"] += 1
        if call_num["n"] == 2:
            raise KeyboardInterrupt()
        return sample_img.copy(), 777, 15, ["1girl"]

    monkeypatch.setattr(packer, "fetch_character_image", fake_fetch)
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "build_danbooru_zbp_pack.py",
            "--roster", str(roster_file),
            "--out", str(out_ki),
            "--count", "4",
            "--delay", "0",
        ],
    )
    packer.main()
    mf_ki = json.loads((out_ki / "manifest.json").read_text(encoding="utf-8"))
    assert mf_ki["count"] == 1
    assert len(mf_ki["items"]) == 1
    assert (out_ki / mf_ki["items"][0]["file"]).is_file()


@pytest.mark.parametrize(
    "bad_args",
    [
        ["--count", "0"],
        ["--max-dim", "32"],
        ["--min-score", "-1"],
        ["--delay", "-1"],
    ],
)
def test_packer_cli_rejects_invalid_bounds(bad_args):
    res = subprocess.run(
        [sys.executable, str(REPO_ROOT / "build_danbooru_zbp_pack.py"), *bad_args],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert res.returncode != 0
    assert "error:" in res.stderr.lower()
