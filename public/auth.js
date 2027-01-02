'use strict';
// Supabase Auth and PostgREST RPC adapter. No secrets or passwords persisted.
// Session tokens and cache key are tab-scoped; offline reads end at token expiry.
(function(){
const config=window.LOAN_AUTH_CONFIG||{};
const SESSION='ll-auth-session-v1', CACHE_DB='loanLedgerCloudCache', CACHE_SCOPE_VERSION='manager-borrower-scope-v2', MAX_CACHE_MS=60*60*1000;
let session=null, refreshing=null, offline=false, generation=0;
const apiUrl=String(config.url||'').replace(/\/$/,'');
const configured=/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(apiUrl)&&/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.key||'');
class AuthError extends Error{constructor(message,status=0){super(message);this.status=status;}}
function restore(){try{return JSON.parse(sessionStorage.getItem(SESSION)||'null');}catch{return null;}}
function persist(){if(session)sessionStorage.setItem(SESSION,JSON.stringify(session));else sessionStorage.removeItem(SESSION);}
function expires(s){return Number(s?.expiresAt)||0;}
function validSession(s){return Boolean(s?.accessToken&&s?.refreshToken&&s?.userId&&s?.cacheKey&&expires(s)>Date.now());}
async function request(path,{method='POST',body,token}={}){
 if(!configured)throw new AuthError('Supabase configuration unavailable.');
 let res;
 try{res=await fetch(apiUrl+path,{method,headers:{apikey:config.key,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'});}
 catch{throw new AuthError('Network unavailable. Reconnect and try again.');}
 const data=await res.json().catch(()=>null);
 if(!res.ok)throw new AuthError(data?.msg||data?.message||data?.error_description||'Request failed ('+res.status+').',res.status);
 return data;
}
function rawKey(){return Array.from(crypto.getRandomValues(new Uint8Array(32)));}
function adopt(data,previous=null){
 if(!data?.access_token||!data?.refresh_token||!data?.user?.id)throw new AuthError('No verified login session returned.');
 session={accessToken:data.access_token,refreshToken:data.refresh_token,userId:data.user.id,email:data.user.email||'',
 expiresAt:Date.now()+Math.max(0,Number(data.expires_in)||0)*1000, cacheKey:previous?.userId===data.user.id?previous.cacheKey:rawKey()};
 persist();offline=false;
}
async function login(email,password){const g=++generation;const data=await request('/auth/v1/token?grant_type=password',{body:{email,password}});if(g!==generation)throw new AuthError('Sign-in interrupted');adopt(data);return context();}
function redirect(){return window.location.origin+window.location.pathname;}
async function signup(email,password){await request('/auth/v1/signup?redirect_to='+encodeURIComponent(redirect()),{body:{email,password}});}
async function recover(email){await request('/auth/v1/recover?redirect_to='+encodeURIComponent(redirect()),{body:{email}});}
function callback(){
 const params=new URLSearchParams(location.hash.slice(1));
 if(!params.has('access_token')&&!params.has('error'))return null;
 const token=params.get('type')==='recovery'?params.get('access_token'):null;
 history.replaceState(null,'',location.pathname+location.search);
 return {token,error:params.has('error')?'The email link is invalid or expired. Request a new one.':null};
}
async function reset(token,password){await request('/auth/v1/user',{method:'PUT',token,body:{password}});}
async function ensureToken(force=false){
 if(!session)throw new AuthError('Please sign in.',401);
 if(!force&&expires(session)>Date.now()+30000)return session.accessToken;
 if(!refreshing){
 const g=generation, previous=session;
 refreshing=request('/auth/v1/token?grant_type=refresh_token',{body:{refresh_token:previous.refreshToken}}).then(data=>{
 if(g!==generation)throw new AuthError('Session ended',401);adopt(data,previous);return session.accessToken;
 }).finally(()=>refreshing=null);
 }
 return refreshing;
}
async function rpc(name,args={}){
 const g=generation;let token=await ensureToken();
 let value;
 try{value=await request('/rest/v1/rpc/'+name,{body:args,token});}
 catch(e){if(e.status!==401)throw e;token=await ensureToken(true);value=await request('/rest/v1/rpc/'+name,{body:args,token});}
 if(g!==generation)throw new AuthError('Session ended',401);
 return value;
}
async function context(){const result=await rpc('ll_context');if(!result||result.userId!==session?.userId)throw new AuthError('Account not registered.',403);return result;}
function openCache(){return new Promise((resolve,reject)=>{const req=indexedDB.open(CACHE_DB,1);req.onupgradeneeded=()=>req.result.createObjectStore('snapshots',{keyPath:'id'});req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
async function cacheTx(mode,fn){
 const db=await openCache();try{return await new Promise((resolve,reject)=>{const tx=db.transaction('snapshots',mode);let value;
 const req=fn(tx.objectStore('snapshots'));req.onsuccess=()=>value=req.result;tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(tx.error||new Error('Cache transaction aborted'));});}finally{db.close();}
}
const cacheId=s=>apiUrl+'|'+s.userId+'|'+CACHE_SCOPE_VERSION;
async function key(s){return crypto.subtle.importKey('raw',new Uint8Array(s.cacheKey),'AES-GCM',false,['encrypt','decrypt']);}
async function cacheWrite(ctx,data){
 const s=session;if(!validSession(s)||!ctx?.active||ctx.userId!==s.userId)return;
 const iv=crypto.getRandomValues(new Uint8Array(12));const id=cacheId(s);const savedAt=Date.now();
 const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(id)},await key(s),new TextEncoder().encode(JSON.stringify({ctx,data,savedAt})));
 if(s!==session)return;
 await cacheTx('readwrite',store=>store.put({id,iv,cipher:encrypted}));
}
async function cacheRead(){
 const s=session;if(!validSession(s))throw new AuthError('Sign in online to access your ledger.',401);
 const id=cacheId(s);const v=await cacheTx('readonly',store=>store.get(id));if(!v)throw new AuthError('No offline data available.');
 const decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv:v.iv,additionalData:new TextEncoder().encode(id)},await key(s),v.cipher);
 const result=JSON.parse(new TextDecoder().decode(decrypted));if(s!==session||result.ctx.userId!==s.userId||!result.ctx.active||result.savedAt<Date.now()-MAX_CACHE_MS)throw new AuthError('Offline access expired.',401);
 offline=true;return result;
}
async function logout(){
 const s=session;generation++;session=null;offline=false;persist();
 if(s){try{await cacheTx('readwrite',store=>store.delete(cacheId(s)));}catch{}try{await request('/auth/v1/logout',{token:s.accessToken});}catch{}}
}
function load(){session=restore();return Boolean(session?.accessToken&&session?.refreshToken&&session?.userId);}
function role(ctx,r){return Boolean(ctx?.active&&ctx.roles.includes(r));}
function staff(ctx){return role(ctx,'admin')||role(ctx,'manager');}
function canLend(ctx,lender){return staff(ctx)||(role(ctx,'lender')&&ctx.personId===lender);}
function canRepay(ctx,loan){return Boolean(loan&&(role(ctx,'admin')||(role(ctx,'manager')&&(ctx.managedBorrowers||[]).includes(loan.borrowerId))||(role(ctx,'lender')&&ctx.personId===loan.lenderId)||(role(ctx,'borrower')&&ctx.personId===loan.borrowerId)));}
function diff(before,after){
 const changed=(store)=>after[store].filter(x=>{const p=before[store].find(y=>y.id===x.id);return !p||JSON.stringify(p)!==JSON.stringify(x);});
 const removed=(store)=>before[store].filter(x=>!after[store].some(y=>y.id===x.id));
 if(removed('persons').length)throw Error('People cannot be deleted.');
 return {persons:changed('persons'),loans:changed('loans'),payments:changed('payments'),deleteLoans:removed('loans').map(x=>x.id),deletePayments:removed('payments').map(x=>x.id)};
}
window.LoanAuth={configured,login,signup,recover,callback,reset,load,logout,context,rpc,cacheWrite,cacheRead,role,staff,canLend,canRepay,diff,validSession,
 get offline(){return offline;},markOnline(){offline=false;},get userId(){return session?.userId;},get expiresAt(){return expires(session);}};
})();
