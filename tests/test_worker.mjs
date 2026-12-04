import test from "node:test";
import assert from "node:assert/strict";
import worker from "../cloudflare-worker/worker.js";

function withMockFetch(mockImpl, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockImpl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

function makeReq(pathAndQuery, { method = "GET", origin = null, headers = {} } = {}) {
  const h = new Headers(headers);
  if (origin !== null) {
    h.set("Origin", origin);
  }
  return new Request(`https://proxy.example.workers.dev${pathAndQuery}`, {
    method,
    headers: h,
  });
}

test("OPTIONS preflight returns 204 with Access-Control-Max-Age: 86400", async () => {
  const res = await worker.fetch(makeReq("/", { method: "OPTIONS", origin: "https://site.example" }), {});
  assert.equal(res.status, 204);
  assert.equal(res.body, null);
  assert.equal(res.headers.get("Access-Control-Max-Age"), "86400");
  assert.equal(res.headers.get("Access-Control-Allow-Methods"), "GET, HEAD, OPTIONS");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
});

test("Non-GET/HEAD/OPTIONS methods return 405", async () => {
  const res = await worker.fetch(makeReq("/", { method: "POST" }), {});
  assert.equal(res.status, 405);
  const json = await res.json();
  assert.match(json.error, /Method Not Allowed/i);
});

test("ALLOWED_ORIGINS allows GET / and HEAD / healthcheck without Origin, blocks ?url= without or with disallowed Origin", async () => {
  const env = { ALLOWED_ORIGINS: "https://alice.github.io, http://localhost:8080" };

  // Root GET / without Origin -> 200
  const getRoot = await worker.fetch(makeReq("/"), env);
  assert.equal(getRoot.status, 200);
  const rootJson = await getRoot.json();
  assert.equal(rootJson.ok, true);

  // Root HEAD / without Origin -> 200 with null body
  const headRoot = await worker.fetch(makeReq("/", { method: "HEAD" }), env);
  assert.equal(headRoot.status, 200);
  assert.equal(headRoot.body, null);

  // Proxy ?url= without Origin -> 403
  const noOrigin = await worker.fetch(
    makeReq("/?url=" + encodeURIComponent("https://danbooru.donmai.us/posts.json?tags=miku")),
    env
  );
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.headers.get("Access-Control-Allow-Origin"), null);

  // Proxy ?url= with disallowed Origin -> 403
  const badOrigin = await worker.fetch(
    makeReq("/?url=" + encodeURIComponent("https://danbooru.donmai.us/posts.json"), {
      origin: "https://evil.example",
    }),
    env
  );
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers.get("Access-Control-Allow-Origin"), null);

  // Root / with explicit disallowed Origin -> 403
  const badRootOrigin = await worker.fetch(makeReq("/", { origin: "https://evil.example" }), env);
  assert.equal(badRootOrigin.status, 403);

  // Proxy ?url= with allowed Origin -> 200 + echoed Origin + Vary: Origin
  await withMockFetch(
    async () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }),
    async () => {
      const okRes = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://danbooru.donmai.us/posts.json?limit=100"), {
          origin: "https://alice.github.io",
        }),
        env
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("Access-Control-Allow-Origin"), "https://alice.github.io");
      assert.equal(okRes.headers.get("Vary"), "Origin");
    }
  );
});

test("Host-bound path allowlists allow valid Danbooru/CDN paths and block invalid paths/hosts/ports/credentials/http", async () => {
  const allowedUrls = [
    "https://danbooru.donmai.us/posts.json?tags=hatsune_miku&limit=100",
    "https://danbooru.donmai.us/posts/123456.json",
    "https://cdn.donmai.us/data/1234abcd.jpg",
    "https://cdn.donmai.us/original/ab/cd/1234.png",
    "https://cdn.donmai.us/sample/ab/cd/sample-1234.jpg",
  ];

  for (const url of allowedUrls) {
    let calledUrl = null;
    await withMockFetch(
      async (u) => {
        calledUrl = u;
        return new Response("ok", { status: 200 });
      },
      async () => {
        const res = await worker.fetch(makeReq("/?url=" + encodeURIComponent(url)), {});
        assert.equal(res.status, 200, `Expected 200 for ${url}`);
        assert.equal(calledUrl, url);
      }
    );
  }

  const blockedUrls = [
    ["https://danbooru.donmai.us/comments.json", 403],
    ["https://danbooru.donmai.us/users.json", 403],
    ["https://danbooru.donmai.us/posts/abc.json", 403],
    ["https://danbooru.donmai.us/data/123.jpg", 403],
    ["https://cdn.donmai.us/posts.json", 403],
    ["https://cdn.donmai.us/data/../posts.json", 403],
    ["https://cdn.donmai.us/data/%2e%2e/posts.json", 403],
    ["https://cdn.donmai.us/data/foo%5cbar.jpg", 403],
    ["https://evil.example.com/posts.json", 403],
    ["https://danbooru.donmai.us:8443/posts.json", 403],
    ["https://user:pass@danbooru.donmai.us/posts.json", 403],
    ["http://danbooru.donmai.us/posts.json", 403],
    ["not-a-valid-url", 400],
  ];

  for (const [badUrl, expectedStatus] of blockedUrls) {
    let fetched = false;
    await withMockFetch(
      async () => {
        fetched = true;
        return new Response("should not fetch", { status: 200 });
      },
      async () => {
        const res = await worker.fetch(makeReq("/?url=" + encodeURIComponent(badUrl)), {});
        assert.equal(res.status, expectedStatus, `Expected ${expectedStatus} for ${badUrl}`);
        assert.equal(fetched, false, `Upstream fetch should not be called for ${badUrl}`);
      }
    );
  }
});

