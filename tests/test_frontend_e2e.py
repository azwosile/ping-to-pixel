import base64
import functools
import http.server
import io
import json
import re
import threading
from pathlib import Path

import pytest
from PIL import Image
from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture(scope="module")
def http_base_url():
    handler = functools.partial(
        http.server.SimpleHTTPRequestHandler,
        directory=str(REPO_ROOT),
    )

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(REPO_ROOT), **kwargs)

        def log_message(self, format, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()
    server.server_close()


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        yield b
        b.close()


def new_page_with_error_tracking(browser, block_external_cdn=False):
    context = browser.new_context(accept_downloads=True)
    page = context.new_page()
    console_errors = []
    page_errors = []
    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: page_errors.append(str(e)))
    if block_external_cdn:
        page.route("https://cdn.tailwindcss.com/**", lambda route: route.fulfill(status=200, content_type="application/javascript", body=""))
    return context, page, console_errors, page_errors


def make_png_bytes(width=128, height=128, color=(60, 180, 220)) -> bytes:
    img = Image.new("RGB", (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def wait_for_boot(page):
    page.wait_for_function(
        """() => {
            const st = document.getElementById('headerPoolStatus')?.textContent || '';
            return !st.includes('正在初始化');
        }""",
        timeout=15000,
    )


# ==================== 1. HTTP Boot & file:// Boot ====================

def test_http_boot_loads_roster_manifest_and_cp_balancing(browser, http_base_url):
    context, page, console_errors, page_errors = new_page_with_error_tracking(browser, block_external_cdn=False)
    try:
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)
        page.wait_for_timeout(500)

        assert console_errors == [], f"Unexpected console errors: {console_errors}"
        assert page_errors == [], f"Unexpected page errors: {page_errors}"

        state = page.evaluate(
            """() => ({
                rosterLen: ROSTER.length,
                deckLen: game.zbpDeck.length,
                poolMode: game.poolMode,
                zbpChecked: document.querySelector('input[name="poolMode"][value="zbp"]').checked,
                seriesDisabled: document.getElementById('selSeriesFilter').disabled,
                danbooruLabel: document.getElementById('danbooruPoolLabel').textContent,
                zbpLabel: document.getElementById('zbpPoolLabel').textContent,
                cps: game.zbpDeck.map(x => x.cp),
                emiliaFallback: resolveRosterCp('爱蜜莉雅 (Emilia)', 'pack'),
                btnStopText: document.getElementById('btnPlayStop').textContent.trim(),
            })"""
        )

        assert state["rosterLen"] == 204
        assert state["deckLen"] == 24
        assert state["poolMode"] == "zbp"
        assert state["zbpChecked"] is True
        assert state["seriesDisabled"] is True
        assert "204 角色" in state["danbooruLabel"]
        assert "24 题" in state["zbpLabel"]
        assert state["btnStopText"] == "停止"
        assert all(cp and cp not in ("pack", "local", "other") for cp in state["cps"])
        assert state["emiliaFallback"] == "rezero"
        # Balanced deck should not lump all same-cp items consecutively
        same_adj = sum(1 for a, b in zip(state["cps"], state["cps"][1:]) if a == b)
        assert same_adj < 6
    finally:
        context.close()


def test_file_protocol_boot_defaults_to_zbp_with_guidance(browser):
    context, page, console_errors, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        file_url = (REPO_ROOT / "index.html").as_uri()
        page.goto(file_url, wait_until="domcontentloaded")
        wait_for_boot(page)

        assert page_errors == [], f"Unexpected page errors on file://: {page_errors}"
        assert console_errors == [], f"Unexpected console errors on file://: {console_errors}"

        state = page.evaluate(
            """() => ({
                protocol: location.protocol,
                poolMode: game.poolMode,
                zbpChecked: document.querySelector('input[name="poolMode"][value="zbp"]').checked,
                seriesDisabled: document.getElementById('selSeriesFilter').disabled,
                headerStatus: document.getElementById('headerPoolStatus').textContent,
                toastText: document.getElementById('toastBox').textContent,
            })"""
        )
        assert state["protocol"] == "file:"
        assert state["poolMode"] == "zbp"
        assert state["zbpChecked"] is True
        assert state["seriesDisabled"] is True
        assert "file://" in state["headerStatus"]
        assert "设置" in state["headerStatus"]
        assert "python -m http.server" in state["headerStatus"]
        assert "file://" in state["toastText"]
    finally:
        context.close()


# ==================== 2. Full Gameplay Flow & Q2A/Q5a ====================

def test_full_gameplay_hint_reveal_stop_and_arq_telemetry(browser, http_base_url):
    context, page, console_errors, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        # Configure gentle speed (lanes=8, mult=1) so potential score is steady during UI click
        page.evaluate(
            """() => {
                game.lanes = 8; game.mult = 1; game.jitter = 0;
                document.getElementById('rngLanes').value = '8';
                document.getElementById('rngMult').value = '1';
                document.getElementById('rngJitter').value = '0';
            }"""
        )

        # Start quiz 1
        page.click("#btnPlayStart")
        page.wait_for_function("() => document.querySelectorAll('.choice-card').length === 4 && !!game.pkg", timeout=10000)

        assert page.locator("#btnPlayStop").text_content().strip() == "停止"
        assert page.locator("#btnHint").is_disabled() is False

        # Trigger Hint via keyboard 'h'
        page.keyboard.press("h")
        assert page.locator("#btnHint").is_disabled() is True
        assert "提示:" in page.locator("#simTagHint").text_content()

        # Answer correctly with proportional hint penalty (×0.7 = -30%)
        answer_info = page.evaluate(
            """() => ({
                answer: game.pkg.meta.answer,
                breakdown: computeRoundScoreBreakdown(),
            })"""
        )
        expected_gained = answer_info["breakdown"]["total"]
        assert answer_info["breakdown"]["hintMult"] == 0.7
        page.locator(f'.choice-card[data-choice="{answer_info["answer"]}"]').click()

        assert page.locator("#liveDecayBadge").text_content().strip() == "已结算"
        assert page.locator("#kpiStreak").text_content().strip() == "🔥 1"
        score_after = int(page.locator("#kpiTotalScore").text_content().strip())
        assert expected_gained - 45 <= score_after <= expected_gained
        banner_text = page.locator("#resultBanner").text_content()
        assert "提示 ×0.7" in banner_text
        assert any(g in banner_text for g in ("[SSS ", "[S ", "[A ", "[B ", "[C "))

        # Click btnRevealFull -> #kpiLayer becomes '原比例高清'
        assert page.locator("#btnRevealFull").is_visible()
        page.click("#btnRevealFull")
        page.wait_for_function("() => document.getElementById('kpiLayer').textContent === '原比例高清'", timeout=5000)
        assert page.locator("#stageRes").text_content().startswith("原比例高清")

        # Slow down and test btnPlayStop ('停止') + scanline clearing
        page.evaluate(
            """() => {
                game.lanes = 8; game.mult = 1; game.jitter = 0;
                game.revealMode = 'scanline';
                document.getElementById('selRevealMode').value = 'scanline';
            }"""
        )
        page.click("#btnPlayStart")
        page.wait_for_function("() => game.running === true && game.activeReveal !== null && game.reqCount > 0", timeout=10000)
        assert page.locator("#btnPlayStop").text_content().strip() == "停止"
        assert page.locator("#btnPlayStop").is_disabled() is False

        # Capture workCanvas vs playCanvas after clicking Stop -> scanline must be overwritten by clean workCanvas
        page.click("#btnPlayStop")
        stop_state = page.evaluate(
            """() => {
                const kpi = document.getElementById('kpiLayer').textContent;
                const disabled = document.getElementById('btnPlayStop').disabled;
                // Check playCanvas does not contain pure neon cyan scanline row added over black bg
                const img = playCtx.getImageData(0, 0, playCanvas.width, playCanvas.height).data;
                let pureNeonScanRows = 0;
                for (let y = 0; y < playCanvas.height; y++) {
                    let rowHits = 0;
                    for (let x = 0; x < playCanvas.width; x++) {
                        const i = (y * playCanvas.width + x) * 4;
                        if (img[i] === 29 && img[i+1] === 155 && img[i+2] === 177) rowHits++;
                    }
                    if (rowHits === playCanvas.width) pureNeonScanRows++;
                }
                return { kpi, disabled, running: game.running, activeReveal: game.activeReveal, pureNeonScanRows };
            }"""
        )
        assert stop_state["kpi"] == "已停止"
        assert stop_state["disabled"] is True
        assert stop_state["running"] is False
        assert stop_state["activeReveal"] is None
        assert stop_state["pureNeonScanRows"] == 0

        # High jitter + Kick Router -> Fallback telemetry (Q2A: Fallback tracked separately, NOT counted in crcOk)
        page.evaluate(
            """() => {
                game.lanes = 64; game.mult = 30; game.jitter = 12;
                document.getElementById('rngJitter').value = '12';
            }"""
        )
        page.click("#btnKickRouter")
        page.click("#btnPlayStart")
        page.wait_for_function("() => game.arqFallbacks > 0", timeout=15000)
        telemetry = page.evaluate(
            """() => ({
                kpiCrc: document.getElementById('kpiCrc').textContent,
                crcOk: game.crcOk,
                crcRetry: game.crcRetry,
                arqFallbacks: game.arqFallbacks,
            })"""
        )
        assert re.fullmatch(r"CRC OK: \d+ · ARQ: \d+ · Fallback: \d+", telemetry["kpiCrc"])
        assert f"Fallback: {telemetry['arqFallbacks']}" in telemetry["kpiCrc"]
        assert telemetry["arqFallbacks"] > 0
        assert telemetry["crcRetry"] >= telemetry["arqFallbacks"] * 4

        assert page_errors == []
        assert console_errors == []
    finally:
        context.close()


# ==================== 3. Performance, Frame Budget, Race & Error Handling ====================

def test_build_pixel_order_perf_and_exact_permutation(browser, http_base_url):
    context, page, _, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        result = page.evaluate(
            """() => {
                const results = {};
                for (const mode of ['edge_in', 'spiral']) {
                    // Warm up once, then measure
                    buildPixelOrder(64, 64, mode);
                    const t0 = performance.now();
                    const order = buildPixelOrder(768, 768, mode);
                    const dt = performance.now() - t0;
                    const n = 768 * 768;
                    const seen = new Uint8Array(n);
                    let dup = 0, outOfRange = 0;
                    for (let i = 0; i < order.length; i++) {
                        const v = order[i];
                        if (v >= n) { outOfRange++; continue; }
                        if (seen[v]) dup++;
                        seen[v] = 1;
                    }
                    let missing = 0;
                    for (let i = 0; i < n; i++) if (!seen[i]) missing++;
                    results[mode] = { dt, len: order.length, dup, outOfRange, missing };
                }
                return results;
            }"""
        )

        for mode in ("edge_in", "spiral"):
            r = result[mode]
            assert r["len"] == 768 * 768
            assert r["dup"] == 0 and r["outOfRange"] == 0 and r["missing"] == 0
            assert r["dt"] < 20.0, f"{mode} took {r['dt']:.2f}ms (>= 20ms)"

        assert page_errors == []
    finally:
        context.close()


def test_high_speed_frame_budget_and_mid_decode_race_and_fe02_retry(browser, http_base_url):
    context, page, _, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        # Intercept first .zbp fetch to fail once (FE-02 retry test)
        fail_once = {"done": False}

        def zbp_route(route):
            if not fail_once["done"]:
                fail_once["done"] = True
                route.fulfill(status=500, body="boom")
            else:
                route.continue_()

        page.route("**/zbp_pack/*.zbp", zbp_route)
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        # Trigger failed fetch on item 0 (or retry whichever failed first)
        # Note boot prefetched item 0; reset zbpPtr=0 & fail next fetch explicitly
        fail_once["done"] = False
        page.evaluate(
            """() => {
                game.zbpPtr = 0;
                game.zbpDeck[0].pkg = null;
                game.zbpDeck[0].loadingPromise = null;
            }"""
        )
        page.click("#btnPlayStart")
        page.wait_for_function("() => document.getElementById('kpiLayer').textContent === '加载失败'", timeout=5000)

        retry_state = page.evaluate(
            """() => ({
                loadingPromise: game.zbpDeck[0].loadingPromise,
                gridText: document.getElementById('choicesGrid').textContent,
            })"""
        )
        assert retry_state["loadingPromise"] is None
        assert "重试" in retry_state["gridText"]

        # Retry the same failed item -> succeeds
        page.evaluate("() => { game.zbpPtr = 0; }")
        page.click("#btnPlayStart")
        page.wait_for_function("() => !!game.pkg && game.running === true", timeout=10000)

        # High-speed slider benchmark: build a ~240-chunk synthetic package and decode with lanes=64, mult=30
        # Without frame accumulator, 240 chunks * 16ms/chunk >= 3840ms. With accumulator it finishes well under 1500ms.
        png_bytes = make_png_bytes(192, 192, color=(20, 120, 220))
        b64_png = base64.b64encode(png_bytes).decode("ascii")
        perf = page.evaluate(
            f"""async () => {{
                game.lanes = 64; game.mult = 30; game.jitter = 0;
                const img = new Image();
                img.src = 'data:image/png;base64,{b64_png}';
                await img.decode();
                const c = document.createElement('canvas');
                c.width = 192; c.height = 192;
                c.getContext('2d').drawImage(img, 0, 0);
                const pkg = encodeFullZBP(c, {{
                    answer: 'PerfChar',
                    choices: ['PerfChar', 'B', 'C', 'D'],
                    dims: [192, 192]
                }}, 25);
                const totalChunks = pkg.layers.reduce((a, l) => a + l.chunkSlots.length, 0);
                const t0 = performance.now();
                await runProgressive204Decode(pkg);
                const dt = performance.now() - t0;
                return {{ totalChunks, dt, kpi: document.getElementById('kpiLayer').textContent }};
            }}"""
        )
        assert perf["kpi"] == "高清解码完成"
        assert perf["totalChunks"] >= 30
        assert perf["dt"] < perf["totalChunks"] * 10, f"High-speed took {perf['dt']:.1f}ms for {perf['totalChunks']} chunks"

        # Race check: stale expectedToken in drawLayerBytesToCanvas must NOT overwrite stageRes/canvas
        race_ok = page.evaluate(
            f"""async () => {{
                const bytes = Uint8Array.from(atob('{b64_png}'), c => c.charCodeAt(0));
                const beforeRes = document.getElementById('stageRes').textContent;
                const staleToken = game.runToken - 1;
                const drawn = await drawLayerBytesToCanvas(bytes, 'image/png', 'STALE_OVERWRITE', staleToken);
                const afterRes = document.getElementById('stageRes').textContent;
                return {{ drawn, beforeRes, afterRes }};
            }}"""
        )
        assert race_ok["drawn"] is False
        assert race_ok["afterRes"] == race_ok["beforeRes"]

        # Mid-decode drawNextRandomQuiz + btnRevealFull race
        page.evaluate("() => { game.lanes = 8; game.mult = 1; }")
        page.click("#btnPlayStart")
        page.wait_for_function("() => game.running === true", timeout=5000)
        page.click("#btnPlayStart")
        page.wait_for_function("() => !!game.pkg && document.querySelectorAll('.choice-card').length === 4", timeout=10000)
        page.evaluate("() => document.getElementById('btnRevealFull').classList.remove('hidden')")
        page.click("#btnRevealFull")
        page.wait_for_function("() => document.getElementById('kpiLayer').textContent === '原比例高清'", timeout=5000)
        page.wait_for_timeout(150)
        assert page.locator("#kpiLayer").text_content().strip() == "原比例高清"

        assert page_errors == []
    finally:
        context.close()


def test_danbooru_non_array_json_error_clears_stale_pkg(browser, http_base_url):
    context, page, _, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        page.route(
            "https://47-243-160-24.sslip.io/?url=*danbooru.donmai.us*",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                headers={"Access-Control-Allow-Origin": "*"},
                body=json.dumps({"success": False, "message": "Database overloaded"}),
            ),
        )
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        # First load a valid zbp quiz so game.pkg is non-null
        page.click("#btnPlayStart")
        page.wait_for_function("() => !!game.pkg && document.querySelectorAll('.choice-card').length === 4", timeout=10000)

        # Switch to danbooru mode and trigger drawNextRandomQuiz
        page.click("#btnOpenSettings")
        page.click('input[name="poolMode"][value="danbooru"]')
        page.click("#btnCloseSettings")
        page.click("#btnPlayStart")

        page.wait_for_function("() => document.getElementById('kpiLayer').textContent === '拉取失败'", timeout=10000)
        err_state = page.evaluate(
            """() => ({
                pkg: game.pkg,
                running: game.running,
                choicesCount: document.querySelectorAll('.choice-card').length,
                hintDisabled: document.getElementById('btnHint').disabled,
                stopDisabled: document.getElementById('btnPlayStop').disabled,
                bannerHidden: document.getElementById('resultBanner').classList.contains('hidden'),
                toast: document.getElementById('toastBox').textContent,
            })"""
        )
        assert err_state["pkg"] is None
        assert err_state["running"] is False
        assert err_state["choicesCount"] == 0
        assert err_state["hintDisabled"] is True
        assert err_state["stopDisabled"] is True
        assert err_state["bannerHidden"] is True
        assert "Database overloaded" in err_state["toast"]
        assert page_errors == []
    finally:
        context.close()


