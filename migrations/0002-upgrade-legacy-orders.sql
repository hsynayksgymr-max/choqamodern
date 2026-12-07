-- Run only if the earlier, legacy schema.sql has already been applied to D1.
ALTER TABLE orders RENAME TO orders_legacy;

CREATE TABLE orders (
 id TEXT PRIMARY KEY, tracking_code TEXT NOT NULL UNIQUE,
 customer_name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT, address TEXT NOT NULL,
 postal_code TEXT, notes TEXT, product_json TEXT NOT NULL, pricing_json TEXT NOT NULL,
 quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100),
 subtotal INTEGER NOT NULL CHECK(subtotal>=0), discount_amount INTEGER NOT NULL DEFAULT 0 CHECK(discount_amount>=0),
 total_price INTEGER NOT NULL CHECK(total_price>=0), coupon_code TEXT,
 status TEXT NOT NULL DEFAULT 'awaiting_payment_info' CHECK(status IN ('awaiting_payment_info','awaiting_payment','printing','shipped','delivered','cancelled')),
 payment_deadline TEXT, cancellation_reason TEXT, admin_note TEXT,
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO orders(id,tracking_code,customer_name,phone,email,address,postal_code,notes,product_json,pricing_json,quantity,subtotal,discount_amount,total_price,status,created_at,updated_at)
SELECT id,'CHQ-'||upper(substr(hex(randomblob(12)),1,8)),customer_name,phone,email,address,postal_code,notes,product_json,'{}',quantity,total_price,0,total_price,
 CASE status WHEN 'new' THEN 'awaiting_payment_info' WHEN 'confirmed' THEN 'awaiting_payment' WHEN 'completed' THEN 'delivered' ELSE status END,
 created_at,updated_at
FROM orders_legacy;

DROP TABLE orders_legacy;
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
