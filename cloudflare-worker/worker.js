/**
 * ZBP-204 Danbooru CORS Image & API Proxy (Cloudflare Worker)
 * Strictly allowlists danbooru.donmai.us and cdn.donmai.us to prevent open-proxy abuse.
 *
 * Deploy:
 * 1. Open https://dash.cloudflare.com -> Workers & Pages -> Create Worker
 * 2. Paste this file into the editor and click Deploy
 * 3. Copy your Worker URL (e.g. https://zbp-proxy.yourname.workers.dev) into index.html
 */

const ALLOWED_HOSTS = new Set([
  "danbooru.donmai.us",
  "cdn.donmai.us",
]);

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: corsHeaders() });
    }

    const reqUrl = new URL(request.url);
    const targetParam = reqUrl.searchParams.get("url");
    if (!targetParam) {
      return new Response(
        JSON.stringify({ ok: true, usage: "?url=https://danbooru.donmai.us/posts.json?..." }),
        { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders() } }
      );
    }

    let targetUrl;
    try {
      targetUrl = new URL(targetParam);
    } catch {
      return new Response("Invalid URL", { status: 400, headers: corsHeaders() });
    }

    if (targetUrl.protocol !== "https:" || !ALLOWED_HOSTS.has(targetUrl.hostname)) {
      return new Response("Host not allowed", { status: 403, headers: corsHeaders() });
    }

    const upstream = await fetch(targetUrl.toString(), {
      method: request.method,
      headers: {
        "User-Agent": "ZBP204-CloudflareWorker/1.0 (Educational Timing-Modulation Project)",
        "Accept": request.headers.get("Accept") || "*/*",
      },
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });

    const headers = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(corsHeaders())) {
      headers.set(k, v);
    }
    headers.delete("Set-Cookie");
    if (targetUrl.hostname === "cdn.donmai.us") {
      headers.set("Cache-Control", "public, max-age=86400");
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
};
