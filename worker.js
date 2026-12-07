import { onRequest as handleApi } from "./functions/api/[[path]].js";

const PRIVATE_PANEL_PATH = "/qcm-console-74d9b21c.html";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Admin UI is intentionally not exposed at the obvious /admin.html path.
    if (url.pathname === "/admin.html") {
      return new Response("Not Found", { status: 404 });
    }

    // Secret-looking URL is only an extra layer of obscurity; the API still requires a login session.
    if (url.pathname === PRIVATE_PANEL_PATH) {
      const target = new URL("/admin.html", url);
      const response = await env.ASSETS.fetch(new Request(target.toString(), request));
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      return new Response(response.body, { status: response.status, headers });
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const path = url.pathname.replace(/^\/api\/?/, "");
      return handleApi({ request, env, params: { path } });
    }

    return env.ASSETS.fetch(request);
  }
};
