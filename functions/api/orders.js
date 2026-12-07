const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });

const clean = (value, max = 500) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "سرویس سفارش موقتاً آماده نیست." }, 503);

  let body;
  try { body = await request.json(); }
  catch { return json({ error: "درخواست نامعتبر است." }, 400); }

  const customer = body?.customer ?? {};
  const product = body?.product ?? {};
  const name = clean(customer.name, 120);
  const phone = clean(customer.phone, 32);
  const address = clean(customer.address, 1000);
  const quantity = Number(body?.quantity);
  const total = Number(body?.totalPrice);

  if (name.length < 3 || phone.length < 8 || address.length < 8)
    return json({ error: "نام، شماره تماس و آدرس معتبر الزامی است." }, 400);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100)
    return json({ error: "تعداد سفارش معتبر نیست." }, 400);
  if (!Number.isSafeInteger(total) || total < 0 || total > 1000000000)
    return json({ error: "مبلغ سفارش معتبر نیست." }, 400);

  const id = crypto.randomUUID();
  const productJson = JSON.stringify({
    color: clean(product.color, 40),
    size: clean(product.size, 12),
    fabric: clean(product.fabric, 40),
    printPlace: clean(product.printPlace, 40),
    design: Array.isArray(product.design) ? product.design.slice(0, 15) : []
  });

  await env.DB.prepare(`
    INSERT INTO orders
      (id, customer_name, phone, email, address, postal_code, notes,
       product_json, quantity, total_price)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id, name, phone, clean(customer.email, 160), address,
    clean(customer.postalCode, 20), clean(customer.notes, 1500),
    productJson, quantity, total
  ).run();

  return json({ ok: true, orderId: id, message: "سفارش شما ثبت شد." }, 201);
}
