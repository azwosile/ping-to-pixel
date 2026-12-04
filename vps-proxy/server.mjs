/**
 * Ping2Pixel / ZBP-204 Self-Hosted VPS Danbooru CORS Proxy (Node.js 20+, zero dependencies)
 *
 * Reuses cloudflare-worker/worker.js as the single source of truth for:
 * - Origin allowlist (ALLOWED_ORIGINS)
 * - Strict danbooru.donmai.us & cdn.donmai.us path allowlists
 * - Redirect/port/credential rejection, 15s upstream timeout, header sanitization
 *
 * Adds VPS-specific protections:
 * - Loopback default binding (HOST=127.0.0.1, PORT=8787) for reverse-proxying via Caddy/Nginx
 * - Per-IP sliding-window rate limiting for ?url= proxy requests (RATE_LIMIT_PER_MIN=120)
 * - Bounded in-memory LRU cache for 200 GET responses (CACHE_MAX_MB=64)
 */

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../cloudflare-worker/worker.js";

const HOP_BY_HOP_AND_ENCODING_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-encoding",
  "content-length",
]);

const MAX_SINGLE_CACHE_BYTES = 8 * 1024 * 1024; // 8 MiB per entry cap

function parseAllowedOriginsSet(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const set = new Set(text.split(",").map((s) => s.trim()).filter(Boolean));
  return set.size > 0 ? set : null;
}

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function extractClientIp(req, trustProxy) {
  const remote = req.socket?.remoteAddress || "unknown";
  if (trustProxy && isLoopbackAddress(remote)) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
    const xReal = req.headers["x-real-ip"];
    if (typeof xReal === "string" && xReal.trim()) return xReal.trim();
  }
  return remote;
}