# ==================== 4. Security (parseZBP / XSS / Dedup) & Workshop ====================

def test_parse_zbp_and_decode_layer_security_validation(browser, http_base_url):
    context, page, _, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        png_bytes = make_png_bytes(64, 64)
        b64_png = base64.b64encode(png_bytes).decode("ascii")

        outcomes = page.evaluate(
            f"""async () => {{
                const img = new Image();
                img.src = 'data:image/png;base64,{b64_png}';
                await img.decode();
                const c = document.createElement('canvas');
                c.width = 64; c.height = 64;
                c.getContext('2d').drawImage(img, 0, 0);
                const validPkg = encodeFullZBP(c, {{ answer: 'A', choices: ['A', 'B', 'C', 'D'], dims: [64, 64] }}, 25);
                const validText = serializeZBP(validPkg, true);
                const lines = validText.split('\\n');

                function mustThrow(fn) {{
                    try {{ fn(); return null; }} catch (e) {{ return e.message; }}
                }}

                const metaLine = lines.find(l => l.startsWith('META:'));
                const layerIdx = lines.findIndex(l => l.startsWith('LAYER:'));
                const sIdx = lines.findIndex(l => l.startsWith('S:'));

                const cases = {{}};
                // 1. Duplicate META
                cases.dupMeta = mustThrow(() => parseZBP([lines[0], metaLine, metaLine, ...lines.slice(2)].join('\\n')));
                // 2. STEP after LAYER
                cases.stepAfterLayer = mustThrow(() => parseZBP([...lines.slice(0, layerIdx + 1), 'STEP:25', ...lines.slice(layerIdx + 1)].join('\\n')));
                // 3. S: before LAYER
                cases.sBeforeLayer = mustThrow(() => parseZBP([metaLine, 'S:0123456789', ...lines.slice(2)].join('\\n')));
                // 4. C: before LAYER
                cases.cBeforeLayer = mustThrow(() => parseZBP([metaLine, 'C:0,25,50,75,100,125,150,175,200,225', ...lines.slice(2)].join('\\n')));
                // 5. Invalid MIME
                const badMime = [...lines];
                badMime[layerIdx] = badMime[layerIdx].replace(':image/webp:', ':image/svg+xml:');
                cases.badMime = mustThrow(() => parseZBP(badMime.join('\\n')));
                // 6. Invalid mapHex (duplicate hex char)
                const badMap = [...lines];
                badMap[layerIdx] = badMap[layerIdx].replace(/:[0-9a-f]{{16}}$/i, ':0011223344556677');
                cases.badMapHex = mustThrow(() => parseZBP(badMap.join('\\n')));
                // 7. Invalid S: (odd length / non-hex)
                const badS = [...lines];
                badS[sIdx] = 'S:0123456789a';
                cases.badS = mustThrow(() => parseZBP(badS.join('\\n')));
                // 8. Invalid C: (odd length / float)
                const badC = [...lines];
                badC[sIdx] = 'C:0,25.5,50,75,100,125,150,175,200,225';
                cases.badC = mustThrow(() => parseZBP(badC.join('\\n')));
                // 9. Wrong rawLength
                const badLen = [...lines];
                const lp = badLen[layerIdx].split(':');
                lp[3] = String(parseInt(lp[3], 10) + 1);
                badLen[layerIdx] = lp.join(':');
                cases.wrongRawLength = mustThrow(() => parseZBP(badLen.join('\\n')));
                // 10. Corrupted CRC32 in parseZBP
                const badCrc = [...lines];
                const lastCh = badCrc[sIdx].slice(-1);
                badCrc[sIdx] = badCrc[sIdx].slice(0, -1) + (lastCh === '0' ? '1' : '0');
                cases.corruptedCrcParse = mustThrow(() => parseZBP(badCrc.join('\\n')));
                // 11. Corrupted CRC32 in decodeLayerInstant
                const parsedCopy = parseZBP(validText);
                parsedCopy.layers[0].chunkSlots[0][0] ^= 1;
                cases.corruptedCrcInstant = mustThrow(() => decodeLayerInstant(parsedCopy.layers[0]));

                return cases;
            }}"""
        )

        for key, err_msg in outcomes.items():
            assert err_msg is not None and len(err_msg) > 0, f"Expected error for {key}, got None"

        assert page_errors == []
    finally:
        context.close()


