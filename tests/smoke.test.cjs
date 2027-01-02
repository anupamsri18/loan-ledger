const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root,'public/app.js'),'utf8');
const html = fs.readFileSync(path.join(root,'public/index.html'),'utf8');

test('static deployment references existing assets', () => {
  for (const name of ['styles.css','app.js']) {
    assert.ok(html.includes('./'+name));
    assert.ok(fs.statSync(path.join(root,'public',name)).size > 0);
  }
  for (const match of src.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)) {
    assert.ok(html.includes('id="'+match[1]+'"'), 'DOM id '+match[1]);
  }
});

const fields = new Map();
const document={ getElementById(id){if(!fields.has(id)) fields.set(id,{});return fields.get(id);} };
const ctx = vm.createContext({Date,document,window:{},localStorage:{getItem(){return null;}},console});
vm.runInContext(src, ctx);
function summary(startDate, asOfDate, payments=[], rateType='month', rate=2) {
  return ctx.getLoanSummary({amount:100000,rate,rateType,startDate,payments},asOfDate);
}
function near(actual, expected) {
  assert.ok(Math.abs(actual-expected)<1e-8, `Expected ${expected}, received ${actual}`);
}
test('same-date monthly anniversaries across 28, 29, 30 and 31 day months', () => {
  for (const [start,end] of [
    ['2026-02-15','2026-03-15'],
    ['2028-02-15','2028-03-15'],
    ['2026-04-15','2026-05-15'],
    ['2026-01-15','2026-02-15'],
    ['2026-12-15','2027-01-15']
  ]) near(summary(start,end).totalInterestAccrued,2000);
});
test('month-end clamping respects leap years and returns to original start day', () => {
  for(const [start,end,months] of [
    ['2026-01-31','2026-02-28',1],
    ['2028-01-31','2028-02-29',1],
    ['2026-01-31','2026-03-31',2],
    ['2026-01-30','2026-03-30',2],
    ['2026-01-29','2026-03-29',2],
    ['2026-08-31','2026-09-30',1]
  ]) near(summary(start,end).totalInterestAccrued,2000*months);
});
test('partial month uses actual days in the anchored billing cycle', () => {
  near(summary('2026-01-15','2026-01-30').totalInterestAccrued,2000*15/31);
  near(summary('2026-01-31','2026-03-15').totalInterestAccrued,2000*(1+15/31));
  near(summary('2026-02-15','2026-03-01').totalInterestAccrued,1000);
});
test('reducing balance with repayment on anniversary', () => {
  const result = summary('2026-01-31','2026-03-31',[{date:'2026-02-28',principalPaid:20000,interestPaid:2000}]);
  near(result.currentPrincipal,80000);
  near(result.totalInterestAccrued,3600);
  near(result.interestDue,1600);
});
test('mid-cycle payment does not reset anniversary or double count interest', () => {
  const result=summary('2026-02-15','2026-03-15',[{date:'2026-03-01',principalPaid:20000,interestPaid:1000}]);
  near(result.currentPrincipal,80000);
  near(result.totalInterestAccrued,1800);
  near(result.interestDue,800);
  const interestOnly=summary('2026-02-15','2026-03-15',[{date:'2026-03-01',principalPaid:0,interestPaid:500}]);
  near(interestOnly.totalInterestAccrued,2000);
});
test('same day, future start and future payments do not accrue early', () => {
  near(summary('2026-02-15','2026-02-15').totalInterestAccrued,0);
  near(summary('2026-02-15','2026-02-14').totalInterestAccrued,0);
  const result=summary('2026-02-15','2026-03-15',[{date:'2026-03-16',principalPaid:20000,interestPaid:2000}]);
  near(result.currentPrincipal,100000);
  near(result.totalInterestAccrued,2000);
  near(result.totalInterestPaid,0);
});
test('annual interest retains 365-day basis', () => {
  near(summary('2026-01-01','2027-01-01',[],'year',12).totalInterestAccrued,12000);
  near(summary('2026-01-01','2026-01-31',[],'year',12).totalInterestAccrued,12000*30/365);
});
test('interest stops accruing when principal is paid in full', () => {
  const result=summary('2026-02-15','2026-04-15',[{date:'2026-03-15',principalPaid:100000,interestPaid:0}]);
  near(result.currentPrincipal,0);
  near(result.interestDue,2000);
});

test('PWA manifest, icons and shell assets are valid and present', () => {
  const dir = path.join(root,'public');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir,'manifest.webmanifest'),'utf8'));
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.start_url,'./');
  assert.equal(manifest.scope,'./');
  const sw = fs.readFileSync(path.join(dir,'sw.js'),'utf8');
  for (const file of ['index.html','styles.css','app.js','pwa.js','manifest.webmanifest','icon-192.png','icon-512.png','icon-180.png']) {
    assert.ok(fs.statSync(path.join(dir,file)).size > 0);
    assert.ok(sw.includes("'./"+file+"'"), 'precache '+file);
  }
  for (const icon of manifest.icons) {
    const png = fs.readFileSync(path.join(dir,icon.src));
    const [w,h] = icon.sizes.split('x').map(Number);
    assert.equal(png.readUInt32BE(16),w);
    assert.equal(png.readUInt32BE(20),h);
  }
  for (const id of ['install-app','install-dialog','install-confirm','install-dismiss','install-instructions','pwa-status']) {
    assert.ok(html.includes('id="'+id+'"'),id);
  }
  assert.ok(html.includes('rel="manifest"'));
});

