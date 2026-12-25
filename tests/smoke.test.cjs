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
test('baseline reducing balance and monthly rate', () => {
  const today = new Date('2026-04-01T00:00:00Z');
  class FixedDate extends Date {
    constructor(...args){super(...(args.length?args:[today.getTime()]));}
  }
  const fields = new Map();
  const document={ getElementById(id){if(!fields.has(id)) fields.set(id,{});return fields.get(id);} };
  const ctx = vm.createContext({Date:FixedDate,document,window:{},localStorage:{getItem(){return null;}},console});
  vm.runInContext(src, ctx);
  const summary=vm.runInContext(`getLoanSummary({amount:100000,rate:2,rateType:'month',startDate:'2026-01-31',payments:[{date:'2026-03-02',principalPaid:20000,interestPaid:2000}]})`,ctx);
  assert.equal(summary.currentPrincipal,80000);
  assert.equal(summary.totalInterestAccrued,3600);
  assert.equal(summary.interestDue,1600);
});