test("Upstream redirect (302 / opaqueredirect) with redirect: manual returns CORS-equipped 502", async () => {
  let capturedInit = null;
  let canceled = false;

  await withMockFetch(
    async (_url, init) => {
      capturedInit = init;
      return {
        status: 302,
        type: "opaqueredirect",
        headers: new Headers({ Location: "https://evil.example/leak" }),
        body: {
          cancel: async () => {
            canceled = true;
          },
        },
      };
    },
    async () => {
      const res = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://danbooru.donmai.us/posts.json")),
        {}
      );
      assert.equal(capturedInit.redirect, "manual");
      assert.ok(capturedInit.signal, "Expected AbortSignal timeout");
      assert.equal(canceled, true);
      assert.equal(res.status, 502);
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
      assert.equal(res.headers.get("Cache-Control"), "no-store");
      const body = await res.json();
      assert.match(body.error, /redirect rejected/i);
    }
  );
});

test("cf.cacheTtlByStatus, Cache-Control, header stripping, and HEAD/204 null-body safety", async () => {
  // 1. API 200 + strip Access-Control-* & Set-Cookie*
  let apiInit = null;
  await withMockFetch(
    async (_u, init) => {
      apiInit = init;
      return new Response('[{"id":1}]', {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "https://wrong.example",
          "Access-Control-Allow-Credentials": "true",
          "Set-Cookie": "secret=1; HttpOnly",
          "Set-Cookie2": "old=2",
        },
      });
    },
    async () => {
      const res = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://danbooru.donmai.us/posts.json")),
        {}
      );
      assert.equal(res.status, 200);
      assert.deepEqual(apiInit.cf, {
        cacheEverything: true,
        cacheTtlByStatus: { "200-299": 300, "300-599": 0 },
      });
      assert.equal(res.headers.get("Cache-Control"), "public, max-age=300");
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
      assert.equal(res.headers.get("Access-Control-Allow-Credentials"), null);
      assert.equal(res.headers.get("Set-Cookie"), null);
      assert.equal(res.headers.get("Set-Cookie2"), null);
    }
  );

  // 2. CDN 200 -> 86400 cache TTL, and upstream 500 -> Cache-Control: no-store
  let cdnInit = null;
  await withMockFetch(
    async (_u, init) => {
      cdnInit = init;
      return new Response("server err", {
        status: 500,
        headers: { "Cache-Control": "public, max-age=9999" },
      });
    },
    async () => {
      const res = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://cdn.donmai.us/data/abc.webp")),
        {}
      );
      assert.equal(res.status, 500);
      assert.deepEqual(cdnInit.cf, {
        cacheEverything: true,
        cacheTtlByStatus: { "200-299": 86400, "300-599": 0 },
      });
      assert.equal(res.headers.get("Cache-Control"), "no-store");
    }
  );

  // 3. HEAD request -> null body; upstream 204 -> null body
  await withMockFetch(
    async () => new Response(null, { status: 204 }),
    async () => {
      const res204 = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://cdn.donmai.us/data/abc.webp")),
        {}
      );
      assert.equal(res204.status, 204);
      assert.equal(res204.body, null);
    }
  );

  await withMockFetch(
    async () => new Response("ignored", { status: 200 }),
    async () => {
      const resHead = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://cdn.donmai.us/data/abc.webp"), { method: "HEAD" }),
        {}
      );
      assert.equal(resHead.status, 200);
      assert.equal(resHead.body, null);
    }
  );
});

test("Upstream network/timeout exception returns CORS-equipped 502", async () => {
  await withMockFetch(
    async () => {
      throw new Error("ECONNRESET");
    },
    async () => {
      const res = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://danbooru.donmai.us/posts.json")),
        {}
      );
      assert.equal(res.status, 502);
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
      assert.equal(res.headers.get("Cache-Control"), "no-store");
      const json = await res.json();
      assert.match(json.error, /Upstream fetch failed/i);
      assert.match(json.detail, /ECONNRESET/);
    }
  );

  await withMockFetch(
    async () => {
      const err = new Error("Timed out");
      err.name = "TimeoutError";
      throw err;
    },
    async () => {
      const res = await worker.fetch(
        makeReq("/?url=" + encodeURIComponent("https://danbooru.donmai.us/posts.json")),
        {}
      );
      assert.equal(res.status, 502);
      assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
      const json = await res.json();
      assert.match(json.error, /timed out/i);
    }
  );
});

test("/zbp204 returns genuine 204 No Content with Origin allowlist and delay clamping", async () => {
  const okRes = await worker.fetch(
    makeReq("/zbp204?l=L1&c=0&slot=2&d=10", { origin: "https://alice.github.io" }),
    { ALLOWED_ORIGINS: "https://alice.github.io" }
  );
  assert.equal(okRes.status, 204);
  assert.equal(okRes.body, null);
  assert.equal(okRes.headers.get("Access-Control-Allow-Origin"), "https://alice.github.io");
  assert.equal(okRes.headers.get("X-ZBP-204"), "live-edge");
  assert.equal(okRes.headers.get("X-ZBP-Delay-Ms"), "10");
  assert.equal(okRes.headers.get("Cache-Control"), "no-store");

  const blocked = await worker.fetch(makeReq("/zbp204?d=10"), {
    ALLOWED_ORIGINS: "https://alice.github.io",
  });
  assert.equal(blocked.status, 403);
});