def test_xss_prevention_and_duplicate_zbp_import_dedup(browser, http_base_url):
    context, page, _, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        png_bytes = make_png_bytes(64, 64)
        b64_png = base64.b64encode(png_bytes).decode("ascii")
        xss_zbp_text = page.evaluate(
            f"""async () => {{
                const img = new Image();
                img.src = 'data:image/png;base64,{b64_png}';
                await img.decode();
                const c = document.createElement('canvas');
                c.width = 64; c.height = 64;
                c.getContext('2d').drawImage(img, 0, 0);
                const payload = '<img src=x onerror="window.__xssTriggered=true">';
                const pkg = encodeFullZBP(c, {{
                    answer: payload,
                    choices: [payload, 'Safe B', 'Safe C', 'Safe D'],
                    tags: '<svg onload="window.__xssTriggered=true">',
                    dims: [64, 64]
                }}, 25);
                return serializeZBP(pkg, true);
            }}"""
        )

        # 1. Verify duplicate import deduplication on existing 24-item deck
        initial_len = page.evaluate("() => game.zbpDeck.length")
        page.click("#btnOpenSettings")
        page.locator("#zbpFileInput").set_input_files(
            [{"name": "xss_test.zbp", "mimeType": "text/plain", "buffer": xss_zbp_text.encode("utf-8")}]
        )
        page.wait_for_function(
            f"() => game.zbpDeck.length === {initial_len + 1}",
            timeout=5000,
        )

        # Re-import same filename 'xss_test.zbp' -> must NOT duplicate game.zbpDeck
        page.click("#btnOpenSettings")
        page.locator("#zbpFileInput").set_input_files(
            [{"name": "xss_test.zbp", "mimeType": "text/plain", "buffer": xss_zbp_text.encode("utf-8")}]
        )
        page.wait_for_timeout(400)
        deck_state = page.evaluate(
            """() => ({
                deckLen: game.zbpDeck.length,
                matchingIds: game.zbpDeck.filter(x => x.id === 'local:xss_test.zbp').length,
            })"""
        )
        assert deck_state["deckLen"] == initial_len + 1
        assert deck_state["matchingIds"] == 1

        # 2. Isolate xss_test.zbp in deck so #zbpFileInput plays it directly via renderQuizChoices
        page.evaluate("() => { game.zbpDeck = []; game.zbpPtr = 0; game.lanes = 64; game.mult = 30; }")
        page.click("#btnOpenSettings")
        page.locator("#zbpFileInput").set_input_files(
            [{"name": "xss_test.zbp", "mimeType": "text/plain", "buffer": xss_zbp_text.encode("utf-8")}]
        )
        page.wait_for_function(
            """() => document.querySelectorAll('.choice-card').length === 4 &&
                     Array.from(document.querySelectorAll('.choice-card')).some(b => b.textContent.includes('<img src=x')) &&
                     game.reqCount > 0""",
            timeout=10000,
        )

        # Also explicitly call pushWaterfall with an XSS layerName
        xss_state = page.evaluate(
            """() => {
                pushWaterfall('<img src=x onerror="window.__xssTriggered=true">', 0, 0, 25, 0, false);
                return {
                    xssTriggered: window.__xssTriggered === true,
                    imgsInChoices: document.querySelectorAll('#choicesGrid img').length,
                    imgsInWaterfall: document.querySelectorAll('#waterfallList img').length,
                    choiceTexts: Array.from(document.querySelectorAll('.choice-card')).map(b => b.textContent),
                    waterfallText: document.getElementById('waterfallList').textContent,
                };
            }"""
        )
        assert xss_state["xssTriggered"] is False
        assert xss_state["imgsInChoices"] == 0
        assert xss_state["imgsInWaterfall"] == 0
        assert any("<img src=x" in t for t in xss_state["choiceTexts"])
        assert "<img src=x" in xss_state["waterfallText"]
        assert page_errors == []
    finally:
        context.close()


