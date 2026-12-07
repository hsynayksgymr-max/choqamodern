import { onRequest as handleApi } from "./functions/api/[[path]].js";

const PRIVATE_PANEL_PATH = "/qcm-console-74d9b21c.html";

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Content-Security-Policy", "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  headers.set("Strict-Transport-Security", "max-age=31536000");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // The old obvious path is never served.
    if (url.pathname === "/admin.html") {
      return withSecurityHeaders(new Response("Not Found", { status: 404 }));
    }

    // This URL is deliberately obscure, but every admin API still requires a valid session.
    if (url.pathname === PRIVATE_PANEL_PATH) {
      const target = new URL("/admin.html", url);
      const response = await env.ASSETS.fetch(new Request(target.toString(), request));
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      return withSecurityHeaders(new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const path = url.pathname.replace(/^\/api\/?/, "");
      const response = await handleApi({ request, env, params: { path } });
      return withSecurityHeaders(response);
    }

    return withSecurityHeaders(await env.ASSETS.fetch(request));
  }
};
