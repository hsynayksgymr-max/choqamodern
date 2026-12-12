import {json,fail,rid,setting,saveSetting,hash,b64,createAdminAuth,checkAdminPassword,createAdminSession,verifyAdminSession,revokeAdminSession,sameOriginWriteRequest,adminCookie} from "./_utils.js";
const statusSet=new Set(["awaiting_payment_info","awaiting_payment","printing","shipped","delivered","cancelled"]);
const imageTypes=new Set(["image/png","image/jpeg","image/webp"]);
const CHUNK_BYTES=900000, MAX_IMAGE_BYTES=12*1024*1024, MAX_ORDER_ASSET_BYTES=30*1024*1024, MIN_STICKER_PRICE=100;
const DEFAULT_STICKER_PRICE=100000, DEFAULT_MIN_STICKER_PRICE=100, DEFAULT_MAX_STICKER_PRICE=1000000000, DEFAULT_PRINT_EXTRA={front:0,back:0,side:150000,both:250000};
const digitsOnly=value=>String(value??"").replace(/[۰-۹]/g,d=>String(d.charCodeAt(0)-1776)).replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-1632)).replace(/\D/g,"");

function validatePricingSettings(p){
 if(!p||typeof p!=="object"||Array.isArray(p))return "ساختار تعرفه‌ها معتبر نیست";
 const moneyFields=["base","discount","shipping","extraArtwork","stickerMinPrice","stickerMaxPrice"];
 for(const key of moneyFields){if(key in p&&(!Number.isSafeInteger(p[key])||p[key]<0||p[key]>1000000000000))return "مقدار «"+key+"» باید عدد صحیح و غیرمنفی باشد";}
 if(p.stickerMinPrice!==undefined&&p.stickerMinPrice<MIN_STICKER_PRICE)return "کمترین قیمت هر برچسب نباید کمتر از ۱۰۰ تومان باشد";
 if(p.stickerMaxPrice!==undefined&&p.stickerMaxPrice<(p.stickerMinPrice??DEFAULT_MIN_STICKER_PRICE))return "بیشترین قیمت هر برچسب نباید از کمترین قیمت کمتر باشد";
 const maps=["sizeExtra","colorExtra","fabricExtra","printExtra"];
 for(const key of maps){
  if(p[key]!==undefined){
   if(!p[key]||typeof p[key]!=="object"||Array.isArray(p[key]))return "ساختار تعرفه «"+key+"» معتبر نیست";
   for(const [name,value] of Object.entries(p[key]))if(!Number.isSafeInteger(value)||value<0||value>1000000000000)return "مقدار تعرفه «"+name+"» باید عدد صحیح و غیرمنفی باشد";
  }
 }
 if(p.printRates!==undefined){
  if(!p.printRates||typeof p.printRates!=="object"||Array.isArray(p.printRates))return "ضرایب محل چاپ معتبر نیستند";
  for(const [name,value] of Object.entries(p.printRates))if(typeof value!=="number"||!Number.isFinite(value)||value<0||value>100)return "ضریب چاپ «"+name+"» باید بین صفر و ۱۰۰ باشد";
 }
 if(p.products!==undefined){
  if(!Array.isArray(p.products)||p.products.length>40)return "فهرست مدل‌های محصول معتبر نیست";
  const ids=new Set();let active=0;
  for(const product of p.products){
   if(!product||typeof product!=="object"||!/^[A-Za-z0-9_-]{1,40}$/.test(String(product.id||""))||ids.has(product.id)||typeof product.name!=="string"||!product.name.trim()||product.name.length>80||!Number.isSafeInteger(product.price)||product.price<0||product.price>1000000000000||(product.active!==undefined&&typeof product.active!=="boolean"))return "مشخصات یکی از مدل‌های محصول معتبر نیست";
   ids.add(product.id);if(product.active!==false)active++;
  }
  if(p.products.length&&active===0)return "حداقل یک مدل محصول باید فعال باشد";
 }
 return null;
}

async function saveAssetChunks(db,orderId,asset){
 const inserted=await db.prepare("INSERT INTO order_assets(order_id,asset_type,asset_name,content_type,size_bytes) VALUES(?,?,?,?,?)").bind(orderId,asset.type,asset.file.name||asset.key,asset.file.type,asset.file.size).run();
 const assetId=inserted.meta?.last_row_id;if(!assetId)throw new Error("Missing asset row ID");
 const bytes=new Uint8Array(await asset.file.arrayBuffer()),statements=[];
 for(let offset=0,index=0;offset<bytes.length;offset+=CHUNK_BYTES,index++)statements.push(db.prepare("INSERT INTO order_asset_chunks(asset_id,chunk_index,chunk_data) VALUES(?,?,?)").bind(assetId,index,bytes.slice(offset,Math.min(offset+CHUNK_BYTES,bytes.length))));
 for(let i=0;i<statements.length;i+=10)await db.batch(statements.slice(i,i+10));
 return assetId;
}
async function loadAssetChunks(db,assetId){
 const result=await db.prepare("SELECT chunk_data FROM order_asset_chunks WHERE asset_id=? ORDER BY chunk_index").bind(assetId).all();
 const parts=(result.results||[]).map(row=>row.chunk_data instanceof Uint8Array?row.chunk_data:new Uint8Array(row.chunk_data));
 const size=parts.reduce((sum,part)=>sum+part.byteLength,0),merged=new Uint8Array(size);
 let offset=0;for(const part of parts){merged.set(part,offset);offset+=part.byteLength;}return merged;
}

