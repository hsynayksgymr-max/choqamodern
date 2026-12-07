const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const fail=(message,status=400)=>json({error:message},status);
const rid=(n=16)=>[...crypto.getRandomValues(new Uint8Array(n))].map(x=>x.toString(16).padStart(2,"0")).join("");
const setting=async(db,key,fallback=null)=>{const r=await db.prepare("SELECT value_json FROM settings WHERE key=?").bind(key).first();if(!r)return fallback;try{return JSON.parse(r.value_json)}catch{return fallback}};
const saveSetting=async(db,key,value)=>db.prepare("INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").bind(key,JSON.stringify(value)).run();
const hash=async s=>{const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("")};
const b64=buf=>{let s="";const a=new Uint8Array(buf);for(let i=0;i<a.length;i+=0x8000)s+=String.fromCharCode(...a.subarray(i,i+0x8000));return btoa(s)};


const toHex=bytes=>[...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
const ADMIN_PASSWORD_ALGORITHM="hmac-sha256-pepper-v1";
async function passwordDigest(password,saltHex,pepper){
 if(typeof pepper!=="string"||pepper.length<64)throw new Error("ADMIN_PASSWORD_PEPPER must be a 64-character secret");
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(pepper),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const data=new TextEncoder().encode("choqamodern-admin-v1:"+saltHex+":"+password);
 return toHex(await crypto.subtle.sign("HMAC",key,data));
}
async function createAdminAuth(password,pepper){
 const salt=rid(16);
 return {username:"admin",algorithm:ADMIN_PASSWORD_ALGORITHM,salt,hash:await passwordDigest(password,salt,pepper),updatedAt:new Date().toISOString()};
}
async function checkAdminPassword(password,auth,pepper){
 if(auth?.algorithm!==ADMIN_PASSWORD_ALGORITHM||! /^[a-f0-9]{32}$/i.test(auth?.salt||"")||! /^[a-f0-9]{64}$/i.test(auth?.hash||""))return false;
 const candidate=await passwordDigest(password,auth.salt,pepper);
 let diff=0;for(let i=0;i<64;i++)diff|=candidate.charCodeAt(i)^auth.hash.toLowerCase().charCodeAt(i);return diff===0;
}
async function createAdminSession(db){
 const token=rid(32);
 const tokenHash=await hash(token);
 const expires=Date.now()+8*60*60*1000;
 await db.prepare("INSERT INTO admin_sessions(token_hash,expires_at) VALUES(?,?)").bind(tokenHash,expires).run();
 return {token,expires};
}
function getAdminCookieToken(request){
 const cookies=request.headers.get("Cookie")||"";
 return (cookies.match(/(?:^|;\s*)cm_admin_session=([^;]+)/)||[])[1]||"";
}
async function verifyAdminSession(request,db){
 try{
  const token=getAdminCookieToken(request);
  if(!/^[a-f0-9]{64}$/i.test(token))return false;
  const tokenHash=await hash(token);
  const row=await db.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash=?").bind(tokenHash).first();
  if(!row)return false;
  if(Number(row.expires_at)<=Date.now()){
   await db.prepare("DELETE FROM admin_sessions WHERE token_hash=?").bind(tokenHash).run();
   return false;
  }
  return true;
 }catch{return false}
}
async function revokeAdminSession(request,db){
 try{
  const token=getAdminCookieToken(request);
  if(/^[a-f0-9]{64}$/i.test(token)){
   await db.prepare("DELETE FROM admin_sessions WHERE token_hash=?").bind(await hash(token)).run();
  }
 }catch{}
}
function sameOriginWriteRequest(request){
 const target=new URL(request.url).origin;
 const origin=request.headers.get("Origin");
 if(origin)return origin===target;
 const referer=request.headers.get("Referer");
 if(!referer)return false;
 try{return new URL(referer).origin===target}catch{return false}
}
const adminCookie=(token,maxAge=28800)=>"cm_admin_session="+(token||"")+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+maxAge;
export {json,fail,rid,setting,saveSetting,hash,b64,passwordDigest,createAdminAuth,checkAdminPassword,createAdminSession,verifyAdminSession,revokeAdminSession,sameOriginWriteRequest,adminCookie};
