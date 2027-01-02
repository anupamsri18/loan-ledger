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