async function readLimitedBlob(response,maxBytes){
 const reader=response.body?.getReader();if(!reader)throw new Error("Empty image response");
 const parts=[];let total=0;
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   total+=value.byteLength;
   if(total>maxBytes){await reader.cancel();throw new Error("Image size limit exceeded");}
   parts.push(value);
  }
 }finally{try{reader.releaseLock()}catch{}}
 return new Blob(parts,{type:response.headers.get("content-type")||""});
}
async function validImageFile(file){
 const head=new Uint8Array(await file.slice(0,12).arrayBuffer());
 const png=head.length>=8&&[137,80,78,71,13,10,26,10].every((b,i)=>head[i]===b);
 const jpeg=head.length>=3&&head[0]===255&&head[1]===216&&head[2]===255;
 const webp=head.length>=12&&String.fromCharCode(...head.slice(0,4))==="RIFF"&&String.fromCharCode(...head.slice(8,12))==="WEBP";
 return (file.type==="image/png"&&png)||(file.type==="image/jpeg"&&jpeg)||(file.type==="image/webp"&&webp);
}
function sniffImageContentType(bytes){
 const h=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
 if(h.length>=8&&[137,80,78,71,13,10,26,10].every((b,i)=>h[i]===b))return "image/png";
 if(h.length>=3&&h[0]===255&&h[1]===216&&h[2]===255)return "image/jpeg";
 if(h.length>=12&&String.fromCharCode(...h.slice(0,4))==="RIFF"&&String.fromCharCode(...h.slice(8,12))==="WEBP")return "image/webp";
 if(h.length>=12&&String.fromCharCode(...h.slice(4,8))==="ftyp"){
  const brands=String.fromCharCode(...h.slice(8,12));
  if(brands==="avif"||brands==="avis")return "image/avif";
 }
 return "";
}
function isAllowedUuploadTarget(url){
 return url instanceof URL&&url.protocol==="https:"&&!url.username&&!url.password&&(!url.port||url.port==="443")&&(url.hostname==="uupload.ir"||/^[a-z0-9-]+\.uupload\.ir$/i.test(url.hostname));
}
function isAllowedImgurlTarget(url){
 const host=url instanceof URL?url.hostname.toLowerCase():"";
 return url instanceof URL&&url.protocol==="https:"&&(host==="imgurl.ir"||host.endsWith(".imgurl.ir"))&&!url.username&&!url.password&&(!url.port||url.port==="443");
}
async function fetchImgurlCandidate(startUrl,referer){
 let current=new URL(startUrl);
 const visited=new Set();
 for(let hop=0;hop<=5;hop++){
  const key=current.toString();
  if(visited.has(key))throw new Error("حلقه تغییرمسیر تصویر شناسایی شد");
  visited.add(key);
  const headers={
   accept:"image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5",
   "user-agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36",
   "accept-language":"fa-IR,fa;q=0.9,en-US;q=0.8,en;q=0.7"
  };
  if(referer)headers.referer=referer;
  const response=await fetch(key,{redirect:"manual",headers});
  if(![301,302,303,307,308].includes(response.status))return {response,url:current.toString()};
  const location=response.headers.get("location");
  try{await response.body?.cancel()}catch{}
  if(!location||hop===5)throw new Error("تعداد تغییرمسیرهای تصویر معتبر نیست");
  let next;try{next=new URL(location,current)}catch{throw new Error("مقصد تغییرمسیر تصویر معتبر نیست")}
  if(!isAllowedImgurlTarget(next))throw new Error("مقصد تغییرمسیر تصویر خارج از دامنه مجاز است");
  current=next;
 }
 throw new Error("دریافت تصویر پس از تغییرمسیرهای مجاز ناموفق بود");
}
async function fetchWsrvImage(sourceUrl){
 // wsrv.nl is used only as a remote image-cache fallback for this fixed, validated Imgurl URL.
 // It returns the image bytes to our same-origin proxy, so the order canvas does not depend on
 // the original host granting browser CORS access.
 const endpoint=new URL("https://wsrv.nl/");
 endpoint.searchParams.set("url",sourceUrl.toString());
 endpoint.searchParams.set("maxage","30d");
 const response=await fetch(endpoint.toString(),{
  headers:{
   accept:"image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5",
   "user-agent":"Mozilla/5.0 (compatible; ChoqaModernImageProxy/1.0)"
  }
 });
 return {response,url:response.url||endpoint.toString()};
}
async function fetchImgurlImage(sourceUrl){
 let source;
 try{source=new URL(sourceUrl)}catch{throw new Error("آدرس تصویر معتبر نیست")}
 // Only the exact public CDN upload path supplied by the shop owner is accepted.
 if(source.hostname!=="cdn.imgurl.ir"||!isAllowedImgurlTarget(source)||!/^\/uploads\/[A-Za-z0-9_.-]{1,200}$/.test(source.pathname))throw new Error("آدرس تصویر خارج از میزبان مجاز است");
 // Try the exact CDN host only. The same path on imgurl.ir is NOT a valid fallback
 // and caused the misleading HTTP 404 shown during order submission.
 const referers=["https://imgurl.ir/","https://cdn.imgurl.ir/",""];
 let lastOriginStatus=0,lastOriginError=null;
 for(const referer of referers){
  try{
   const result=await fetchImgurlCandidate(source.toString(),referer);
   if(result.response.ok)return result;
   lastOriginStatus=result.response.status;
   try{await result.response.body?.cancel()}catch{}
   // Keep trying the other CDN request profiles; some hosts vary responses by Referer.
  }catch(error){
   lastOriginError=error;
   if(String(error.message||"").includes("خارج از دامنه مجاز"))throw error;
  }
 }
 // Try a dedicated image cache service as a server-to-server fallback. The original URL
 // remains strictly allowlisted above; no user-controlled arbitrary host reaches wsrv.nl.
 try{
  const cached=await fetchWsrvImage(source);
  if(cached.response.ok)return cached;
  const status=cached.response.status;
  try{await cached.response.body?.cancel()}catch{}
  throw new Error("wsrv.nl پاسخ HTTP "+status+" داد");
 }catch(cacheError){
  const originDetail=lastOriginStatus
   ? "CDN تصویر ("+source.hostname+") پاسخ HTTP "+lastOriginStatus+" داد."
   : "دریافت مستقیم از CDN ناموفق بود"+(lastOriginError?": "+String(lastOriginError.message||""):"")+".";
  throw new Error(originDetail+" مسیر جایگزین wsrv.nl هم ناموفق بود: "+String(cacheError?.message||"خطای نامشخص"));
 }
}
async function fetchUuploadImage(sourceUrl){
 let current;
 try{current=new URL(sourceUrl)}catch{throw new Error("آدرس تصویر معتبر نیست")}
 if(current.hostname!=="s6.uupload.ir"||!isAllowedUuploadTarget(current)||!/^\/files\/[A-Za-z0-9_.-]{1,200}$/.test(current.pathname))throw new Error("آدرس تصویر خارج از مسیر مجاز یوآپلود است");
 const visited=new Set();
 for(let hop=0;hop<=5;hop++){
  const key=current.toString();
  if(visited.has(key))throw new Error("حلقه تغییرمسیر تصویر شناسایی شد");
  visited.add(key);
  const response=await fetch(key,{redirect:"manual",headers:{accept:"image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5"}});
  if(![301,302,303,307,308].includes(response.status))return {response,url:current.toString()};
  const location=response.headers.get("location");
  try{await response.body?.cancel()}catch{}
  if(!location||hop===5)throw new Error("تعداد یا مقصد تغییرمسیر تصویر معتبر نیست");
  let next;try{next=new URL(location,current)}catch{throw new Error("مقصد تغییرمسیر تصویر معتبر نیست")}
  if(!isAllowedUuploadTarget(next))throw new Error("مقصد تغییرمسیر تصویر خارج از دامنه مجاز است");
  current=next;
 }
 throw new Error("دریافت تصویر پس از تغییرمسیرهای مجاز ناموفق بود");
}
async function remoteImage(url,name){
 try{
  const {response}=await fetchUuploadImage(url);
  if(!response.ok)return null;
  const type=(response.headers.get("content-type")||"").split(";")[0].trim().toLowerCase(),length=Number(response.headers.get("content-length")||0);
  if(length>MAX_IMAGE_BYTES||!/^image\/(png|jpeg|webp)$/i.test(type))return null;
  const blob=await readLimitedBlob(response,MAX_IMAGE_BYTES);
  if(!imageTypes.has(blob.type)||blob.size>MAX_IMAGE_BYTES)return null;
  const file=new File([blob],name,{type:blob.type});if(!await validImageFile(file))return null;
  return file;
 }catch{return null}
}
async function authApi(path,req,env){
 const method=req.method;
 if(path==="me"&&method==="GET")return json({authenticated:await verifyAdminSession(req,env.DB),username:"admin"});
 if(path==="logout"&&method==="POST"){if(!sameOriginWriteRequest(req))return fail("درخواست خروج از مبدأ نامعتبر رد شد.",403);await revokeAdminSession(req,env.DB);return new Response(JSON.stringify({ok:true}),{headers:{"content-type":"application/json","cache-control":"no-store","set-cookie":adminCookie("",0)}});}
 if(path!=="login"||method!=="POST")return fail("مسیر ورود پیدا نشد",404);
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))").run();
 await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at<=?").bind(Date.now()).run();
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_login_attempts (ip_hash TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))").run();
 if(!sameOriginWriteRequest(req))return fail("درخواست ورود از مبدأ نامعتبر رد شد.",403);
 const body=await req.json().catch(()=>({})),username=String(body.username||""),password=String(body.password||"");
 if(username!=="admin"||password.length<16||password.length>128)return fail("نام کاربری یا رمز عبور اشتباه است",401);
 const ipHash=await hash(req.headers.get("CF-Connecting-IP")||"unknown");
 const current=await env.DB.prepare("SELECT attempts,locked_until FROM admin_login_attempts WHERE ip_hash=?").bind(ipHash).first();
 const now=Math.floor(Date.now()/1000);
 if(current?.locked_until>now)return fail("تعداد تلاش‌ها زیاد بوده؛ ۱۵ دقیقه دیگر دوباره امتحان کن.",429);
 const pepper=env.ADMIN_PASSWORD_PEPPER;
 if(typeof pepper!=="string"||pepper.length<64)return fail("Secret امنیتی ADMIN_PASSWORD_PEPPER در تنظیمات Production Worker ثبت نشده یا کوتاه است.",503);
 let auth=await setting(env.DB,"admin_auth",null);
 if(!auth||auth.algorithm!=="hmac-sha256-pepper-v1"){
  // Bootstrap or migrate a legacy PBKDF2 record using the one-time initial secret.
  if(!env.ADMIN_INITIAL_PASSWORD)return fail("برای راه‌اندازی یا مهاجرت ورود مدیر، Secret با نام ADMIN_INITIAL_PASSWORD لازم است.",503);
  if(password!==env.ADMIN_INITIAL_PASSWORD){
   await env.DB.prepare("INSERT INTO admin_login_attempts(ip_hash,attempts,locked_until) VALUES(?,1,0) ON CONFLICT(ip_hash) DO UPDATE SET attempts=attempts+1,locked_until=CASE WHEN attempts+1>=5 THEN ? ELSE locked_until END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(ipHash,now+900).run();
   return fail("نام کاربری یا رمز عبور اشتباه است",401);
  }
  auth=await createAdminAuth(password,pepper);await saveSetting(env.DB,"admin_auth",auth);
 }else{
  const valid=await checkAdminPassword(password,auth,pepper);
  if(!valid){
   await env.DB.prepare("INSERT INTO admin_login_attempts(ip_hash,attempts,locked_until) VALUES(?,1,0) ON CONFLICT(ip_hash) DO UPDATE SET attempts=attempts+1,locked_until=CASE WHEN attempts+1>=5 THEN ? ELSE locked_until END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(ipHash,now+900).run();
   return fail("نام کاربری یا رمز عبور اشتباه است",401);
  }
 }
 await env.DB.prepare("INSERT INTO admin_login_attempts(ip_hash,attempts,locked_until) VALUES(?,0,0) ON CONFLICT(ip_hash) DO UPDATE SET attempts=0,locked_until=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(ipHash).run();
 const session=await createAdminSession(env.DB);
 return new Response(JSON.stringify({ok:true,username:"admin"}),{status:200,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","set-cookie":adminCookie(session.token)}});
}
async function publicApi(path,req,env){
 if(path==="storefront"&&req.method==="GET"){const [maintenance,pricing,profile]=await Promise.all([setting(env.DB,"maintenance",{enabled:false}),setting(env.DB,"pricing",{}),setting(env.DB,"store_profile",{})]);return json({maintenance,pricing,profile:{title:profile.title||"چوقامدرن",bank_instructions:profile.bank_instructions||""}})}
 if(path==="presence"&&req.method==="GET"){const now=Math.floor(Date.now()/1000);await env.DB.prepare("DELETE FROM presence WHERE last_seen < ?").bind(now-120).run();const r=await env.DB.prepare("SELECT COUNT(*) AS n FROM presence WHERE last_seen>=?").bind(now-90).first();return json({online:r?.n||0})}
 if(path==="presence"&&req.method==="POST"){if(!sameOriginWriteRequest(req))return fail("درخواست آمار بازدید از مبدأ نامعتبر رد شد.",403);const b=await req.json();const id=String(b.visitorId||"");if(!/^[a-f0-9-]{24,64}$/i.test(id))return fail("شناسه بازدید معتبر نیست");const now=Math.floor(Date.now()/1000);await env.DB.prepare("INSERT INTO presence(visitor_id,last_seen) VALUES(?,?) ON CONFLICT(visitor_id) DO UPDATE SET last_seen=excluded.last_seen").bind(id,now).run();await env.DB.prepare("DELETE FROM presence WHERE last_seen < ?").bind(now-120).run();const r=await env.DB.prepare("SELECT COUNT(*) AS n FROM presence WHERE last_seen>=?").bind(now-90).first();return json({online:r?.n||0})}
 if(path==="track"&&req.method==="GET"){const code=new URL(req.url).searchParams.get("code")?.trim().toUpperCase();if(!code)return fail("کد پیگیری را وارد کنید");const o=await env.DB.prepare("SELECT id,tracking_code,customer_name,quantity,total_price,status,payment_deadline,cancellation_reason,created_at,updated_at FROM orders WHERE tracking_code=?").bind(code).first();if(!o)return fail("سفارشی با این کد پیدا نشد",404);const h=await env.DB.prepare("SELECT status,changed_at FROM order_status_history WHERE order_id=? ORDER BY changed_at").bind(o.id).all();const messages={awaiting_payment_info:"در حال ارسال اطلاعات بانکی توسط ادمین به شماره تلفن شما برای پرداخت مبلغ محصول",awaiting_payment:"اطلاعات پرداخت ارسال شده؛ منتظر تأیید پرداخت هستیم",printing:"در حال چاپ طرح روی تی‌شرت انتخابی",shipped:"در حال ارسال",delivered:"تحویل داده شده",cancelled:o.cancellation_reason||"سفارش لغو شده است"};return json({trackingCode:o.tracking_code,quantity:o.quantity,total:o.total_price,status:o.status,statusText:messages[o.status]||"در حال بررسی",paymentDeadline:o.payment_deadline,cancellationReason:o.cancellation_reason,createdAt:o.created_at,updatedAt:o.updated_at,history:h.results||[]})}
 if(path==="coupons/validate"&&req.method==="POST"){
  if(!sameOriginWriteRequest(req))return fail("درخواست کد تخفیف از مبدأ نامعتبر رد شد.",403);
  const b=await req.json(),code=String(b.code||"").trim().toUpperCase(),amount=Math.max(0,Math.floor(Number(b.subtotal)||0)),discountableAmount=Math.min(amount,Math.max(0,Math.floor(Number(b.discountableSubtotal??b.subtotal)||0)));
  const c=await env.DB.prepare("SELECT * FROM coupons WHERE code=? AND active=1").bind(code).first();
  if(!c)return fail("کد تخفیف معتبر یا فعال نیست");
  const now=new Date().toISOString();
  if((c.starts_at&&now<c.starts_at)||(c.expires_at&&now>c.expires_at))return fail("کد تخفیف خارج از بازه اعتبار است");
  if(amount<c.min_order)return fail("مبلغ سفارش به حداقل خرید این کد نمی‌رسد");
  if(c.max_uses!==null&&c.used_count>=c.max_uses)return fail("ظرفیت استفاده از این کد تمام شده است");
  const phone=digitsOnly(b.phone);
  if(phone.length>=10){
   const phoneHash=await hash(phone),uses=await env.DB.prepare("SELECT COUNT(*) AS n FROM coupon_uses WHERE code=? AND phone_hash=?").bind(code,phoneHash).first();
   if(Number(uses?.n||0)>=Number(c.per_customer_limit||1))return fail("سقف استفاده این کد برای این شماره تکمیل شده است");
  }
  let discount=c.discount_type==="percent"?Math.floor(discountableAmount*c.discount_value/100):c.discount_value;
  if(c.max_discount!==null)discount=Math.min(discount,c.max_discount);
  return json({valid:true,code,discount:Math.min(discountableAmount,discount)})
 }
 if(path==="image-proxy"&&req.method==="GET"){
  const source=new URL(req.url).searchParams.get("url");
  let response;try{
   const target=new URL(source);
   if(target.hostname==="s6.uupload.ir")({response}=await fetchUuploadImage(source));
   else if(target.hostname==="cdn.imgurl.ir"&&isAllowedImgurlTarget(target))({response}=await fetchImgurlImage(source));
   else throw new Error("مقصد تصویر خارج از میزبان مجاز است");
  }catch(error){
   const detail=String(error?.message||"خطای ناشناخته").slice(0,140);
   return fail(error.message.includes("مجاز")?"مقصد تصویر مجاز نیست":"دریافت تصویر از میزبان ناموفق بود: "+detail,502);
  }
  if(!response.ok){
   const upstreamStatus=response.status;
   const upstreamHost=(()=>{try{return new URL(response.url).hostname}catch{return "Imgurl"}})();
   try{await response.body?.cancel()}catch{}
   return fail("هاست تصویر فایل را در دسترس قرار نداد؛ میزبان "+upstreamHost+" پاسخ HTTP "+upstreamStatus+" داد.",502);
  }
  const length=Number(response.headers.get("content-length")||0);
  if(length>MAX_IMAGE_BYTES){try{await response.body?.cancel()}catch{}return fail("حجم تصویر بیش از ۱۲ مگابایت است",413)}
  let blob;try{blob=await readLimitedBlob(response,MAX_IMAGE_BYTES)}catch{return fail("حجم تصویر بیش از ۱۲ مگابایت است",413)}
  // Some hosts return application/octet-stream or a wrong MIME header for a valid image.
  // Trust the file signature, not the remote Content-Type, before serving it to the canvas.
  const head=new Uint8Array(await blob.slice(0,32).arrayBuffer());
  const detectedType=sniffImageContentType(head);
  if(!detectedType){return fail("پاسخ هاست فایل تصویر PNG/JPEG/WebP/AVIF معتبر نیست",415)}
  const normalizedBlob=new Blob([blob],{type:detectedType});
  return new Response(normalizedBlob,{headers:{"content-type":detectedType,"content-length":String(normalizedBlob.size),"access-control-allow-origin":"*","cache-control":"public,max-age=86400","x-content-type-options":"nosniff"}})
 }
 if(path==="orders"&&req.method==="POST"){
  if(!sameOriginWriteRequest(req))return fail("درخواست ثبت سفارش از مبدأ نامعتبر رد شد.",403);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS public_order_rate_limits (ip_hash TEXT PRIMARY KEY, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)").run();
  const ipHash=await hash(req.headers.get("CF-Connecting-IP")||"unknown"),nowSeconds=Math.floor(Date.now()/1000);
  await env.DB.prepare("DELETE FROM public_order_rate_limits WHERE window_start<?").bind(nowSeconds-86400).run();
  const limiter=await env.DB.prepare("SELECT window_start,attempts FROM public_order_rate_limits WHERE ip_hash=?").bind(ipHash).first();
  if(limiter&&Number(limiter.window_start)>nowSeconds-3600&&Number(limiter.attempts)>=12)return fail("برای جلوگیری از ثبت سفارش‌های تکراری، لطفاً یک ساعت دیگر دوباره تلاش کن.",429);
  await env.DB.prepare("INSERT INTO public_order_rate_limits(ip_hash,window_start,attempts) VALUES(?,?,1) ON CONFLICT(ip_hash) DO UPDATE SET window_start=CASE WHEN public_order_rate_limits.window_start<=? THEN excluded.window_start ELSE public_order_rate_limits.window_start END,attempts=CASE WHEN public_order_rate_limits.window_start<=? THEN 1 ELSE public_order_rate_limits.attempts+1 END").bind(ipHash,nowSeconds,nowSeconds-3600,nowSeconds-3600).run();
  const requestBytes=Number(req.headers.get("content-length")||0);if(requestBytes>40*1024*1024)return fail("حجم درخواست سفارش بیش از حد مجاز است.",413);
  const form=await req.formData();const payload=JSON.parse(String(form.get("order")||"{}")),c=payload.customer||{},p=payload.product||{},qty=Math.floor(Number(payload.quantity)||0);
  const customerPhone=digitsOnly(c.phone);
  if(String(c.fullname||"").trim().length<3||customerPhone.length<10||customerPhone.length>15||String(c.address||"").trim().length<8)return fail("اطلاعات تماس یا نشانی کامل نیست");
  if(qty<1||qty>100||!["S","M","L","XL","XXL","3XL","4XL"].includes(p.size)||!["navy","mocha","green","brown","black","red","white"].includes(p.color)||p.fabric!=="cotton"||!["front","back","side","both"].includes(p.place))return fail("مشخصات سفارش معتبر نیست");
  const maintenance=await setting(env.DB,"maintenance",{enabled:false});if(maintenance.enabled)return fail(maintenance.message||"ثبت سفارش موقتاً غیرفعال است",503);
  const t=await setting(env.DB,"pricing",{}),meta=Array.isArray(payload.artworks)?payload.artworks:[],count=meta.length;
  if(count<1||count>15||count!==Number(p.artworkCount))return fail("اطلاعات برچسب‌های سفارش معتبر نیست");
  for(const a of meta){
   const x=Number(a.x),y=Number(a.y),w=Number(a.w),h=Number(a.h),baseArea=Number(a.baseArea),rotation=Number(a.rotation||0);
   if(!["front","back","side","left"].includes(a.side)||![x,y,w,h,baseArea,rotation].every(Number.isFinite)||x<0||y<0||w<=0||h<=0||w>1||h>1||x+w>1.001||y+h>1.001||baseArea<=0||baseArea>1||Math.abs(rotation)>360||String(a.name||"").length>100)return fail("مختصات یا مشخصات یکی از برچسب‌ها معتبر نیست");
   if(a.sourceUrl){try{const source=new URL(a.sourceUrl);if(source.protocol!=="https:"||source.hostname!=="s6.uupload.ir"||source.username||source.password)return fail("منبع یکی از تصاویر برچسب مجاز نیست")}catch{return fail("آدرس یکی از برچسب‌ها معتبر نیست")}}
  }
  const products=Array.isArray(t.products)?t.products:[],chosen=products.find(x=>x.id===p.productId&&x.active!==false),base=Math.max(0,Number(chosen?.price??t.base)||0),requestedBaseDiscount=Math.max(0,Number(t.discount)||0),size=Math.max(0,Number(t.sizeExtra?.[p.size])||0),color=Math.max(0,Number(t.colorExtra?.[p.color])||0),fabric=Math.max(0,Number(t.fabricExtra?.[p.fabric])||0),place=Math.max(0,Number(t.printExtra?.[p.place]??DEFAULT_PRINT_EXTRA[p.place]??0));
  if(products.length&&(!chosen||!chosen.active))return fail("مدل تی‌شرت انتخاب‌شده دیگر فعال نیست");
  const stickerBasePrice=Math.max(0,Math.round(Number(t.extraArtwork??DEFAULT_STICKER_PRICE)||0)),stickerMinPrice=Math.max(DEFAULT_MIN_STICKER_PRICE,Math.round(Number(t.stickerMinPrice??DEFAULT_MIN_STICKER_PRICE)||DEFAULT_MIN_STICKER_PRICE)),stickerMaxRaw=Number(t.stickerMaxPrice??DEFAULT_MAX_STICKER_PRICE),stickerMaxPrice=Math.max(stickerMinPrice,Number.isFinite(stickerMaxRaw)?Math.round(stickerMaxRaw):DEFAULT_MAX_STICKER_PRICE),rawPrintCost=meta.reduce((sum,a)=>{const area=Math.max(0,Number(a.w)*Number(a.h)),baseArea=Math.max(.000001,Number(a.baseArea)),scaled=Math.ceil(stickerBasePrice*(area/baseArea)),oneSticker=Math.min(stickerMaxPrice,Math.max(stickerMinPrice,Number.isFinite(scaled)?scaled:stickerMinPrice));return sum+oneSticker},0),printCost=Math.min(count*stickerMaxPrice,Math.max(count*stickerMinPrice,rawPrintCost)),includedPrint=0,extra=printCost,shipping=Math.max(0,Number(t.shipping)||0),discountableBeforeDiscount=Math.max(0,base+size+color+fabric+place+shipping),baseDiscount=Math.min(requestedBaseDiscount,discountableBeforeDiscount),discountableUnit=Math.max(0,discountableBeforeDiscount-baseDiscount),discountableSubtotal=discountableUnit*qty,subtotal=(discountableSubtotal+printCost*qty);
  let discount=0,coupon=null;const code=String(payload.couponCode||"").trim().toUpperCase();if(code){const cp=await env.DB.prepare("SELECT * FROM coupons WHERE code=? AND active=1").bind(code).first();if(!cp)return fail("کد تخفیف معتبر نیست");const now=new Date().toISOString();if((cp.starts_at&&now<cp.starts_at)||(cp.expires_at&&now>cp.expires_at)||subtotal<cp.min_order||(cp.max_uses!==null&&cp.used_count>=cp.max_uses))return fail("شرایط استفاده از کد تخفیف برقرار نیست");const ph=await hash(digitsOnly(c.phone)),uses=await env.DB.prepare("SELECT COUNT(*) AS n FROM coupon_uses WHERE code=? AND phone_hash=?").bind(code,ph).first();if((uses?.n||0)>=cp.per_customer_limit)return fail("سقف استفاده این کد برای این شماره تکمیل شده است");discount=cp.discount_type==="percent"?Math.floor(discountableSubtotal*cp.discount_value/100):cp.discount_value;if(cp.max_discount!==null)discount=Math.min(discount,cp.max_discount);discount=Math.min(discount,discountableSubtotal);coupon=code}
  const assets=[];for(const [key,val] of form.entries()){if(!(val instanceof File)||!val.size)continue;if(!imageTypes.has(val.type)||val.size>MAX_IMAGE_BYTES||!await validImageFile(val))return fail("هر فایل باید تصویر واقعی PNG/JPEG/WebP و حداکثر ۱۲ مگابایت باشد؛ فایل اصلی فشرده نمی‌شود.");assets.push({key,file:val})}
  if(!["front","back","side","left"].every(v=>assets.some(a=>a.key==="shirt_"+v)))return fail("تصاویر نهایی چهار نمای تی‌شرت کامل نیستند");
  for(let i=0;i<meta.length;i++){if(assets.some(a=>a.key==="sticker_"+i))continue;const f=await remoteImage(meta[i].sourceUrl,"gallery-sticker-"+i);if(!f)return fail("فایل خام برچسب شماره "+(i+1)+" قابل ذخیره نیست؛ دوباره بارگذاری کنید");assets.push({key:"sticker_"+i,file:f})}
  if(assets.filter(a=>String(a.key).startsWith("sticker_")).length!==count||assets.length>19)return fail("فایل‌های خام برچسب کامل نیستند");const orderBytes=assets.reduce((sum,a)=>sum+a.file.size,0);if(orderBytes>MAX_ORDER_ASSET_BYTES)return fail("حجم مجموع فایل‌های این سفارش بیش از ۳۰ مگابایت است. فایل‌ها بدون فشرده‌سازی نگه داشته می‌شوند.");
  const id="CM-"+Date.now().toString(36).toUpperCase()+"-"+rid(3).toUpperCase(),tracking="CHQ-"+rid(12).toUpperCase(),total=subtotal-discount,product={...p,artworkMetadata:meta,views:["front","back","side","left"]},price={base,baseDiscount,includedPrint,printCost,size,color,fabric,place,extra,shipping,subtotal,discountAmount:discount,total,quantity:qty};
  try{
   await env.DB.prepare("INSERT INTO orders(id,tracking_code,customer_name,phone,email,address,postal_code,notes,product_json,pricing_json,quantity,subtotal,discount_amount,total_price,coupon_code,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'awaiting_payment_info')").bind(id,tracking,c.fullname,customerPhone,c.email||null,c.address,c.postalcode||null,c.notes||null,JSON.stringify(product),JSON.stringify(price),qty,subtotal,discount,total,coupon).run();
   for(const asset of assets)await saveAssetChunks(env.DB,id,{type:String(asset.key).startsWith("sticker_")?"sticker":"shirt_final_view",key:asset.key,file:asset.file});
   for(const a of meta)await env.DB.prepare("INSERT INTO order_assets(order_id,asset_type,asset_name,source_url,metadata_json) VALUES(?,?,?,?,?)").bind(id,"sticker_metadata",a.name||"برچسب",a.sourceUrl||null,JSON.stringify({side:a.side,x:a.x,y:a.y,w:a.w,h:a.h,baseArea:a.baseArea,rotation:a.rotation})).run();
   await env.DB.prepare("INSERT INTO order_status_history(order_id,status,note) VALUES(?,?,?)").bind(id,"awaiting_payment_info","سفارش ثبت شد").run();
   if(coupon){const ph=await hash(digitsOnly(c.phone));await env.DB.batch([env.DB.prepare("UPDATE coupons SET used_count=used_count+1 WHERE code=?").bind(coupon),env.DB.prepare("INSERT INTO coupon_uses(code,order_id,phone_hash) VALUES(?,?,?)").bind(coupon,id,ph)])}
  }catch(e){try{await env.DB.prepare("DELETE FROM order_asset_chunks WHERE asset_id IN (SELECT id FROM order_assets WHERE order_id=?)").bind(id).run();await env.DB.prepare("DELETE FROM order_assets WHERE order_id=?").bind(id).run();await env.DB.prepare("DELETE FROM orders WHERE id=?").bind(id).run()}catch{}throw e}
  return json({ok:true,id,trackingCode:tracking,total,status:"awaiting_payment_info"},201)
 }
 return fail("مسیر عمومی پیدا نشد",404)
}
async function adminApi(path,req,env){
 if(!(await verifyAdminSession(req,env.DB)))return fail("برای انجام این کار ابتدا وارد پنل مدیریت شو.",401);
 const m=req.method;
 if(!["GET","HEAD"].includes(m)&&!sameOriginWriteRequest(req))return fail("درخواست مدیریتی از مبدأ نامعتبر رد شد.",403);
 if(path[0]==="auth"&&path[1]==="change-password"&&m==="POST"){
  const body=await req.json().catch(()=>({})),current=String(body.currentPassword||""),next=String(body.newPassword||"");
  const pepper=env.ADMIN_PASSWORD_PEPPER;
  if(typeof pepper!=="string"||pepper.length<64)return fail("Secret امنیتی ADMIN_PASSWORD_PEPPER در تنظیمات Production Worker ثبت نشده یا کوتاه است.",503);
  const auth=await setting(env.DB,"admin_auth",null);
  if(!await checkAdminPassword(current,auth,pepper))return fail("رمز فعلی درست نیست",401);
  if(next.length<16||next.length>128)return fail("رمز جدید باید حداقل ۱۶ و حداکثر ۱۲۸ نویسه باشد.");
  if(next===current)return fail("رمز جدید باید با رمز فعلی متفاوت باشد.");
  await saveSetting(env.DB,"admin_auth",await createAdminAuth(next,pepper));
  await env.DB.prepare("DELETE FROM admin_sessions").run();
  await env.DB.prepare("INSERT INTO admin_audit(actor,action,details_json) VALUES(?,?,?)").bind("admin","password_changed",JSON.stringify({changedAt:new Date().toISOString()})).run();
  return new Response(JSON.stringify({ok:true,message:"رمز تغییر کرد؛ با رمز جدید دوباره وارد شو."}),{headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","set-cookie":adminCookie("",0)}});
 }
 if(path[0]==="orders"&&m==="GET"){const status=new URL(req.url).searchParams.get("status"),rows=status?await env.DB.prepare("SELECT * FROM orders WHERE status=? ORDER BY created_at DESC LIMIT 80").bind(status).all():await env.DB.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 80").all(),list=rows.results||[],ids=list.map(o=>o.id);let assets=[];if(ids.length){const q=await env.DB.prepare("SELECT id,order_id,asset_type,asset_name,source_url,content_type,size_bytes,metadata_json FROM order_assets WHERE order_id IN ("+ids.map(()=>"?").join(",")+")").bind(...ids).all();assets=q.results||[]}const orders=list.map(o=>({...o,product:JSON.parse(o.product_json),pricing:JSON.parse(o.pricing_json),assets:assets.filter(a=>a.order_id===o.id)}));return json({orders})}
 if(path[0]==="orders"&&path[1]&&m==="PATCH"){const id=path[1],b=await req.json();if(!statusSet.has(b.status))return fail("وضعیت سفارش معتبر نیست");const reason=b.status==="cancelled"?String(b.cancellationReason||""):null;if(b.status==="cancelled"&&!reason.trim())return fail("دلیل لغو سفارش الزامی است");const deadline=b.paymentDeadline?new Date(b.paymentDeadline).toISOString():null;await env.DB.prepare("UPDATE orders SET status=?,cancellation_reason=?,payment_deadline=COALESCE(?,payment_deadline),admin_note=COALESCE(?,admin_note),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(b.status,reason,deadline,b.adminNote||null,id).run();await env.DB.prepare("INSERT INTO order_status_history(order_id,status,note) VALUES(?,?,?)").bind(id,b.status,reason||b.adminNote||null).run();await env.DB.prepare("INSERT INTO admin_audit(actor,action,target_id,details_json) VALUES(?,?,?,?)").bind("cloudflare-access","order_status",id,JSON.stringify(b)).run();return json({ok:true})}
 if(path[0]==="assets"&&path[1]&&m==="GET"){const row=await env.DB.prepare("SELECT * FROM order_assets WHERE id=?").bind(Number(path[1])).first();if(!row)return fail("فایل پیدا نشد",404);const bytes=await loadAssetChunks(env.DB,row.id);if(!bytes.byteLength)return fail("فایل در D1 پیدا نشد",404);const inline=new URL(req.url).searchParams.get("inline")==="1";return new Response(bytes,{headers:{"content-type":row.content_type||"application/octet-stream","content-length":String(bytes.byteLength),"content-disposition":(inline?"inline":"attachment")+"; filename*=UTF-8''"+encodeURIComponent(row.asset_name||"asset"),"cache-control":"private,no-store"}})}
 if(path[0]==="settings"&&m==="GET"){const [pricing,maintenance,profile]=await Promise.all([setting(env.DB,"pricing",{}),setting(env.DB,"maintenance",{}),setting(env.DB,"store_profile",{})]);return json({pricing,maintenance,profile})}
 if(path[0]==="settings"&&m==="PUT"){const b=await req.json();if(b.pricing){const pricingError=validatePricingSettings(b.pricing);if(pricingError)return fail(pricingError,400);await saveSetting(env.DB,"pricing",b.pricing)}if(b.maintenance)await saveSetting(env.DB,"maintenance",b.maintenance);if(b.profile)await saveSetting(env.DB,"store_profile",b.profile);await env.DB.prepare("INSERT INTO admin_audit(actor,action,details_json) VALUES(?,?,?)").bind("cloudflare-access","settings_update",JSON.stringify(Object.keys(b))).run();return json({ok:true})}
 if(path[0]==="maintenance"&&m==="POST"){const b=await req.json();await saveSetting(env.DB,"maintenance",{enabled:!!b.enabled,message:String(b.message||"فروشگاه موقتاً در حال به‌روزرسانی است.")});return json({ok:true})}
 if(path[0]==="coupons"&&m==="GET"){const r=await env.DB.prepare("SELECT * FROM coupons ORDER BY created_at DESC").all();return json({coupons:r.results||[]})}
 if(path[0]==="coupons"&&m==="POST"){
  const b=await req.json(),code=String(b.code||"").trim().toUpperCase();
  const value=Number(b.discountValue),minOrder=b.minOrder===""||b.minOrder==null?0:Number(b.minOrder);
  const maxDiscount=b.maxDiscount===""||b.maxDiscount==null?null:Number(b.maxDiscount);
  const maxUses=b.maxUses===""||b.maxUses==null?null:Number(b.maxUses);
  const perCustomer=b.perCustomerLimit===""||b.perCustomerLimit==null?1:Number(b.perCustomerLimit);
  const startsAt=b.startsAt||null,expiresAt=b.expiresAt||null;
  if(!/^[A-Z0-9_-]{3,32}$/.test(code))return fail("کد باید ۳ تا ۳۲ نویسه و فقط شامل حروف انگلیسی، عدد، خط تیره یا زیرخط باشد");
  if(!["percent","fixed"].includes(b.discountType)||!Number.isSafeInteger(value)||value<=0||(b.discountType==="percent"&&value>100))return fail("مقدار تخفیف معتبر نیست؛ درصد باید بین ۱ تا ۱۰۰ و مبلغ باید عدد صحیح مثبت باشد");
  if(!Number.isSafeInteger(minOrder)||minOrder<0)return fail("حداقل مبلغ سفارش باید عدد صحیح و غیرمنفی باشد");
  if(maxDiscount!==null&&(!Number.isSafeInteger(maxDiscount)||maxDiscount<=0))return fail("سقف مبلغ تخفیف باید خالی یا عدد صحیح مثبت باشد");
  if(maxUses!==null&&(!Number.isSafeInteger(maxUses)||maxUses<1))return fail("حداکثر تعداد استفاده باید خالی یا عدد صحیح مثبت باشد");
  if(!Number.isSafeInteger(perCustomer)||perCustomer<1)return fail("سقف استفاده برای هر مشتری باید عدد صحیح حداقل ۱ باشد");
  if((startsAt&&!Number.isFinite(Date.parse(startsAt)))||(expiresAt&&!Number.isFinite(Date.parse(expiresAt))))return fail("تاریخ شروع یا انقضا معتبر نیست");
  if(startsAt&&expiresAt&&Date.parse(startsAt)>Date.parse(expiresAt))return fail("تاریخ انقضا نمی‌تواند قبل از تاریخ شروع باشد");
  const existing=await env.DB.prepare("SELECT code FROM coupons WHERE code=?").bind(code).first();
  if(existing)return fail("این کد تخفیف قبلاً ساخته شده است",409);
  try{
   await env.DB.prepare("INSERT INTO coupons(code,discount_type,discount_value,min_order,max_discount,max_uses,per_customer_limit,starts_at,expires_at,active) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .bind(code,b.discountType,value,minOrder,maxDiscount,maxUses,perCustomer,startsAt,expiresAt,b.active===false?0:1).run();
  }catch(error){if(/unique|constraint/i.test(String(error?.message||error)))return fail("این کد تخفیف قبلاً ساخته شده است",409);throw error}
  return json({ok:true},201)
 }
 if(path[0]==="coupons"&&path.length===3&&path[1]&&path[2]==="delete"&&m==="POST"){
  const code=String(path[1]||"").toUpperCase(),body=await req.json().catch(()=>({}));
  if(body.confirm!==true)return fail("برای حذف دائمی، تأیید صریح لازم است",400);
  if(!/^[A-Z0-9_-]{3,32}$/.test(code))return fail("کد تخفیف معتبر نیست");
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT NOT NULL,action TEXT NOT NULL,target_id TEXT,details_json TEXT,created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')))").run();
  const coupon=await env.DB.prepare("SELECT * FROM coupons WHERE code=?").bind(code).first();
  if(!coupon)return fail("کد تخفیف پیدا نشد",404);
  const usage=await env.DB.prepare("SELECT COUNT(*) AS n FROM coupon_uses WHERE code=?").bind(code).first();
  const archivedUsageCount=Number(usage?.n||0);
  const archive={...coupon,deletedAt:new Date().toISOString(),archivedUsageCount,note:"سفارش‌های تاریخی و مبلغ تخفیف آن‌ها حفظ شده‌اند؛ رکوردهای coupon_uses برای رعایت کلید خارجی پس از ثبت گزارش مدیریتی حذف شدند."};
  await env.DB.batch([
   env.DB.prepare("INSERT INTO admin_audit(actor,action,target_id,details_json) VALUES(?,?,?,?)").bind("admin","coupon_permanent_delete",code,JSON.stringify(archive)),
   env.DB.prepare("DELETE FROM coupon_uses WHERE code=?").bind(code),
   env.DB.prepare("DELETE FROM coupons WHERE code=?").bind(code)
  ]);
  return json({ok:true,deleted:true,archivedUsageCount})
 }
 if(path[0]==="coupons"&&path[1]&&m==="DELETE"){
  const code=String(path[1]).toUpperCase();
  const result=await env.DB.prepare("UPDATE coupons SET active=0 WHERE code=? AND active<>0").bind(code).run();
  if(!result.meta?.changes)return fail("کد تخفیف پیدا نشد یا قبلاً غیرفعال شده است",404);
  await env.DB.prepare("INSERT INTO admin_audit(actor,action,target_id,details_json) VALUES(?,?,?,?)").bind("admin","coupon_deactivate",code,JSON.stringify({deactivatedAt:new Date().toISOString()})).run();
  return json({ok:true})
 }
 if(path[0]==="backup"&&m==="GET"){
  const wanted=(new URL(req.url).searchParams.get("statuses")||"delivered,cancelled").split(",").filter(s=>statusSet.has(s));
  if(!wanted.length)return fail("وضعیت سفارش انتخاب نشده");
  const totalRow=await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE status IN ("+wanted.map(() => "?").join(",")+")").bind(...wanted).first();
  const totalEligibleOrders=Number(totalRow?.n||0);
  const rows=await env.DB.prepare("SELECT * FROM orders WHERE status IN ("+wanted.map(() => "?").join(",")+") ORDER BY created_at LIMIT 50").bind(...wanted).all();
  const orderRows=rows.results||[],ids=orderRows.map(o=>o.id);
  if(!ids.length)return fail("برای این وضعیت‌ها سفارشی برای بکاپ وجود ندارد",404);
  const mark=ids.map(()=>"?").join(",");
  const [assetResult,historyResult]=await Promise.all([
   env.DB.prepare("SELECT * FROM order_assets WHERE order_id IN ("+mark+")").bind(...ids).all(),
   env.DB.prepare("SELECT * FROM order_status_history WHERE order_id IN ("+mark+") ORDER BY changed_at").bind(...ids).all()
  ]);
  const orderAssets=assetResult.results||[],totalBytes=orderAssets.reduce((sum,a)=>sum+Number(a.size_bytes||0),0);
  if(totalBytes>30*1024*1024)return fail("حجم فایل‌های انتخاب‌شده برای یک بکاپ بیشتر از ۳۰ مگابایت است؛ وضعیت‌ها را جداگانه بکاپ بگیر.",413);
  const chunksByAsset=new Map(),assets=[];
  const fileAssetRows=orderAssets.filter(item=>item.content_type);
  for(let offset=0;offset<fileAssetRows.length;offset+=80){
   const group=fileAssetRows.slice(offset,offset+80),marks=group.map(()=>"?").join(",");
   const chunkResult=await env.DB.prepare("SELECT asset_id,chunk_index,chunk_data FROM order_asset_chunks WHERE asset_id IN ("+marks+") ORDER BY asset_id,chunk_index").bind(...group.map(item=>item.id)).all();
   for(const row of chunkResult.results||[]){const piece=row.chunk_data instanceof Uint8Array?row.chunk_data:new Uint8Array(row.chunk_data);if(!chunksByAsset.has(row.asset_id))chunksByAsset.set(row.asset_id,[]);chunksByAsset.get(row.asset_id).push(piece);}
  }
  for(const item of fileAssetRows){
   const parts=chunksByAsset.get(item.id)||[],length=parts.reduce((sum,p)=>sum+p.byteLength,0),bytes=new Uint8Array(length);
   let pos=0;for(const part of parts){bytes.set(part,pos);pos+=part.byteLength;}
   if(length)assets.push({assetId:item.id,assetName:item.asset_name,assetType:item.asset_type,contentType:item.content_type,base64:b64(bytes.buffer)});
  }
  const orders=orderRows.map(o=>({...o,product:JSON.parse(o.product_json),pricing:JSON.parse(o.pricing_json),assets:orderAssets.filter(a=>a.order_id===o.id),history:(historyResult.results||[]).filter(h=>h.order_id===o.id)}));
  const [coupons,uses,settings,audit]=await Promise.all([
   env.DB.prepare("SELECT * FROM coupons").all(),env.DB.prepare("SELECT * FROM coupon_uses").all(),
   env.DB.prepare("SELECT * FROM settings").all(),env.DB.prepare("SELECT * FROM admin_audit ORDER BY created_at DESC LIMIT 1000").all()
  ]);
  const token=rid(24);
  await env.DB.prepare("INSERT INTO backup_runs(token,statuses_json,order_ids_json) VALUES(?,?,?)").bind(token,JSON.stringify(wanted),JSON.stringify(ids)).run();
  return json({kind:"choqamodern-backup-v1",generatedAt:new Date().toISOString(),backupToken:token,statuses:wanted,orders,coupons:coupons.results||[],couponUses:uses.results||[],settings:settings.results||[],adminAudit:audit.results||[],assets,totalAssetBytes:totalBytes,totalEligibleOrders,batchLimit:50,hasMore:totalEligibleOrders>orders.length,warning:"این فایل شامل اطلاعات شخصی مشتریان و فایل‌های اصلی چاپ است؛ محرمانه نگه دارید."})
 }
 if(path[0]==="purge"&&m==="POST"){const b=await req.json();if(b.confirm!==true||!b.backupToken)return fail("تأیید و توکن بکاپ لازم است");const run=await env.DB.prepare("SELECT * FROM backup_runs WHERE token=? AND used=0 AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')").bind(b.backupToken).first();if(!run)return fail("بکاپ معتبر نیست یا بیش از ۷ روز از آن گذشته است",409);const allowed=JSON.parse(run.statuses_json),ids=JSON.parse(run.order_ids_json||"[]");if(!Array.isArray(b.statuses)||b.statuses.some(s=>!allowed.includes(s)))return fail("وضعیت انتخابی در بکاپ وجود ندارد");let deleted=0;for(const id of ids){const o=await env.DB.prepare("SELECT id,status FROM orders WHERE id=?").bind(id).first();if(!o||!b.statuses.includes(o.status))continue;await env.DB.prepare("DELETE FROM order_asset_chunks WHERE asset_id IN (SELECT id FROM order_assets WHERE order_id=?)").bind(id).run();await env.DB.prepare("DELETE FROM order_assets WHERE order_id=?").bind(id).run();const uses=await env.DB.prepare("SELECT code FROM coupon_uses WHERE order_id=?").bind(id).all();for(const u of uses.results||[])await env.DB.prepare("UPDATE coupons SET used_count=MAX(0,used_count-1) WHERE code=?").bind(u.code).run();await env.DB.prepare("DELETE FROM orders WHERE id=?").bind(id).run();deleted++}await env.DB.prepare("UPDATE backup_runs SET used=1 WHERE token=?").bind(b.backupToken).run();await env.DB.prepare("INSERT INTO admin_audit(actor,action,details_json) VALUES(?,?,?)").bind("cloudflare-access","purge_after_backup",JSON.stringify({statuses:b.statuses,deleted})).run();return json({ok:true,deleted})}
 return fail("مسیر مدیریت پیدا نشد",404)
}
export async function onRequest({request,env,params}){
 const path=String(params.path||"").split("/").filter(Boolean);
 try{if(path[0]==="admin")return adminApi(path.slice(1),request,env);if(path[0]==="auth")return authApi(path.slice(1).join("/"),request,env);return await publicApi(path.join("/"),request,env)}catch(e){console.error("ChoqaModern API",e);return fail("عملیات انجام نشد؛ تنظیمات سرور و دیتابیس را بررسی کنید",500)}
}
