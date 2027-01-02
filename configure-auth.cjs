'use strict';
const fs=require('node:fs');
const url=process.env.SUPABASE_URL||'';
const key=process.env.SUPABASE_PUBLISHABLE_KEY||'';
if((url||key)&&(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)))throw Error('Invalid Supabase public configuration; never use a secret/service role key.');
if(process.env.CONTEXT==='production'&&(!url||!key))throw Error('Production requires Supabase URL and publishable key.');
fs.writeFileSync('public/auth-config.js','window.LOAN_AUTH_CONFIG = Object.freeze('+JSON.stringify({url,key})+');\n');
console.log(url?'Supabase public configuration prepared.':'Supabase not configured; authentication locked.');