def test_workshop_upload_clears_stale_meta_validates_shuffles_downloads_and_plays(browser, http_base_url):
    context, page, _, page_errors = new_page_with_error_tracking(browser, block_external_cdn=True)
    try:
        png_bytes = make_png_bytes(160, 120, color=(200, 90, 140))

        # Mock built-in proxy forwarding Danbooru API + CDN for btnEncRandomDanbooru
        page.route(
            "https://47-243-160-24.sslip.io/?url=*danbooru.donmai.us*",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                headers={"Access-Control-Allow-Origin": "*"},
                body=json.dumps([
                    {
                        "id": 98765,
                        "rating": "g",
                        "tag_count_character": 1,
                        "score": 50,
                        "image_width": 800,
                        "image_height": 600,
                        "file_ext": "png",
                        "large_file_url": "https://cdn.donmai.us/data/mock.png",
                        "tag_string_general": "1girl blue_hair",
                    }
                ]),
            ),
        )
        page.route(
            "https://47-243-160-24.sslip.io/?url=*cdn.donmai.us*",
            lambda route: route.fulfill(
                status=200,
                content_type="image/png",
                headers={"Access-Control-Allow-Origin": "*"},
                body=png_bytes,
            ),
        )

        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)
        page.click("#tabEncode")

        # 1. Random Danbooru pull sets encMetaSeries / encMetaCp
        page.click("#btnEncRandomDanbooru")
        page.wait_for_function("() => document.getElementById('inpAns').value.trim().length > 0", timeout=10000)

        # 2. Local upload clears stale encMetaSeries / encMetaCp
        page.locator("#encFileInput").set_input_files(
            [{"name": "local_upload.png", "mimeType": "image/png", "buffer": png_bytes}]
        )
        page.wait_for_function("() => document.getElementById('encDimLabel').textContent.includes('160×120')", timeout=5000)

        # 3. Validate empty & duplicate choice rejection
        page.fill("#inpAns", "TargetChar")
        page.fill("#inpD1", "Dist1")
        page.fill("#inpD2", "Dist2")
        page.fill("#inpD3", "")
        page.click("#btnBuildZbp")
        assert "请完整填写正确答案与 3 个干扰项" in page.locator("#toastBox").text_content()

        page.fill("#inpD3", "TargetChar")
        page.click("#btnBuildZbp")
        assert "不能重复" in page.locator("#toastBox").text_content()

        # 4. Valid build v3 -> META has no stale series/cp, choices shuffled across multiple builds
        page.fill("#inpD3", "Dist3")
        ans_indices = set()
        for _ in range(12):
            page.click("#btnBuildZbp")
            meta_obj = page.evaluate("() => builtPkg.meta")
            assert "series" not in meta_obj
            assert "cp" not in meta_obj
            assert set(meta_obj["choices"]) == {"TargetChar", "Dist1", "Dist2", "Dist3"}
            ans_indices.add(meta_obj["choices"].index("TargetChar"))
            if len(ans_indices) > 1:
                break
        assert len(ans_indices) > 1, "META.choices was not shuffled"

        # 5. Download filenames for v3 and v2
        with page.expect_download() as dl_v3_info:
            page.click("#btnDownloadZbp")
        dl_v3 = dl_v3_info.value
        assert dl_v3.suggested_filename.startswith("zbp-v3-")
        assert dl_v3.suggested_filename.endswith(".zbp")

        page.uncheck("#chkCompactV3")
        page.click("#btnBuildZbp")
        with page.expect_download() as dl_v2_info:
            page.click("#btnDownloadZbp")
        dl_v2 = dl_v2_info.value
        assert dl_v2.suggested_filename.startswith("zbp-v2-")
        assert dl_v2.suggested_filename.endswith(".zbp")

        # 6. Test My ZBP plays cleanly in Play view
        page.evaluate("() => { game.lanes = 64; game.mult = 30; game.jitter = 0; }")
        page.click("#btnTestMyZbp")
        page.wait_for_function("() => document.getElementById('kpiLayer').textContent === '高清解码完成'", timeout=10000)
        assert page.locator("#viewPlay").is_visible()
        assert page.locator("#postCredit").text_content().strip() == "自定义制谱试玩"
        assert page_errors == []
    finally:
        context.close()


