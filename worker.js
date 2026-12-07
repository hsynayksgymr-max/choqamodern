import { onRequest as handleApi } from "./functions/api/[[path]].js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // All dynamic endpoints are handled by the existing API router.
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const path = url.pathname.replace(/^\/api\/?/, "");
      return handleApi({
        request,
        env,
        params: { path }
      });
    }

    // Static HTML, CSS, JS and image assets are served by Workers Static Assets.
    return env.ASSETS.fetch(request);
  }
};
