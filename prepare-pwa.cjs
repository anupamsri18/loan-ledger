// Build-time cache version: changes to any shipped asset generate a fresh shell.
// No secrets, dependencies or user data are involved.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dir = path.join(__dirname, 'public');
const files = ['index.html','styles.css','app.js','auth.js','auth-config.js','pwa.js','manifest.webmanifest','icon-192.png','icon-512.png','icon-180.png','sw.js'];
const hash = crypto.createHash('sha256');
const swPath = path.join(dir, 'sw.js');
const source = fs.readFileSync(swPath, 'utf8');
const canonical = source.replace(/const RELEASE = '[^']+';/, "const RELEASE = 'dev-v1';");
if (!canonical.includes("const RELEASE = 'dev-v1';")) throw new Error('Missing PWA release marker');
for (const file of files) {
  hash.update(file + '\0');
  hash.update(file === 'sw.js' ? canonical : fs.readFileSync(path.join(dir,file)));
}
const release = hash.digest('hex').slice(0, 20);
fs.writeFileSync(swPath, canonical.replace("const RELEASE = 'dev-v1';", `const RELEASE = '${release}';`));
console.log('PWA shell release:', release);
