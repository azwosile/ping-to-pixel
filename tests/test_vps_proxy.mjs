import test from "node:test";
import assert from "node:assert/strict";
import { createProxyServer } from "../vps-proxy/server.mjs";

async function withServer(options, fn) {
  const server = createProxyServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("VPS proxy enforces ALLOWED_ORIGINS, healthcheck, and strips content-encoding", async () => {
  let upstreamCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    upstreamCalls++;
    return new Response(JSON.stringify([{ id: 42 }]), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Encoding": "gzip", // simulated undici-decoded header that must be stripped
        "Set-Cookie": "secret=1",
      },
    });
  };

  try {
    await withServer(
      { allowedOrigins: "https://azwosile.github.io,http://localhost:8000", rateLimitPerMin: 60, cacheMaxMb: 8 },
      async (baseUrl) => {
        // 1. Healthcheck works without Origin
        const hc = await origFetch(`${baseUrl}/`);
        assert.equal(hc.status, 200);
        const hcBody = await hc.json();
        assert.equal(hcBody.ok, true);

        // 2. Proxy request without Origin is rejected with 403
        const target = encodeURIComponent("https://danbooru.donmai.us/posts.json?tags=hatsune_miku&limit=1");
        const noOrigin = await origFetch(`${baseUrl}/?url=${target}`);
        assert.equal(noOrigin.status, 403);
        assert.equal(upstreamCalls, 0);

        // 3. Allowed Origin #1 gets 200 MISS, content-encoding stripped, Set-Cookie stripped
        const ok1 = await origFetch(`${baseUrl}/?url=${target}`, {
          headers: { Origin: "https://azwosile.github.io" },
        });
        assert.equal(ok1.status, 200);
        assert.equal(ok1.headers.get("access-control-allow-origin"), "https://azwosile.github.io");
        assert.equal(ok1.headers.get("content-encoding"), null);
        assert.equal(ok1.headers.get("set-cookie"), null);
        assert.equal(ok1.headers.get("x-proxy-cache"), "MISS");
        assert.deepEqual(await ok1.json(), [{ id: 42 }]);
        assert.equal(upstreamCalls, 1);

        // 4. Allowed Origin #2 gets 200 HIT with its OWN Origin reflected (no cross-origin header leak)
        const ok2 = await origFetch(`${baseUrl}/?url=${target}`, {
          headers: { Origin: "http://localhost:8000" },
        });
        assert.equal(ok2.status, 200);
        assert.equal(ok2.headers.get("access-control-allow-origin"), "http://localhost:8000");
        assert.equal(ok2.headers.get("x-proxy-cache"), "HIT");
        assert.deepEqual(await ok2.json(), [{ id: 42 }]);
        assert.equal(upstreamCalls, 1);

        // 5. Disallowed Origin MUST NOT bypass allowlist via cache HIT
        const bad = await origFetch(`${baseUrl}/?url=${target}`, {
          headers: { Origin: "https://evil.example" },
        });
        assert.equal(bad.status, 403);
        assert.equal(bad.headers.get("access-control-allow-origin"), null);
        assert.equal(upstreamCalls, 1);
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("VPS proxy enforces per-IP sliding-window rate limit on proxy requests", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });

  try {
    await withServer(
      { allowedOrigins: "https://azwosile.github.io", rateLimitPerMin: 2, cacheMaxMb: 0 },
      async (baseUrl) => {
        const target = encodeURIComponent("https://danbooru.donmai.us/posts.json?limit=1");
        const opts = {
          headers: {
            Origin: "https://azwosile.github.io",
            "X-Forwarded-For": "203.0.113.10",
          },
        };
        assert.equal((await origFetch(`${baseUrl}/?url=${target}`, opts)).status, 200);
        assert.equal((await origFetch(`${baseUrl}/?url=${target}`, opts)).status, 200);
        const limited = await origFetch(`${baseUrl}/?url=${target}`, opts);
        assert.equal(limited.status, 429);
        assert.equal(limited.headers.get("access-control-allow-origin"), "https://azwosile.github.io");
        assert.ok(Number(limited.headers.get("retry-after")) >= 1);

        // Different client IP is not affected
        const otherIp = await origFetch(`${baseUrl}/?url=${target}`, {
          headers: {
            Origin: "https://azwosile.github.io",
            "X-Forwarded-For": "203.0.113.99",
          },
        });
        assert.equal(otherIp.status, 200);

        // Root healthcheck is exempt from proxy rate limiting
        const hc = await origFetch(`${baseUrl}/`, { headers: { "X-Forwarded-For": "203.0.113.10" } });
        assert.equal(hc.status, 200);

        // /zbp204 uses its own bucket and returns real 204 No Content with empty body
        const probe = await origFetch(`${baseUrl}/zbp204?l=L1&c=0&slot=1&d=5`, {
          headers: {
            Origin: "https://azwosile.github.io",
            "X-Forwarded-For": "203.0.113.10",
          },
        });
        assert.equal(probe.status, 204);
        assert.equal((await probe.arrayBuffer()).byteLength, 0);
        assert.equal(probe.headers.get("access-control-allow-origin"), "https://azwosile.github.io");
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