function buildErrorCorsHeaders(origin, allowedSet) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
    "Cache-Control": "no-store",
  };
  if (!allowedSet) {
    headers["Access-Control-Allow-Origin"] = "*";
  } else if (origin && allowedSet.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function parseMaxAgeSeconds(cacheControl) {
  if (!cacheControl) return 0;
  const lower = cacheControl.toLowerCase();
  if (lower.includes("no-store") || lower.includes("private")) return 0;
  const m = /max-age=(\d+)/i.exec(cacheControl);
  return m ? Number(m[1]) : 0;
}

export function createProxyHandler(options = {}) {
  const allowedOriginsRaw = options.allowedOrigins ?? process.env.ALLOWED_ORIGINS ?? "";
  const allowedSet = parseAllowedOriginsSet(allowedOriginsRaw);
  const trustProxy = options.trustProxy ?? (process.env.TRUST_PROXY !== "0");
  const rateLimitPerMin = Number.isFinite(options.rateLimitPerMin)
    ? options.rateLimitPerMin
    : Number(process.env.RATE_LIMIT_PER_MIN ?? 120);
  const cacheMaxBytes = Math.max(
    0,
    Math.floor(
      (Number.isFinite(options.cacheMaxMb)
        ? options.cacheMaxMb
        : Number(process.env.CACHE_MAX_MB ?? 64)) *
        1024 *
        1024
    )
  );
  const nowFn = options.now || (() => Date.now());
  const workerFetch = options.workerFetch || ((req, env) => worker.fetch(req, env));

  // Sliding-window rate limit maps: ip -> number[] timestamps (ms)
  const hitsByIp = new Map();
  const zbp204HitsByIp = new Map();
  const zbp204LimitPerMin = Number.isFinite(options.zbp204LimitPerMin)
    ? options.zbp204LimitPerMin
    : Number(process.env.ZBP204_LIMIT_PER_MIN ?? 600);
  // Bounded LRU cache: targetUrl -> { status, headers: Array<[string,string]>, body: Buffer, expiresAt: number }
  const cache = new Map();
  let cacheBytes = 0;

  function checkBucketRateLimit(map, ip, limit) {
    if (!(limit > 0)) return { ok: true, retryAfter: 0 };
    const now = nowFn();
    const cutoff = now - 60_000;
    const arr = map.get(ip) || [];
    const recent = arr.filter((t) => t > cutoff);
    if (recent.length >= limit) {
      map.set(ip, recent);
      const retryAfter = Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000));
      return { ok: false, retryAfter };
    }
    recent.push(now);
    map.set(ip, recent);
    if (map.size > 4096) {
      for (const [k, list] of map) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) map.delete(k);
      }
    }
    return { ok: true, retryAfter: 0 };
  }

  function cacheGet(key) {
    if (cacheMaxBytes <= 0) return null;
    const entry = cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowFn()) {
      cache.delete(key);
      cacheBytes -= entry.body.length;
      return null;
    }
    // Refresh LRU order
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }

  function cacheSet(key, entry) {
    if (cacheMaxBytes <= 0) return;
    if (entry.body.length > MAX_SINGLE_CACHE_BYTES || entry.body.length > cacheMaxBytes) return;
    const prev = cache.get(key);
    if (prev) {
      cache.delete(key);
      cacheBytes -= prev.body.length;
    }
    while (cacheBytes + entry.body.length > cacheMaxBytes && cache.size > 0) {
      const oldestKey = cache.keys().next().value;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      cacheBytes -= oldest.body.length;
    }
    cache.set(key, entry);
    cacheBytes += entry.body.length;
  }

  return async function handleRequest(req, res) {
    const method = (req.method || "GET").toUpperCase();
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const targetParam = reqUrl.searchParams.get("url");
    const isZbp204 = reqUrl.pathname === "/zbp204";

    // Apply per-IP rate limiting on proxy requests (?url=...) and /zbp204 probes
    if ((targetParam || isZbp204) && method !== "OPTIONS") {
      const ip = extractClientIp(req, trustProxy);
      const rl = isZbp204
        ? checkBucketRateLimit(zbp204HitsByIp, ip, zbp204LimitPerMin)
        : checkBucketRateLimit(hitsByIp, ip, rateLimitPerMin);
      if (!rl.ok) {
        const headers = {
          "Content-Type": "application/json; charset=utf-8",
          "Retry-After": String(rl.retryAfter),
          ...buildErrorCorsHeaders(origin, allowedSet),
        };
        const payload = method === "HEAD" ? null : Buffer.from(JSON.stringify({ error: "Rate limit exceeded" }));
        if (payload) headers["Content-Length"] = String(payload.length);
        res.writeHead(429, headers);
        res.end(payload || undefined);
        return;
      }
    }

    // Check cache hit on GET ?url=... AFTER enforcing Origin allowlist
    if (method === "GET" && targetParam && cacheMaxBytes > 0) {
      const originAllowed = !allowedSet || Boolean(origin && allowedSet.has(origin));
      if (originAllowed) {
        const hit = cacheGet(targetParam);
        if (hit) {
          const outHeaders = Object.fromEntries(hit.headers);
          Object.assign(outHeaders, buildErrorCorsHeaders(origin, allowedSet));
          // Restore cache-control from cached entry (buildErrorCorsHeaders sets no-store)
          const cachedCc = hit.headers.find(([k]) => k === "cache-control");
          if (cachedCc) outHeaders["Cache-Control"] = cachedCc[1];
          delete outHeaders["cache-control"];
          outHeaders["Content-Length"] = String(hit.body.length);
          outHeaders["X-Proxy-Cache"] = "HIT";
          res.writeHead(hit.status, outHeaders);
          res.end(hit.body);
          return;
        }
      }
    }

    const webHeaders = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) webHeaders.append(k, item);
      } else {
        webHeaders.set(k, v);
      }
    }

    const webReq = new Request(reqUrl.toString(), {
      method,
      headers: webHeaders,
    });

    const webRes = await workerFetch(webReq, { ALLOWED_ORIGINS: allowedOriginsRaw });
    const isNullBody = method === "HEAD" || webRes.status === 204 || webRes.status === 304;
    const bodyBuf = isNullBody ? null : Buffer.from(await webRes.arrayBuffer());

    const outHeaders = {};
    const sanitizedForCache = [];
    for (const [k, v] of webRes.headers.entries()) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_AND_ENCODING_HEADERS.has(lower)) continue;
      outHeaders[k] = v;
      if (!lower.startsWith("access-control-") && lower !== "vary") {
        sanitizedForCache.push([lower, v]);
      }
    }

    if (bodyBuf) {
      outHeaders["Content-Length"] = String(bodyBuf.length);
    }

    if (method === "GET" && targetParam && webRes.status === 200 && bodyBuf) {
      const maxAge = parseMaxAgeSeconds(webRes.headers.get("Cache-Control"));
      if (maxAge > 0) {
        cacheSet(targetParam, {
          status: webRes.status,
          headers: sanitizedForCache,
          body: bodyBuf,
          expiresAt: nowFn() + maxAge * 1000,
        });
        outHeaders["X-Proxy-Cache"] = "MISS";
      }
    }

    res.writeHead(webRes.status, outHeaders);
    res.end(bodyBuf || undefined);
  };
}

export function createProxyServer(options = {}) {
  return http.createServer(createProxyHandler(options));
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 8787);
  const server = createProxyServer();
  server.listen(port, host, () => {
    const origins = (process.env.ALLOWED_ORIGINS || "*").trim() || "*";
    console.log(`[Ping2Pixel VPS Proxy] listening on http://${host}:${port} (ALLOWED_ORIGINS=${origins})`);
  });
}