test('PWA release hash is reproducible and changes on application updates', () => {
  const os = require('node:os');
  const {execFileSync}=require('node:child_process');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'loan-pwa-'));
  try {
    fs.cpSync(path.join(root,'public'),path.join(temp,'public'),{recursive:true});
    fs.copyFileSync(path.join(root,'prepare-pwa.cjs'),path.join(temp,'prepare-pwa.cjs'));
    const build=()=>execFileSync(process.execPath,[path.join(temp,'prepare-pwa.cjs')],{encoding:'utf8'}).trim();
    const first=build();
    assert.match(first,/PWA shell release: [0-9a-f]{20}/);
    assert.equal(build(),first);
    fs.appendFileSync(path.join(temp,'public','app.js'),'\n// release test\n');
    assert.notEqual(build(),first);
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
});

function relationshipFixture(){
  return {persons:[{id:'a',name:'Amit',mobile:'9000000001'},{id:'b',name:'Rahul',mobile:'9000000002'},{id:'c',name:'Neha',mobile:''}],
    loans:[{id:'ab',loanNumber:'LN-1001',lenderId:'a',borrowerId:'b',amount:100000,rate:2,rateType:'month',startDate:'2026-01-01',createdAt:1},
      {id:'bc',loanNumber:'LN-1002',lenderId:'b',borrowerId:'c',amount:50000,rate:1,rateType:'month',startDate:'2026-01-01',createdAt:2},
      {id:'ba',loanNumber:'LN-1003',lenderId:'b',borrowerId:'a',amount:20000,rate:2,rateType:'month',startDate:'2026-01-01',createdAt:3}],
    payments:[{id:'p1',loanId:'ab',date:'2026-02-01',principalPaid:10000,interestPaid:2000,note:'Test'}],meta:[]};
}
test('same person can be borrower and lender including reciprocal loans',()=>{
  const data=relationshipFixture();
  ctx.validateSnapshot(data);
  const a=ctx.personSummary(data,'a','2026-03-01');
  const b=ctx.personSummary(data,'b','2026-03-01');
  assert.equal(a.lent,90000);assert.equal(a.borrowed,20000);
  assert.equal(b.borrowed,90000);assert.equal(b.lent,70000);
  assert.equal(b.lendingCount,2);assert.equal(b.borrowingCount,1);
});
test('self loans, missing parties and orphan payments are rejected',()=>{
  const data=relationshipFixture();
  assert.throws(()=>ctx.validateLoan(data,{...data.loans[0],borrowerId:'a'}),/different people/);
  assert.throws(()=>ctx.validateLoan(data,{...data.loans[0],lenderId:'missing'}),/existing person/);
  assert.throws(()=>ctx.validatePayment(data,{...data.payments[0],loanId:'missing'}),/Invalid payment/);
});
test('migration preserves prior loans and payments with explicitly unassigned lender',()=>{
  const original=[{id:123,loanNumber:'LN-1001',name:'Rahul',mobile:'9000000002',amount:100000,rate:2,rateType:'month',startDate:'2026-01-01',payments:[{id:999,date:'2026-02-01',principalPaid:10000,interestPaid:2000,note:'paid'}]},
    {id:124,loanNumber:'LN-1002',name:' Rahul ',mobile:'9000000002',amount:20000,rate:2,rateType:'month',startDate:'2026-01-01',payments:[]}];
  const before=JSON.stringify(original);
  let i=0;
  const data=ctx.legacyToSnapshot(original,[],()=>`pid-${++i}`);
  assert.equal(JSON.stringify(original),before);
  assert.equal(data.persons.length,2);assert.equal(data.loans.length,2);
  assert.equal(data.loans[0].lenderId,'legacy-lender-unassigned');
  assert.equal(data.loans[0].borrowerId,data.loans[1].borrowerId);
  assert.equal(data.payments[0].loanId,data.loans[0].id);
  assert.equal(ctx.personSummary(data,data.loans[0].borrowerId,'2026-03-01').borrowed,110000);
});
test('versioned CSV backup restores both loan directions, payments and standalone people',()=>{
  const data=relationshipFixture();
  data.persons.push({id:'d',name:'=Test, "Quote"',mobile:''});
  const parsed=ctx.decodeBackup(ctx.encodeBackup(data)).data;
  assert.equal(JSON.stringify(parsed.persons),JSON.stringify(data.persons));
  assert.equal(JSON.stringify(parsed.loans),JSON.stringify(data.loans));
  assert.equal(JSON.stringify(parsed.payments),JSON.stringify(data.payments));
  ctx.mergeSnapshots(data,parsed);
  assert.equal(data.loans.length,3);
  parsed.loans[0].amount=1000;
  assert.throws(()=>ctx.mergeSnapshots(data,parsed),/conflict/);
  assert.equal(data.loans[0].amount,100000);
});
test('legacy CSV payload and quoting remain readable',()=>{
  const old={id:123,loanNumber:'LN-1001',name:'Rahul',mobile:'9000000002',amount:100000,rate:2,rateType:'month',startDate:'2026-01-01',payments:[]};
  const csv='Loan ID,APP_BACKUP_DATA\nLN-1001,'+encodeURIComponent(JSON.stringify(old));
  assert.equal(ctx.decodeBackup(csv).legacy[0].name,'Rahul');
});
test('loan counter respects migrated and imported loan numbers',()=>{
  const data=relationshipFixture();data.meta.push({key:'counter',value:1050});
  assert.equal(ctx.nextLoanNumber(data),'LN-1051');
  assert.equal(ctx.nextLoanNumber(data),'LN-1052');
});
