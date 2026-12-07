const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });

const allowed = new Set(["new", "confirmed", "printing", "shipped", "completed", "cancelled"]);

function requireAccess(request) {
  // Protect /api/admin/* with a Cloudflare Access self-hosted application.
  // Access must be configured to validate the identity before this function runs.
  return Boolean(request.headers.get("cf-access-jwt-assertion"));
}

export async function onRequestGet({ request, env }) {
  if (!requireAccess(request)) return json({ error: "دسترسی غیرمجاز" }, 401);
  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 200);
  let result;
  if (status && allowed.has(status)) {
    result = await env.DB.prepare(
      "SELECT * FROM orders WHERE status = ? ORDER BY created_at DESC LIMIT ?"
    ).bind(status, limit).all();
  } else {
    result = await env.DB.prepare(
      "SELECT * FROM orders ORDER BY created_at DESC LIMIT ?"
    ).bind(limit).all();
  }
  return json({ orders: (result.results || []).map(row => ({
    ...row,
    product: safeJson(row.product_json)
  })) });
}

export async function onRequestPatch({ request, env }) {
  if (!requireAccess(request)) return json({ error: "دسترسی غیرمجاز" }, 401);
  let body;
  try { body = await request.json(); }
  catch { return json({ error: "درخواست نامعتبر است." }, 400); }
  const id = typeof body?.id === "string" ? body.id.slice(0, 64) : "";
  const status = body?.status;
  if (!id || !allowed.has(status)) return json({ error: "شناسه یا وضعیت نامعتبر است." }, 400);
  const result = await env.DB.prepare(
    "UPDATE orders SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
  ).bind(status, id).run();
  if (!result.meta?.changes) return json({ error: "سفارشی با این شناسه پیدا نشد." }, 404);
  return json({ ok: true });
}

function safeJson(value) {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}