def test_quick_danbooru_toggle_proxy_check_and_collapsible_telemetry(browser, http_base_url):
    context, page, console_errors, page_errors = new_page_with_error_tracking(browser, block_external_cdn=False)
    try:
        page.route(
            "https://proxy.example.test/",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                headers={"Access-Control-Allow-Origin": "*"},
                body=json.dumps({"ok": True}),
            ),
        )
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        # Starts in zbp mode with built-in default sslip.io proxy pre-filled
        assert page.evaluate("() => game.poolMode") == "zbp"
        assert page.locator("#inpWorkerUrl").input_value() == "https://47-243-160-24.sslip.io"
        assert "is-ready" in (page.locator("#quickProxyDot").get_attribute("class") or "")
        assert page.locator("#btnQuickZbp").get_attribute("aria-pressed") == "true"
        assert page.locator("#btnQuickDanbooru").get_attribute("aria-pressed") == "false"

        # 1. With built-in proxy already present, 1 click switches straight to Danbooru without opening modal
        page.click("#btnQuickDanbooru")
        assert page.evaluate("() => game.poolMode") == "danbooru"
        assert page.locator("#selSeriesFilter").is_disabled() is False
        assert page.locator("#settingsModal").is_visible() is False

        # 2. If user clears proxy URL, clicking quick Danbooru opens settings guide
        page.click("#btnOpenSettings")
        page.fill("#inpWorkerUrl", "")
        page.click("#btnCloseSettings")
        page.click("#btnQuickZbp")
        page.click("#btnQuickDanbooru")
        assert page.evaluate("() => game.poolMode") == "danbooru"
        assert page.locator("#settingsModal").is_visible() is True
        assert page.locator("#proxyGuideCallout").is_visible() is True

        # 3. Fill custom proxy URL & test connection -> succeeds and lights ready indicator
        page.fill("#inpWorkerUrl", "https://proxy.example.test")
        page.click("#btnTestProxy")
        page.wait_for_function(
            "() => document.getElementById('proxyTestStatus').textContent.includes('代理连通正常')",
            timeout=5000,
        )
        assert "is-ready" in (page.locator("#quickProxyDot").get_attribute("class") or "")
        page.click("#btnCloseSettings")

        # 4. Quick switch back to zbp and then back to danbooru (modal stays closed)
        page.click("#btnQuickZbp")
        assert page.evaluate("() => game.poolMode") == "zbp"
        assert page.locator("#selSeriesFilter").is_disabled() is True
        page.click("#btnQuickDanbooru")
        assert page.evaluate("() => game.poolMode") == "danbooru"
        assert page.locator("#settingsModal").is_visible() is False

        # 4. Collapsible 204 telemetry side rail & Light/Dark theme persistence
        assert page.locator("#telemetryRail").is_visible() is True
        page.click("#btnToggleTelemetry")
        assert page.locator("#telemetryRail").is_visible() is False
        assert "展开" in page.locator("#btnToggleTelemetry").text_content()
        page.click("#btnToggleTelemetry")
        assert page.locator("#telemetryRail").is_visible() is True

        # Switch to Dark mode and verify persistence across reload
        assert page.locator("#btnThemeToggle").text_content().strip() == "暗夜"
        page.click("#btnThemeToggle")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
        assert page.locator("#btnThemeToggle").text_content().strip() == "白天"
        page.reload(wait_until="domcontentloaded")
        wait_for_boot(page)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
        assert page.locator("#btnThemeToggle").text_content().strip() == "白天"
        page.click("#btnThemeToggle")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "light"

        # Settings drawer works across Play, Workshop, and Decoder tabs + internal controls work
        for tab_id in ("#tabPlay", "#tabEncode", "#tabDecode", "#tabPlay"):
            page.click(tab_id)
            page.click("#btnOpenSettings")
            assert page.locator("#settingsModal").is_visible() is True
            page.click("#btnCloseSettings")
            assert page.locator("#settingsModal").is_visible() is False

        # Verify Settings drawer internal actions: Reset Proxy, PG-13 persistence, Settings Theme, Reset Score
        page.click("#btnOpenSettings")
        page.click("#btnResetProxy")
        assert page.locator("#inpWorkerUrl").input_value() == "https://47-243-160-24.sslip.io"
        page.uncheck("#chkPg13")
        assert page.evaluate("() => localStorage.getItem('ping2pixel_pg13')") == "0"
        page.check("#chkPg13")
        assert page.evaluate("() => localStorage.getItem('ping2pixel_pg13')") == "1"
        page.evaluate("() => { game.totalScore = 1500; game.streak = 4; updateScoreHUD(); }")
        page.click("#btnResetScore")
        assert page.locator("#kpiTotalScore").text_content().strip() == "0"
        assert page.locator("#kpiStreak").text_content().strip() == "🔥 0"
        page.click("#btnSettingsTheme")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
        page.click("#btnSettingsTheme")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "light"
        page.click("#btnCloseSettings")

        # 5. Smart hint algorithm filters noisy tags and emits only ONE concise clue (never series + multi-tag dump)
        hint_check = page.evaluate(
            """() => ({
                frierenNoisy: buildSmartHint({
                    answer: '尤蓓尔 (Übel)',
                    choices: ['尤蓓尔 (Übel)', '芙莉莲 (Frieren)', '菲伦 (Fern)', '初音未来 (Hatsune Miku)'],
                    series: '葬送的芙莉莲',
                    tags: 'green_hair, hair_between_eyes, purple_eyes, closed_eyes'
                }),
                fallbackSeries: buildSmartHint({
                    answer: '未知角色',
                    choices: ['未知角色', 'B', 'C', 'D'],
                    series: '测试作品',
                    tags: '1girl, hair_between_eyes, looking_at_viewer'
                }),
            })"""
        )
        assert "hair_between_eyes" not in hint_check["frierenNoisy"]
        assert "closed_eyes" not in hint_check["frierenNoisy"]
        assert "," not in hint_check["frierenNoisy"]
        assert "葬送的芙莉莲" not in hint_check["frierenNoisy"]
        assert hint_check["frierenNoisy"].startswith("特征 · ")
        assert hint_check["fallbackSeries"] == "作品 · 测试作品"

        # 6. High-discrimination tiered scoring, reveal difficulty bonus, streak ladder, and anti-cheese lock
        score_spec = page.evaluate(
            """() => ({
                l1Start: currentBaseTierScore(0, 0, false),
                l1End: currentBaseTierScore(0, 1, false),
                l2Start: currentBaseTierScore(1, 0, false),
                l3Start: currentBaseTierScore(2, 0, false),
                l4End: currentBaseTierScore(3, 1, false),
                completed: currentBaseTierScore(3, 1, true),
                diffEdge: revealDifficultyMultiplier('edge_in'),
                diffScatter: revealDifficultyMultiplier('scatter'),
                diffScan: revealDifficultyMultiplier('scanline'),
                streaks: [0, 1, 2, 3, 5, 8, 12].map(s => streakMultiplier(s)),
                gradeL1NoHint: computeScoreGrade(0, false, false).code,
                gradeL1Hint: computeScoreGrade(0, false, true).code,
                gradeDone: computeScoreGrade(3, true, false).code,
            })"""
        )
        assert score_spec["l1Start"] == 1600
        assert score_spec["l1End"] == 1200
        assert score_spec["l2Start"] == 1050
        assert score_spec["l3Start"] == 600
        assert score_spec["l4End"] == 100
        assert score_spec["completed"] == 80
        assert score_spec["l1Start"] >= score_spec["completed"] * 10
        assert score_spec["diffEdge"] == 1.25
        assert score_spec["diffScatter"] == 1.1
        assert score_spec["diffScan"] == 1.0
        assert score_spec["streaks"] == [1.0, 1.0, 1.1, 1.25, 1.5, 1.8, 2.2]
        assert score_spec["gradeL1NoHint"] == "SSS"
        assert score_spec["gradeL1Hint"] == "S"
        assert score_spec["gradeDone"] == "C"

        assert console_errors == []
        assert page_errors == []
    finally:
        context.close()


