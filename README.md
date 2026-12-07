# ChoqaModern — Cloudflare Workers + D1

فروشگاه سفارشی‌سازی تی‌شرت چوقامدرن. این شاخه نسخه توسعه برای Worker موجود با نام `choqamodern` است و تا تنظیم Access و تست سفارش واقعی آماده انتشار عمومی نیست.

## معماری
- Cloudflare Workers Static Assets: فروشگاه، پنل و صفحه پیگیری در پوشه `public/`.
- Worker entry point (`worker.js`): API سفارش، پیگیری، آمار آنلاین، کد تخفیف و مدیریت از مسیر `functions/api/[[path]].js`.
- D1: سفارش‌ها، وضعیت‌ها، سوابق، تخفیف‌ها و تنظیمات.
- D1: فایل‌های اصلی سفارش (PNG/JPEG/WebP بدون فشرده‌سازی مجدد) به‌صورت قطعات BLOB در `order_asset_chunks` ذخیره می‌شوند؛ به R2 یا کارت بانکی نیاز نیست.
- Cloudflare Access: حفاظت از `/admin.html` و `/api/admin/*`.

## راه‌اندازی
1. اگر D1 را هنوز نساخته‌ای، یک D1 database با نام `choqamodern-orders` بساز و فایل `schema.sql` را یک‌بار اجرا کن. اگر schema قدیمی قبلاً روی D1 اجرا شده، ابتدا `migrations/0002-upgrade-legacy-orders.sql` را اجرا کن و سپس بقیه جدول‌ها را از `schema.sql` بساز.
2. شناسه واقعی D1 را در `wrangler.toml` جایگزین `REPLACE_WITH_D1_DATABASE_ID` کن و binding با نام `DB` در فایل Wrangler تعریف شده است.
3. Worker موجود با نام `choqamodern` را از Settings > Builds به GitHub متصل کن. Branch را `feat/commerce-admin-v1` بگذار، build command را خالی بگذار و deploy command را `npx wrangler deploy` تنظیم کن.
5. در Cloudflare Access دو مسیر `/admin.html` و `/api/admin/*` را با سیاستی که فقط حساب مدیر را مجاز می‌کند محافظت کن.
6. در Worker > Settings > Variables and Secrets، مقدار `ACCESS_TEAM_DOMAIN` (دامنه تیم بدون https) و `ACCESS_AUD` (Audience Tag برنامه Access) را تنظیم کن.
7. مسیرهای عمومی `/api/orders`, `/api/presence`, `/api/track`, `/api/coupons/validate`, `/api/storefront` و `/api/image-proxy` باید عمومی بمانند؛ فقط مدیریت را Access-protect کن.
8. قبل از انتشار، قیمت‌های واقعی را در پنل وارد کن و ثبت سفارش، کد تخفیف، تغییر وضعیت، پیگیری، بکاپ و پاک‌سازی را آزمایش کن.

## قیمت‌ها
مقادیر اولیه همان تعرفه‌های آزمایشی فایل قبلی‌اند و قیمت واقعی تأییدشده نیستند. مدیر باید قیمت پایه، تخفیف عمومی، اضافه‌قیمت سایز/رنگ، چاپ، طرح اضافه و ارسال را در پنل اصلاح کند. سرور مبلغ را مستقل از مرورگر محاسبه می‌کند.

## سفارش و پرداخت
وضعیت‌ها: `awaiting_payment_info`، `awaiting_payment`، `printing`، `shipped`، `delivered` و `cancelled`. پرداخت آنلاین وجود ندارد؛ مدیر پس از ارسال اطلاعات بانکی، وضعیت را تغییر می‌دهد و پس از تأیید دستی واریز، سفارش را وارد مرحله چاپ می‌کند. لغو فعلاً دستی است؛ دلیل لغو در پیگیری نمایش داده می‌شود.

## آرشیو طراحی
برای هر سفارش، تصاویر نهایی سه زاویه، تصاویر پایه هر سه زاویه، فایل خام هر برچسب و مختصات/اندازه/چرخش هر برچسب ذخیره می‌شود. میزبان فعلی تصاویر از طریق image proxy محدود به دامنه `s6.uupload.ir` بارگیری می‌شود.

## بکاپ و پاک‌سازی
بکاپ JSON شامل سفارش‌ها، تاریخچه وضعیت، فایل‌های اصلی ذخیره‌شده در D1 به‌صورت Base64، تنظیمات، کدهای تخفیف، مصرف کدها و گزارش مدیران است. برای جلوگیری از حذف سفارش‌های جدید، توکن بکاپ فقط شناسه‌های موجود در همان بکاپ را هدف می‌گیرد و پس از ۷ روز منقضی می‌شود. فایل حاوی اطلاعات شخصی است؛ روی فلش و یک محل دوم نگهداری شود. بکاپ تصویری به ۳۰ مگابایت فایل خام در هر نوبت محدود است؛ اگر چند سفارش از این مقدار بیشتر شدند، بر اساس وضعیت آن‌ها جداگانه بکاپ بگیر.

