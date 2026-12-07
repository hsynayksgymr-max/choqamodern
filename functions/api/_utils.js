const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const fail=(message,status=400)=>json({error:message},status);
const rid=(n=16)=>[...crypto.getRandomValues(new Uint8Array(n))].map(x=>x.toString(16).padStart(2,"0")).join("");
const setting=async(db,key,fallback=null)=>{const r=await db.prepare("SELECT value_json FROM settings WHERE key=?").bind(key).first();if(!r)return fallback;try{return JSON.parse(r.value_json)}catch{return fallback}};
const saveSetting=async(db,key,value)=>db.prepare("INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").bind(key,JSON.stringify(value)).run();
const hash=async s=>{const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")};
const b64=buf=>{let s="";const a=new Uint8Array(buf);for(let i=0;i<a.length;i+=0x8000)s+=String.fromCharCode(...a.subarray(i,i+0x8000));return btoa(s)};


const hexBytes=value=>Uint8Array.from(value.match(/.{2}/g)||[],byte=>parseInt(byte,16));
const toHex=bytes=>[...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
async function passwordDigest(password,saltHex){
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt:hexBytes(saltHex),iterations:180000,hash:"SHA-256"},key,256);
 return toHex(bits);
}
async function createAdminAuth(password){
 const salt=rid(16);
 return {username:"admin",salt,hash:await passwordDigest(password,salt),updatedAt:new Date().toISOString()};
}
async function checkAdminPassword(password,auth){
 if(!auth?.salt||!auth?.hash)return false;
 const candidate=await passwordDigest(password,auth.salt);
 return crypto.subtle.timingSafeEqual ? crypto.subtle.timingSafeEqual(hexBytes(candidate),hexBytes(auth.hash)) : candidate===auth.hash;
}
async function createAdminSession(auth){
 const expires=Date.now()+8*60*60*1000,nonce=rid(16),payload=expires+"."+nonce;
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(auth.salt+":"+auth.hash),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const mac=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(payload));
 return {token:payload+"."+toHex(mac),expires};
}
async function verifyAdminSession(request,db){
 try{
  const cookies=request.headers.get("Cookie")||"";
  const token=(cookies.match(/(?:^|;\\s*)cm_admin_session=([^;]+)/)||[])[1];
  if(!token)return false;
  const [expText,nonce,signature]=token.split(".");
  const expires=Number(expText);if(!Number.isFinite(expires)||expires<Date.now()||!nonce||!signature)return false;
  const auth=await setting(db,"admin_auth",null);if(!auth?.salt||!auth?.hash)return false;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(auth.salt+":"+auth.hash),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  return await crypto.subtle.verify("HMAC",key,hexBytes(signature),new TextEncoder().encode(expText+"."+nonce));
 }catch{return false}
}
const adminCookie=(token,maxAge=28800)=>"cm_admin_session="+(token||"")+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+maxAge;
export {json,fail,rid,setting,saveSetting,hash,b64,passwordDigest,createAdminAuth,checkAdminPassword,createAdminSession,verifyAdminSession,adminCookie};