def test_workshop_drag_drop_standalone_decoder_and_real_sw_204(browser, http_base_url):
    context, page, console_errors, page_errors = new_page_with_error_tracking(browser, block_external_cdn=False)
    try:
        page.goto(f"{http_base_url}/index.html", wait_until="domcontentloaded")
        wait_for_boot(page)

        # 1. Verify Service Worker registers & serves genuine HTTP 204 No Content on ./zbp204
        page.wait_for_function("() => Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)", timeout=10000)
        sw_probe = page.evaluate(
            """async () => {
                const r = await fetch('./zbp204?l=L1&c=0&slot=2&d=15', { cache: 'no-store' });
                const buf = await r.arrayBuffer();
                return {
                    status: r.status,
                    bytes: buf.byteLength,
                    hdr: r.headers.get('X-ZBP-204'),
                    delay: r.headers.get('X-ZBP-Delay-Ms'),
                };
            }"""
        )
        assert sw_probe["status"] == 204
        assert sw_probe["bytes"] == 0
        assert sw_probe["hdr"] == "service-worker"
        assert sw_probe["delay"] == "15"

        # 2. Workshop drag-and-drop image upload onto #encDropZone
        png_bytes = make_png_bytes(140, 100, color=(90, 140, 210))
        b64_png = base64.b64encode(png_bytes).decode("ascii")
        page.click("#tabEncode")
        page.evaluate(
            f"""() => {{
                const bin = atob('{b64_png}');
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                const file = new File([bytes], 'dragged.png', {{ type: 'image/png' }});
                const dt = new DataTransfer();
                dt.items.add(file);
                const zone = document.getElementById('encDropZone');
                zone.dispatchEvent(new DragEvent('drop', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
            }}"""
        )
        page.wait_for_function("() => document.getElementById('encDimLabel').textContent.includes('140×100')", timeout=5000)

        # Build a v3 zbp so we can feed it into the standalone Decoder tab
        page.fill("#inpAns", "DropChar")
        page.fill("#inpD1", "Other1")
        page.fill("#inpD2", "Other2")
        page.fill("#inpD3", "Other3")
        page.click("#btnBuildZbp")
        zbp_text = page.evaluate("() => builtText")
        assert zbp_text.startswith("# ZBP-204 Delay Score v3")

        # 3. Standalone .zbp Decoder tab (#tabDecode / #viewDecode)
        page.click("#tabDecode")
        assert page.locator("#viewDecode").is_visible() is True
        page.locator("#decFileInput").set_input_files(
            [{"name": "drop_char.zbp", "mimeType": "text/plain", "buffer": zbp_text.encode("utf-8")}]
        )
        page.wait_for_function("() => document.querySelectorAll('.dec-layer-card').length === 4", timeout=10000)

        # Answer hidden by default -> toggle shows 'DropChar'
        assert "已隐藏" in page.locator("#decMetaAnswer").text_content()
        page.click("#btnDecToggleAnswer")
        assert page.locator("#decMetaAnswer").text_content().strip() == "DropChar"
        assert page.locator("#decStageImg").is_visible() is True

        # Clicking L1 card updates stage caption to L1
        page.locator(".dec-layer-card").first.click()
        assert page.locator("#decStageCaption").text_content().startswith("L1 · ")

        # Download restored image works
        with page.expect_download() as dl_img_info:
            page.click("#btnDecDownloadImg")
        assert dl_img_info.value.suggested_filename.startswith("drop_char-L4.")

        # Add to local deck & send to Play view
        before_deck = page.evaluate("() => game.zbpDeck.length")
        page.click("#btnDecAddDeck")
        assert page.evaluate("() => game.zbpDeck.length") == before_deck + 1

        page.evaluate("() => { game.lanes = 64; game.mult = 30; game.jitter = 0; }")
        page.click("#btnDecSendPlay")
        page.wait_for_function("() => document.getElementById('kpiLayer').textContent === '高清解码完成'", timeout=10000)
        assert page.locator("#viewPlay").is_visible() is True
        assert "drop_char.zbp" in page.locator("#postCredit").text_content()

        assert console_errors == []
        assert page_errors == []
    finally:
        context.close()
