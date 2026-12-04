/**
 * ZBP-204 Danbooru CORS Image & API Proxy (Cloudflare Worker)
 * Strictly allowlists danbooru.donmai.us and cdn.donmai.us paths to prevent open-proxy abuse.
 *
 * Optional: Set ALLOWED_ORIGINS env var (comma-separated, e.g. "https://yourname.github.io,http://localhost:8080")
 * in Cloudflare Workers Settings -> Variables to lock proxy usage to your own site.
 */

const ALLOWED_HOSTS = new Set([
  "danbooru.donmai.us",
  "cdn.donmai.us",
]);

const DANBOORU_PATH_RE = /^\/posts(?:\.json|\/\d+\.json)$/;
const CDN_PATH_PREFIXES = ["/data/", "/original/", "/sample/"];
const UPSTREAM_TIMEOUT_MS = 15000;

function parseAllowedOrigins(env) {
  const rawList = (env && env.ALLOWED_ORIGINS ? String(env.ALLOWED_ORIGINS) : "").trim();
  if (!rawList) return null;
  const set = new Set(rawList.split(",").map((s) => s.trim()).filter(Boolean));
  return set.size > 0 ? set : null;
}

function buildCorsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowedOrigins = parseAllowedOrigins(env);
  let allowOrigin = "*";
  let originAllowed = true;

  if (allowedOrigins) {
    originAllowed = Boolean(origin && allowedOrigins.has(origin));
    allowOrigin = originAllowed ? origin : "";
  }

  const headers = {
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
  if (allowOrigin) {
    headers["Access-Control-Allow-Origin"] = allowOrigin;
  }

  return {
    headers,
    hasAllowlist: Boolean(allowedOrigins),
    hasOrigin: Boolean(origin),
    originAllowed,
  };
}

function jsonResponse(payload, status, corsHeaders, method = "GET") {
  const body = method === "HEAD" || status === 204 || status === 304
    ? null
    : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders,
    },
  });
}

function isAllowedPathForHost(hostname, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes("\\") || /(?:^|\/)\.\.(?:\/|$)/.test(decoded)) {
    return false;
  }
  if (hostname === "danbooru.donmai.us") {
    return DANBOORU_PATH_RE.test(pathname);
  }
  if (hostname === "cdn.donmai.us") {
    return CDN_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  }
  return false;
}

export default {
  async fetch(request, env) {
    const { headers: cors, hasAllowlist, hasOrigin, originAllowed } = buildCorsHeaders(request, env);

    // Reject explicit disallowed Origin headers early
    if (hasAllowlist && hasOrigin && !originAllowed) {
      return jsonResponse({ error: "Origin not allowed" }, 403, cors, request.method);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ error: "Method Not Allowed" }, 405, cors, request.method);
    }

    const reqUrl = new URL(request.url);

    // Real HTTP 204 No Content timing-modulation endpoint for F12 Network inspection
    if (reqUrl.pathname === "/zbp204") {
      if (hasAllowlist && !originAllowed) {
        return jsonResponse({ error: "Origin not allowed" }, 403, cors, request.method);
      }
      const rawDelay = Number(reqUrl.searchParams.get("d") || "0");
      const delayMs = Number.isFinite(rawDelay) ? Math.max(0, Math.min(400, Math.round(rawDelay))) : 0;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      return new Response(null, {
        status: 204,
        statusText: "No Content",
        headers: {
          ...cors,
          "Cache-Control": "no-store",
          "X-ZBP-204": "live-edge",
          "X-ZBP-Delay-Ms": String(delayMs),
        },
      });
    }

    const targetParam = reqUrl.searchParams.get("url");

    // Check ?url= before requiring non-empty Origin so root healthcheck works without Origin
    if (!targetParam) {
      return jsonResponse(
        { ok: true, usage: "?url=https://danbooru.donmai.us/posts.json?..." },
        200,
        cors,
        request.method
      );
    }

    // Q3A: When ALLOWED_ORIGINS is configured, any proxy request (?url=...) must carry an allowed Origin
    if (hasAllowlist && !originAllowed) {
      return jsonResponse({ error: "Origin not allowed" }, 403, cors, request.method);
    }

    let targetUrl;
    try {
      targetUrl = new URL(targetParam);
    } catch {
      return jsonResponse({ error: "Invalid URL" }, 400, cors, request.method);
    }

    if (targetUrl.protocol !== "https:") {
      return jsonResponse({ error: "Only https URLs are allowed" }, 403, cors, request.method);
    }
    if (targetUrl.port) {
      return jsonResponse({ error: "Custom ports are not allowed" }, 403, cors, request.method);
    }
    if (targetUrl.username || targetUrl.password) {
      return jsonResponse({ error: "URL credentials are not allowed" }, 403, cors, request.method);
    }
    if (!ALLOWED_HOSTS.has(targetUrl.hostname)) {
      return jsonResponse({ error: "Host not allowed" }, 403, cors, request.method);
    }
    if (!isAllowedPathForHost(targetUrl.hostname, targetUrl.pathname)) {
      return jsonResponse({ error: "Path not allowed" }, 403, cors, request.method);
    }

    const isCdn = targetUrl.hostname === "cdn.donmai.us";
    const cacheTtl = isCdn ? 86400 : 300;

    let upstream;
    try {
      upstream = await fetch(targetUrl.toString(), {
        method: request.method,
        headers: {
          "User-Agent": "ZBP204-CloudflareWorker/2.0 (Educational Timing-Modulation Project)",
          "Accept": request.headers.get("Accept") || "*/*",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        cf: {
          cacheEverything: true,
          cacheTtlByStatus: {
            "200-299": cacheTtl,
            "300-599": 0,
          },
        },
      });
    } catch (err) {
      const isTimeout = err && (err.name === "TimeoutError" || err.name === "AbortError");
      return jsonResponse(
        {
          error: isTimeout ? "Upstream request timed out" : "Upstream fetch failed",
          detail: err && err.message ? err.message : String(err),
        },
        502,
        cors,
        request.method
      );
    }

    if (upstream.type === "opaqueredirect" || (upstream.status >= 300 && upstream.status < 400)) {
      try {
        await upstream.body?.cancel?.();
      } catch {}
      return jsonResponse(
        { error: "Upstream redirect rejected", status: upstream.status },
        502,
        cors,
        request.method
      );
    }

    const headers = new Headers(upstream.headers);
    for (const key of [...headers.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith("access-control-") || lower.startsWith("set-cookie")) {
        headers.delete(key);
      }
    }
    for (const [k, v] of Object.entries(cors)) {
      headers.set(k, v);
    }

    if (upstream.ok) {
      headers.set("Cache-Control", isCdn ? "public, max-age=86400" : "public, max-age=300");
    } else {
      headers.set("Cache-Control", "no-store");
    }

    const isNullBody =
      request.method === "HEAD" ||
      upstream.status === 204 ||
      upstream.status === 304;

    return new Response(isNullBody ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
};
