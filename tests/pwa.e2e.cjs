// Optional real Chromium check, run with Playwright installed (see docs/PWA.md).
// Uses a temporary local release and synthetic records, never production data.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {execFileSync}=require('node:child_process');
const root=path.join(__dirname,'..');
(async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'loan-pwa-e2e-'));
  const web=path.join(tmp,'public');
  fs.cpSync(path.join(root,'public'),web,{recursive:true});
  fs.copyFileSync(path.join(root,'prepare-pwa.cjs'),path.join(tmp,'prepare-pwa.cjs'));
  const build=()=>execFileSync(process.execPath,[path.join(tmp,'prepare-pwa.cjs')]);
  build();
  const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'};
  const server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://localhost').pathname;
    const file=path.join(web,name==='/'?'index.html':name.slice(1));
    if(!file.startsWith(web+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache'});
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const base='http://127.0.0.1:'+server.address().port;
    let page=await context.newPage();
    await page.goto(base);
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    await page.locator('#install-dialog').waitFor({state:'visible'});
    await page.locator('#install-dismiss').click();
    await page.locator('#install-app').click();
    await page.locator('#install-dialog').waitFor({state:'visible'});
    await page.locator('#install-dismiss').click();
    await page.locator('#person-name').fill('PWA synthetic lender');
    await page.locator('#person-mobile').fill('9999999998');
    await page.locator('#person-save').click();
    await page.locator('#lenderId option').filter({hasText:'PWA synthetic lender'}).waitFor({state:'attached'});
    await page.locator('#person-name').fill('PWA synthetic borrower');
    await page.locator('#person-mobile').fill('9999999999');
    await page.locator('#person-save').click();
    await page.locator('#borrowerId option').filter({hasText:'PWA synthetic borrower'}).waitFor({state:'attached'});
    await page.locator('#lenderId').selectOption({label:'PWA synthetic lender · 9999999998'});
    await page.locator('#borrowerId').selectOption({label:'PWA synthetic borrower · 9999999999'});
    await page.locator('#amount').fill('100000');
    await page.locator('#rate').fill('2');
    await page.locator('#startDate').fill('2026-01-01');
    await page.locator('#saveBtn').click();
    await page.getByText('PWA synthetic lender → PWA synthetic borrower',{exact:true}).waitFor();
    await context.setOffline(true);
    await page.reload();
    await page.getByText('PWA synthetic lender → PWA synthetic borrower',{exact:true}).waitFor();
    await page.getByText('Offline — records stay on this device.',{exact:false}).waitFor();
    // Update release while the original client is open. Keep it waiting until
    // the client closes, then confirm the new release and previous records.
    await context.setOffline(false);
    fs.appendFileSync(path.join(web,'index.html'),'<!-- PWA update test -->');
    build();
    await page.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistration(); await r.update();});
    await page.waitForFunction(async()=>Boolean((await navigator.serviceWorker.getRegistration()).waiting));
    await page.getByText('Update ready.',{exact:false}).waitFor();
    await page.close();
    page=await context.newPage();
    await page.goto(base);
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
    await page.getByText('PWA synthetic lender → PWA synthetic borrower',{exact:true}).waitFor();
    assert.ok(await page.evaluate(async()=>Boolean(await navigator.serviceWorker.getRegistration())));
    console.log('PASS: mobile install help, offline reload, local data, and waiting-worker update');
    await context.close();
  } finally {
    if(browser)await browser.close();
    server.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