## محدودیت‌ها
- شمارنده آنلاین تقریبی است: heartbeat هر ۳۰ ثانیه و حذف حضورهای قدیمی‌تر از ۹۰ ثانیه.
- فایل‌های اصلی PNG/JPEG/WebP بدون فشرده‌سازی مجدد نگهداری می‌شوند؛ سقف هر فایل ۱۲ مگابایت و سقف فایل‌های هر سفارش و هر نوبت بکاپ ۳۰ مگابایت است. برای رعایت سقف ۲ مگابایتی هر ردیف D1، فایل‌ها به قطعات ۹۰۰ کیلوبایتی تقسیم می‌شوند؛ بایت‌های فایل در این فرایند تغییر نمی‌کنند.
- برای ساخت تصویر نهایی، تصاویر خارجی از proxy مجاز عبور می‌کنند؛ سه زاویه باید در تست واقعی بررسی شوند.
- پاک‌سازی دائمی است و فقط بعد از دانلود و بررسی فایل بکاپ انجام شود.


## ذخیره فایل بدون R2
فایل‌های اصلی برچسب‌ها و سه تصویر نهایی تی‌شرت در D1 به‌صورت BLOB chunk ذخیره می‌شوند. هیچ فشرده‌سازی یا تبدیل مجدد روی فایل خام برچسب اجرا نمی‌شود. سقف D1 رایگان ۵۰۰ مگابایت برای هر دیتابیس است و سقف حساب ۵ گیگابایت؛ چون حجم عکس‌ها سریع‌تر از متن رشد می‌کند، توصیه عملی همین بکاپ و پاک‌سازی سه‌روزه است. سقف BLOB/ردیف D1 دو میلیون بایت است؛ به همین دلیل قطعات ۹۰۰ کیلوبایتی استفاده می‌شود.


## استقرار روی Worker موجود
- Worker name در Dashboard و مقدار `name` در `wrangler.toml` هر دو باید دقیقاً `choqamodern` باشند.
- فایل‌های قابل‌مشاهده داخل `public/` قرار می‌گیرند؛ `worker.js` درخواست‌های `/api/*` را به API router می‌فرستد.
- در Workers Builds، ریشه مخزن را انتخاب کن، Build command خالی و Deploy command برابر `npx wrangler deploy` باشد.
- شاخه متصل برای استقرار اولیه `feat/commerce-admin-v1` است. پیش از تغییر Production branch، نسخه را در Preview بررسی کن.


## Worker Previews
- Production branch remains `main`; feature work deploys as Worker Preview from `feat/commerce-admin-v1`.
- Preview currently binds to the same D1 database ID as Production because a second free test database was not created. Do not accept real customer orders while testing. Remove test orders after verification or create an isolated D1 database before public launch.
- Preview builds require Wrangler 4.135.0 or newer; the repository pins this tool version in `package.json`.


## ورود ساده و امن مدیر
- آدرس پنل: `/qcm-console-74d9b21c.html`. مسیر واضح `/admin.html` عمداً پاسخ 404 می‌دهد. مخفی بودن URL فقط لایه اضافی است؛ امنیت اصلی با نشست امن و کنترل API اعمال می‌شود.
- نام کاربری ثابت: `admin`.
- پیش از اولین Deploy، در Worker > Settings > Variables and Secrets یک Secret با نام `ADMIN_INITIAL_PASSWORD` بساز و رمز موقت ارائه‌شده را در مقدار آن قرار بده. این رمز داخل GitHub ذخیره نمی‌شود.
- اولین ورود معتبر، رمز را با PBKDF2 و salt یکتا هش کرده و در D1 ذخیره می‌کند؛ مقدار Secret بعد از اولین ورود دیگر استفاده نمی‌شود و می‌توان آن را از Worker حذف کرد.
- ورود با کوکی HttpOnly, Secure, SameSite=Strict و نشست ۸ ساعته انجام می‌شود. پس از ورود، از بخش «تغییر رمز ورود» رمز جدید حداقل ۱۲ نویسه‌ای تعیین کن؛ تغییر رمز نشست فعلی را باطل می‌کند.
- پس از ۵ تلاش ناموفق از یک IP، ورود برای ۱۵ دقیقه محدود می‌شود. جدول تلاش‌ها در اولین درخواست ورود به‌صورت خودکار ایجاد می‌شود.
- Cloudflare Access برای این مدل ورود لازم نیست؛ APIهای مدیریت خودشان نشست مدیر را اعتبارسنجی می‌کنند.
