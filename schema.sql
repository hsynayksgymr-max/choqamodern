CREATE TABLE IF NOT EXISTS orders (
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
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE TABLE IF NOT EXISTS order_assets (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
 asset_type TEXT NOT NULL, asset_name TEXT NOT NULL, object_key TEXT, source_url TEXT,
 content_type TEXT, size_bytes INTEGER NOT NULL DEFAULT 0, metadata_json TEXT,
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_assets_order ON order_assets(order_id);
CREATE TABLE IF NOT EXISTS order_status_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
 status TEXT NOT NULL, note TEXT, changed_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_history_order ON order_status_history(order_id,changed_at);
CREATE TABLE IF NOT EXISTS coupons (
 code TEXT PRIMARY KEY, discount_type TEXT NOT NULL CHECK(discount_type IN ('percent','fixed')),
 discount_value INTEGER NOT NULL CHECK(discount_value>0), min_order INTEGER NOT NULL DEFAULT 0,
 max_discount INTEGER, max_uses INTEGER, used_count INTEGER NOT NULL DEFAULT 0,
 per_customer_limit INTEGER NOT NULL DEFAULT 1, starts_at TEXT, expires_at TEXT,
 active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS coupon_uses (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL REFERENCES coupons(code),
 order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, phone_hash TEXT NOT NULL,
 used_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_coupon_customer ON coupon_uses(code,phone_hash);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
INSERT OR IGNORE INTO settings(key,value_json) VALUES
 ('maintenance','{"enabled":false,"message":"فروشگاه موقتاً در حال به‌روزرسانی است. به‌زودی برمی‌گردیم."}'),
 ('pricing','{"base":1797000,"discount":300000,"sizeExtra":{"S":0,"M":0,"L":0,"XL":75000,"XXL":150000,"3XL":225000,"4XL":300000},"colorExtra":{"white":0,"mocha":0,"black":0,"green":0,"red":0,"navy":0,"brown":0},"fabricExtra":{"cotton":0},"printExtra":{"front":0,"back":0,"both":250000,"side":150000},"extraArtwork":100000,"shipping":0}'),
 ('store_profile','{"title":"چوقامدرن","bank_instructions":"اطلاعات پرداخت پس از ثبت سفارش توسط مدیر ارسال می‌شود.","working_hours":"09:00-18:00","working_days":["sat","sun","mon","tue","wed","thu"]}');
CREATE TABLE IF NOT EXISTS presence(visitor_id TEXT PRIMARY KEY,last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT,details_json TEXT,created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS backup_runs(token TEXT PRIMARY KEY,statuses_json TEXT NOT NULL,order_ids_json TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),used INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS order_asset_chunks (
 asset_id INTEGER NOT NULL REFERENCES order_assets(id) ON DELETE CASCADE,
 chunk_index INTEGER NOT NULL,
 chunk_data BLOB NOT NULL,
 PRIMARY KEY(asset_id,chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_asset_chunks_asset ON order_asset_chunks(asset_id,chunk_index);

CREATE TABLE IF NOT EXISTS admin_login_attempts (
 ip_hash TEXT PRIMARY KEY,
 attempts INTEGER NOT NULL DEFAULT 0,
 locked_until INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS admin_sessions (
 token_hash TEXT PRIMARY KEY,
 expires_at INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS public_order_rate_limits (
 ip_hash TEXT PRIMARY KEY,
 window_start INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0
);
