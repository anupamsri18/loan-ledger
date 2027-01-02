// Loan Ledger — shared person directory and IndexedDB repository.
'use strict';
let currentEditingId = null;
let activePaymentLoanId = null;
let currentEditingPaymentId = null;
let currentEditingPersonId = null;
let state = {persons:[], loans:[], payments:[], meta:[]};
let database = null; // old local database, only for explicit migration
let account = null;
let authMode = "login";
let recoveryToken = null;
const auth = () => window.LoanAuth;
const isStaff = () => auth().staff(account);
const isAdmin = () => auth().role(account,"admin");
const canManagePerson = id => isAdmin()||(auth().role(account,"manager")&&(account?.managedBorrowers||[]).includes(id));
const writer = () => isStaff()||auth().role(account,"lender")||auth().role(account,"borrower");
const loanWriter = () => isStaff()||auth().role(account,"lender");
const onlineWriter = () => writer()&&!auth().offline&&navigator.onLine;
let busy = false;
const LEGACY_LENDER_ID = 'legacy-lender-unassigned';
const DB_NAME = 'loanLedgerRelationships';
const STORES = ['persons','loans','payments','meta'];
const el = id => document.getElementById(id);
const formatCurrency = num => '₹' + Number(num).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const DAY_MS = 86400000;
const calendarDate = value => new Date(value + 'T00:00:00Z');
const formatShortDate = value => value ? value.split('-').reverse().join('/') : '';
const getTodayInputStr = () => {
  const d = new Date();
  return `${String(d.getFullYear()).padStart(4,'0')}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};
const uuid = () => crypto.randomUUID();
const normalName = v => String(v).trim().replace(/\s+/g,' ').toLocaleLowerCase('en-IN');
const safeText = (value, max=200) => {
  if(typeof value !== 'string'|| value.length>max) throw Error('Invalid text field.');
  return value.trim();
};
const validDate = value => typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(calendarDate(value).getTime()) && calendarDate(value).toISOString().slice(0,10)===value;
const validMoney = value => typeof value==='number' && Number.isFinite(value) && value>=0 && value<=1e12 &&
  Math.abs(value*100-Math.round(value*100))<0.01;
const validId = value => typeof value==='string' && /^[a-zA-Z0-9_-]{1,180}$/.test(value);
const personById = (id, data=state) => data.persons.find(p=>p.id===id);
const labelPerson = (id,data=state) => personById(id,data)?.name || 'Unknown person';
const loanPayments = (id,data=state) => data.payments.filter(p=>p.loanId===id);
const fullLoan = (loan,data=state) => ({...loan,payments:loanPayments(loan.id,data)});
const routeLabel = loan => labelPerson(loan.lenderId)+' → '+labelPerson(loan.borrowerId);

  // --- Core Math Logic (Reducing Balance) ---
  // Each anniversary is anchored to the ORIGINAL loan start day.
  // Jan 31 -> Feb 28/29 -> Mar 31 (no permanent February drift).
  function monthAnniversary(start, offset) {
      const date = new Date(start.getTime());
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() + offset);
      const monthEnd = new Date(date.getTime());
      monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
      date.setUTCDate(Math.min(start.getUTCDate(), monthEnd.getUTCDate()));
      return date;
  }

  // Cumulative calendar-month units since origination. Partial periods use
  // elapsed days / actual days between the surrounding anniversaries.
  // Subtracting two cumulative values preserves the same billing cycle
  // across payments, including mid-cycle principal reductions.
  function calendarMonthsElapsed(start, end) {
      if (end <= start) return 0;
      let whole = (end.getUTCFullYear() - start.getUTCFullYear()) * 12
                + end.getUTCMonth() - start.getUTCMonth();
      let previous = monthAnniversary(start, whole);
      if (previous > end) previous = monthAnniversary(start, --whole);
      const next = monthAnniversary(start, whole + 1);
      return whole + (end - previous) / (next - previous);
  }

  function getLoanSummary(record, asOfDate = getTodayInputStr()) {
      let accrued = 0;
      let currentPrin = parseFloat(record.amount);
      const start = calendarDate(record.startDate);
      const cutoff = calendarDate(asOfDate);
      const today = cutoff < start ? start : cutoff;
      let lastDate = start;
      let totalIntPaid = 0;
      const timeFactor = (from, to) => record.rateType === 'month'
          ? calendarMonthsElapsed(start, to) - calendarMonthsElapsed(start, from)
          : (to - from) / DAY_MS / 365;

      const payments = [...(record.payments || [])].sort((a,b) => a.date.localeCompare(b.date));
      for (const p of payments) {
          const pDate = calendarDate(p.date);
          // Exclude payments outside the loan's history as of the selected date.
          if (!Number.isFinite(pDate.getTime()) || pDate < start || pDate > cutoff) continue;
          if (currentPrin > 0) accrued += currentPrin * record.rate * timeFactor(lastDate, pDate) / 100;
          lastDate = pDate;
          totalIntPaid += parseFloat(p.interestPaid || 0);
          currentPrin -= parseFloat(p.principalPaid || 0);
      }

      if (currentPrin > 0) accrued += currentPrin * record.rate * timeFactor(lastDate, today) / 100;

      return {
          currentPrincipal: currentPrin,
          totalInterestAccrued: accrued,
          totalInterestPaid: totalIntPaid,
          interestDue: accrued - totalIntPaid
      };
  }



// --- Domain validation and migration (pure, independent of IndexedDB) ---
function requirePerson(data,id) {
  const person=personById(id,data);
  if(!person) throw Error('Select an existing person.');
  return person;
}
function validatePerson(p) {
  if(!validId(p.id)|| !safeText(p.name) || !/^\d{0,10}$/.test(p.mobile) || (p.mobile && p.mobile.length!==10))
    throw Error('Enter a name and an optional 10-digit mobile number.');
}
function validateLoan(data,loan) {
  requirePerson(data,loan.lenderId); requirePerson(data,loan.borrowerId);
  if(loan.lenderId===loan.borrowerId) throw Error('Lender and borrower must be different people.');
  if(loan.borrowerId===LEGACY_LENDER_ID) throw Error('Select an actual borrower.');
  if(!validId(loan.id)||!safeText(loan.loanNumber)||!validMoney(loan.amount)||loan.amount<=0||
     !validMoney(loan.rate)||!['month','year'].includes(loan.rateType)||!validDate(loan.startDate))
    throw Error('Enter valid loan amount, rate and start date.');
}
function validatePayment(data,p) {
  const loan=data.loans.find(l=>l.id===p.loanId);
  if(!loan||!validId(p.id)||!validDate(p.date)||p.date<loan.startDate||
     !validMoney(p.principalPaid)||!validMoney(p.interestPaid)||
     p.principalPaid+p.interestPaid<=0) throw Error('Invalid payment details or loan reference.');
  safeText(p.note,1000);
}
function validateSnapshot(data,{legacy=false}={}) {
  for(const name of ['persons','loans','payments']) {
    if(!Array.isArray(data[name])||data[name].length>100000) throw Error('Invalid or oversized backup.');
    const ids=new Set();
    for(const row of data[name]) {
      if(!row||typeof row!=='object'||!validId(row.id)||ids.has(row.id)) throw Error('Missing or duplicate record ID.');
      ids.add(row.id);
    }
  }
  for(const p of data.persons) validatePerson(p);
  const displayNumbers=new Set();
  for(const l of data.loans) {
    validateLoan(data,l);
    if(displayNumbers.has(l.loanNumber)) throw Error('Duplicate display loan number; review the backup.');
    displayNumbers.add(l.loanNumber);
  }
  for(const p of data.payments) validatePayment(data,p);
  // Old beta allowed overpayments. Preserve legacy history, never silently change it.
  if(!legacy) for(const l of data.loans) {
    const paid=loanPayments(l.id,data).reduce((s,p)=>s+Math.round(p.principalPaid*100),0);
    if(paid>Math.round(l.amount*100)) throw Error('Principal repayment exceeds loan amount.');
  }
}
function legacyToSnapshot(records, existingPersons=[], newId=uuid) {
  if(!Array.isArray(records)) throw Error('Invalid legacy data.');
  const out={persons:[...existingPersons],loans:[],payments:[]};
  if(records.length&&!personById(LEGACY_LENDER_ID,out)) out.persons.push({id:LEGACY_LENDER_ID,name:'Unassigned legacy lender',mobile:''});
  for(const r of records) {
    if(!r||typeof r.name!=='string'||!r.name.trim()||!/^\d{1,30}$/.test(String(r.id))||
       typeof r.loanNumber!=='string'||!Array.isArray(r.payments||[])) throw Error('Invalid legacy loan: original backup retained.');
    const name=safeText(r.name), mobile=String(r.mobile||'').trim();
    let person=out.persons.find(p=>p.id!==LEGACY_LENDER_ID&&normalName(p.name)===normalName(name)&&p.mobile===mobile);
    if(!person){person={id:newId(),name,mobile};out.persons.push(person);}
    const id='legacy-loan-'+r.id;
    out.loans.push({id,loanNumber:r.loanNumber,lenderId:LEGACY_LENDER_ID,borrowerId:person.id,
      amount:Number(r.amount),rate:Number(r.rate),rateType:r.rateType,startDate:r.startDate,createdAt:Number(r.id)});
    for(const p of r.payments||[]) {
      if(!/^\d{1,30}$/.test(String(p.id))) throw Error('Invalid legacy payment ID.');
      out.payments.push({id:id+'-pay-'+p.id,loanId:id,date:p.date,principalPaid:Number(p.principalPaid||0),
        interestPaid:Number(p.interestPaid||0),note:String(p.note||'')});
    }
  }
  validateSnapshot(out,{legacy:true});
  return out;
}
function personSummary(data,id,asOfDate=getTodayInputStr()) {
  const result={lent:0,borrowed:0,lendingCount:0,borrowingCount:0};
  for(const l of data.loans) {
    if(l.lenderId===id||l.borrowerId===id) {
      const amount=getLoanSummary(fullLoan(l,data),asOfDate).currentPrincipal;
      if(l.lenderId===id){result.lent+=amount;result.lendingCount++;}
      if(l.borrowerId===id){result.borrowed+=amount;result.borrowingCount++;}
    }
  }
  return result;
}
function nextLoanNumber(data) {
  const max=data.loans.reduce((n,l)=>Math.max(n,Number(/^LN-(\d+)$/.exec(l.loanNumber)?.[1]||0)),1000);
  const meta=data.meta.find(r=>r.key==='counter');
  const next=Math.max(max,Number(meta?.value)||1000)+1;
  if(!Number.isSafeInteger(next)) throw Error('Loan counter exceeds limits.');
  if(meta) meta.value=next; else data.meta.push({key:'counter',value:next});
  return 'LN-'+next;
}
function mergeSnapshots(data,incoming) {
  validateSnapshot(incoming,{legacy:true});
  for(const store of ['persons','loans','payments']) {
    for(const row of incoming[store]) {
      const prev=data[store].find(r=>r.id===row.id);
      // No silent overwrites of money or identity records.
      if(prev) {
        const keys=Object.keys({...prev,...row}).sort();
        if(keys.some(k=>prev[k]!==row[k])) throw Error('Backup conflict for '+store+'; no changes were saved.');
      } else data[store].push(row);
    }
  }
  validateSnapshot(data,{legacy:true});
}
function csvCell(v) {
  let str=String(v??'');
  if(/^[\t\r\n ]*[=+@-]/.test(str)) str="'"+str;
  return '"'+str.replace(/"/g,'""')+'"';
}
function parseCSV(text) {
  const rows=[]; let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if(quoted) {if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"')quoted=false;else field+=c;}
    else if(c==='"'&&field==='')quoted=true;
    else if(c===','){row.push(field);field='';}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);rows.push(row);row=[];field='';}
    else field+=c;
  }
  if(quoted)throw Error('Malformed CSV.');
  if(field||row.length){row.push(field);rows.push(row);}
  return rows;
}
function decodeBackup(text) {
  const rows=parseCSV(text.replace(/^\uFEFF/,''));
  const idx=rows[0]?.indexOf('APP_BACKUP_DATA');
  if(idx===undefined||idx<0) throw Error('Not a Loan Ledger backup.');
  const payloads=rows.slice(1).filter(r=>r[idx]).map(r=>JSON.parse(decodeURIComponent(r[idx])));
  if(payloads.length===1&&payloads[0].format==='loan-ledger-v2') {
    const p=payloads[0];
    // Only explicitly supported fields; reject malformed references and mixed backup formats.
    const required=(arr,keys)=>{if(!Array.isArray(arr))throw Error('Invalid backup.');return arr.map(row=>Object.fromEntries(keys.map(key=>[key,row[key]])));};
    const data={persons:required(p.persons,['id','name','mobile']),
      loans:required(p.loans,['id','loanNumber','lenderId','borrowerId','amount','rate','rateType','startDate','createdAt']),
      payments:required(p.payments,['id','loanId','date','principalPaid','interestPaid','note'])};
    validateSnapshot(data,{legacy:true});
    return {data};
  }
  if(!payloads.length||payloads.some(p=>p.format)) throw Error('Invalid or mixed backup format.');
  return {legacy:payloads};
}
function encodeBackup(data) {
  const rows=[['Loan ID','Lender','Borrower','Principal','Outstanding','Rate','Start Date','Interest Pending','APP_BACKUP_DATA']];
  for(const loan of data.loans) {
    const summary=getLoanSummary(fullLoan(loan,data));
    rows.push([loan.loanNumber,labelPerson(loan.lenderId,data),labelPerson(loan.borrowerId,data),
      loan.amount,summary.currentPrincipal.toFixed(2),loan.rate+'% / '+loan.rateType,loan.startDate,summary.interestDue.toFixed(2),'']);
  }
  rows.push(['BACKUP','','','','','','','',encodeURIComponent(JSON.stringify({format:'loan-ledger-v2',persons:data.persons,loans:data.loans,payments:data.payments}))]);
  return rows.map(row=>row.map(csvCell).join(',')).join('\r\n');
}

// --- IndexedDB persistence. Every mutation reads and validates in one transaction. ---
function openDatabase(factory=indexedDB) {
  return new Promise((resolve,reject)=>{
    const request=factory.open(DB_NAME,1);
    request.onupgradeneeded=()=>{
      const db=request.result;
      const persons=db.createObjectStore('persons',{keyPath:'id'});
      persons.createIndex('name','name'); persons.createIndex('mobile','mobile');
      const loans=db.createObjectStore('loans',{keyPath:'id'});
      loans.createIndex('lenderId','lenderId'); loans.createIndex('borrowerId','borrowerId');
      loans.createIndex('lenderBorrower',['lenderId','borrowerId']);
      loans.createIndex('loanNumber','loanNumber',{unique:true});
      const payments=db.createObjectStore('payments',{keyPath:'id'});
      payments.createIndex('loanId','loanId'); payments.createIndex('loanDate',['loanId','date']);
      db.createObjectStore('meta',{keyPath:'key'});
    };
    request.onblocked=()=>reject(Error('Database upgrade blocked. Close other Loan Ledger tabs and reopen.'));
    request.onerror=()=>reject(request.error||Error('Database unavailable.'));
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close(); if(typeof alert==='function')alert('App database changed. Close this tab and reopen.');};
      resolve(db);
    };
  });
}
function transact(db,change) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORES,change?'readwrite':'readonly');
    const data={}, original={}; let pending=STORES.length; let failure;
    tx.oncomplete=()=>resolve(data);
    tx.onabort=()=>reject(failure||tx.error||Error('Database transaction aborted.'));
    tx.onerror=()=>{};
    for(const store of STORES) {
      const req=tx.objectStore(store).getAll();
      req.onsuccess=()=>{
        data[store]=req.result;
        // Snapshot old rows before mutation; compare and write only changed records.
        original[store]=new Map(req.result.map(r=>[store==='meta'?r.key:r.id,JSON.stringify(r)]));
        if(--pending!==0||!change)return;
        try {
          change(data);
          validateSnapshot(data,{legacy:true});
          for(const name of STORES) {
            const os=tx.objectStore(name), old=original[name], key=name==='meta'?'key':'id';
            const ids=new Set(data[name].map(r=>r[key]));
            for(const id of old.keys())if(!ids.has(id))os.delete(id);
            for(const row of data[name])if(old.get(row[key])!==JSON.stringify(row))os.put(row);
          }
        } catch(error){failure=error;tx.abort();}
      };
    }
  });
}
function migrateLegacy(db,storage=localStorage) {
  return transact(db,data=>{
    if(data.meta.some(r=>r.key==='legacyMigrated'))return;
    const records=JSON.parse(storage.getItem('loanTrackerHistoryUI')||'[]');
    if(!Array.isArray(records))throw Error('Invalid legacy data; original records retained.');
    if(records.length)mergeSnapshots(data,legacyToSnapshot(records,data.persons));
    const oldCounter=Number(storage.getItem('loanTrackerCounter'))||1000;
    if(Number.isSafeInteger(oldCounter))data.meta.push({key:'counter',value:oldCounter});
    data.meta.push({key:'legacyMigrated',value:true});
    // Do not remove old LocalStorage: it is a preserved migration source.
  });
}

// --- UI ---
function node(tag,cls,text) {
  const n=document.createElement(tag);
  if(cls)n.className=cls;if(text!==undefined)n.textContent=text;
  return n;
}
function button(text,cls,fn) {
  const b=node('button',cls,text);b.type='button';b.addEventListener('click',fn);return b;
}
function notify(text,error=false) {
  const target=el('storage-status');target.textContent=text;target.className=error?'storage-error':'storage-ok';
}
function setBusy(value) {
  busy=value;
  el('saveBtn').disabled=value||!onlineWriter();
  el('person-save').disabled=value||!onlineWriter();
  el('import-btn').disabled=value||!isAdmin()||auth().offline||!navigator.onLine;
  el('export-btn').disabled=value||!account?.active||auth().offline;
}
function clearLedger(){
  state={persons:[],loans:[],payments:[],meta:[]};account=null;
  closeModal('paymentModal');closeModal('ledgerModal');
  el('ledger-panel').hidden=true;el('account-panel').hidden=true;
  el('admin-users').replaceChildren();el('people-list').replaceChildren();el('history-list').replaceChildren();
  el('ledg-transactions').replaceChildren();el('pay-borrower-name').textContent='';el('ledg-borrower-name').textContent='';
  cancelEdit();cancelPersonEdit();setBusy(false);
}
function accountView(){
  el('auth-panel').hidden=true;el('account-panel').hidden=false;
  el('account-email').textContent=account.email;
  const assignedRoles=account.roles.map(role=>role.toUpperCase()).join(' · ');
  el('account-roles').textContent=account.active?(assignedRoles||'ACTIVE'):'PENDING APPROVAL'+(assignedRoles?' · '+assignedRoles+' ASSIGNED':'');
  el('account-status').textContent=account.active?(auth().offline?'Offline — cached records only. Reconnect to make changes.':'Connected · PostgreSQL is the source of truth.'):
    assignedRoles?'Your roles are assigned, but Supabase still marks this account inactive. Ask an administrator to enable Active in User Management.':'Your account is registered. Ask an administrator to approve it and assign the needed roles.';
  el('ledger-panel').hidden=!account.active;
  el('admin-panel').hidden=!isAdmin()||auth().offline;
  el('person-form').hidden=(!isAdmin()&&!auth().role(account,'lender'))||auth().offline;
  el('loan-form').hidden=!loanWriter()||auth().offline;
  el('legacy-copy').hidden=!isAdmin()||auth().offline;
  el('legacy-export').hidden=!isAdmin()||auth().offline;
  renderAll();setBusy(false);
}
async function loadCloud(){
  const user=auth().userId;let ctx,data;
  try{
    ctx=await auth().context();
    if(ctx.active)data=await auth().rpc('ll_snapshot');
    auth().markOnline();
  }catch(error){
    // Never fall back to cached data after a permission, token or server rejection.
    if(error.status!==0)throw error;
    const cached=await auth().cacheRead();ctx=cached.ctx;data=cached.data;
  }
  if(user!==auth().userId)return;
  account=ctx;state=data||{persons:[],loans:[],payments:[],meta:[]};
  if(ctx.active)validateSnapshot(state,{legacy:true});
  let cacheFailed=false;
  if(ctx.active&&!auth().offline)try{await auth().cacheWrite(ctx,state);}catch{cacheFailed=true;}
  if(user!==auth().userId)return;
  accountView();notify(cacheFailed?'Online records loaded; offline cache unavailable.':auth().offline?'Read-only encrypted offline snapshot.':'Synchronized with PostgreSQL.');
  if(isAdmin()&&!auth().offline)await loadUsers();
}
async function mutate(fn,onSuccess) {
  if(busy||!onlineWriter()){alert('Sign in with write access and reconnect to save.');return;}
  setBusy(true);const user=auth().userId;
  try{
    const draft=structuredClone(state);
    fn(draft);validateSnapshot(draft,{legacy:true});
    const changes=auth().diff(state,draft);
    const data=await auth().rpc('ll_apply',{expected_revision:state.revision,changes});
    if(user!==auth().userId)return;
    state=data;
    let cacheFailed=false;try{await auth().cacheWrite(account,state);}catch{cacheFailed=true;}
    if(user!==auth().userId)return;
    renderAll();if(onSuccess)onSuccess();notify(cacheFailed?'Saved on server. Offline cache unavailable.':'Saved and synchronized.');
  }catch(error){if(user===auth().userId){notify(error.message||'Unable to save.',true);alert(error.message||'Unable to save. Refresh before retrying.');}}
  finally{setBusy(false);}
}
async function refresh() {
  if(!auth().userId||busy)return;
  setBusy(true);
  try{await loadCloud();}
  catch(error){clearLedger();el('auth-panel').hidden=false;el('auth-status').textContent=error.message||'Sign in again.';await auth().logout();}
  finally{setBusy(false);}
}
function fillPeople() {
  const ids=['lenderId','borrowerId','person-filter'];
  for(const id of ids) {
    const select=el(id), previous=select.value;
    select.replaceChildren(new Option(id==='person-filter'?'All people':'Select person',''));
    const persons=[...state.persons].sort((a,b)=>a.name.localeCompare(b.name));
    for(const p of persons) {
      if(p.id===LEGACY_LENDER_ID&&id==='borrowerId')continue;
      if(id==='lenderId'&&!isStaff()&&p.id!==account?.personId)continue;
      select.append(new Option(p.name+(p.mobile?' · '+p.mobile:''),p.id));
    }
    if([...select.options].some(o=>o.value===previous))select.value=previous;
  }
}
function renderPeople() {
  const box=el('people-list');box.replaceChildren();
  if(!state.persons.length)box.append(node('p','muted','Add at least two people to create a loan.'));
  for(const p of state.persons) {
    const sums=personSummary(state,p.id);
    const row=node('div','person-row');
    const details=node('div','person-detail');
    details.append(node('strong','',p.name),node('span','muted',p.mobile||'No mobile number'));
    if(auth().role(account,'manager')&&!isAdmin())details.append(node('span','person-balance',(account.managedBorrowers||[]).includes(p.id)?'Assigned borrower account':'Visible as a counterparty on assigned borrower loans'));
    else details.append(node('span','person-balance',`Outstanding lent ${formatCurrency(sums.lent)} (${sums.lendingCount} loans) · Outstanding borrowed ${formatCurrency(sums.borrowed)} (${sums.borrowingCount} loans)`));
    row.append(details);
    if(p.id!==LEGACY_LENDER_ID&&canManagePerson(p.id)&&!auth().offline)row.append(button('Edit','btn-edit',()=>editPerson(p.id)));
    row.append(button('View loans','btn-import',()=>{el('person-filter').value=p.id;loadHistory();el('history-section').scrollIntoView({behavior:'smooth'});}));
    box.append(row);
  }
}
function renderAll(){fillPeople();renderPeople();loadHistory();}
function cancelPersonEdit(){currentEditingPersonId=null;el('person-name').value='';el('person-mobile').value='';el('person-save').textContent='Add person';el('person-cancel').hidden=true;if(auth().role(account,'manager')&&!isAdmin()&&!auth().role(account,'lender'))el('person-form').hidden=true;}
function editPerson(id){const p=personById(id);if(!p||id===LEGACY_LENDER_ID||!canManagePerson(id))return;currentEditingPersonId=id;el('person-form').hidden=false;el('person-name').value=p.name;el('person-mobile').value=p.mobile;el('person-save').textContent='Update person';el('person-cancel').hidden=false;el('person-name').focus();}
function savePerson(){
  const p={id:currentEditingPersonId||uuid(),name:el('person-name').value.trim(),mobile:el('person-mobile').value.trim()};
  const editing=currentEditingPersonId;
  mutate(data=>{
    validatePerson(p);
    if(data.persons.some(x=>x.id!==p.id&&normalName(x.name)===normalName(p.name)&&x.mobile===p.mobile))throw Error('This person already exists. Select the existing person.');
    if(editing){const i=data.persons.findIndex(x=>x.id===editing);if(i<0)throw Error('Person not found.');data.persons[i]=p;}
    else data.persons.push(p);
  },cancelPersonEdit);
}
function createOrUpdateLoan() {
  const draft={lenderId:el('lenderId').value,borrowerId:el('borrowerId').value,amount:Number(el('amount').value),
    rate:el('rate').value===''?NaN:Number(el('rate').value),rateType:el('rateType').value,startDate:el('startDate').value};
  const editing=currentEditingId;
  mutate(data=>{
    if(editing){
      const i=data.loans.findIndex(l=>l.id===editing);if(i<0)throw Error('Loan no longer exists.');
      const old=data.loans[i], payments=loanPayments(old.id,data);
      if(payments.length&&(draft.borrowerId!==old.borrowerId||
        (old.lenderId!==LEGACY_LENDER_ID&&draft.lenderId!==old.lenderId)))throw Error('Loan parties cannot be reassigned after payments (except unassigned legacy lender).');
      if(payments.length&&(draft.amount!==old.amount||draft.rate!==old.rate||draft.rateType!==old.rateType||draft.startDate!==old.startDate))
        throw Error('Financial terms are locked after a payment.');
      const loan={...old,...draft};validateLoan(data,loan);data.loans[i]=loan;
    } else {
      if(draft.lenderId===LEGACY_LENDER_ID)throw Error('Select an actual lender for new loans.');
      const loan={...draft,id:uuid(),loanNumber:nextLoanNumber(data),createdAt:Date.now()};
      validateLoan(data,loan);data.loans.push(loan);
    }
  },cancelEdit);
}
function editRecord(id){
  const loan=state.loans.find(l=>l.id===id);if(!loan)return;
  currentEditingId=id;
  for(const key of ['lenderId','borrowerId','amount','rate','rateType','startDate'])el(key).value=loan[key];
  el('saveBtn').textContent='Update loan';el('cancelBtn').style.display='block';el('edit-banner').style.display='block';
  el('editing-loan-id').textContent=loan.loanNumber+' · '+routeLabel(loan);window.scrollTo({top:0,behavior:'smooth'});
}
function cancelEdit(){currentEditingId=null;for(const id of ['lenderId','borrowerId','amount','rate'])el(id).value='';el('rateType').value='month';el('startDate').value=getTodayInputStr();el('saveBtn').textContent='Create New Loan';el('cancelBtn').style.display='none';el('edit-banner').style.display='none';}
function deleteRecord(id){
  if(!confirm('Delete this loan and its payments? The people will remain in the directory.'))return;
  mutate(data=>{data.loans=data.loans.filter(l=>l.id!==id);data.payments=data.payments.filter(p=>p.loanId!==id);},()=>{if(currentEditingId===id)cancelEdit();});
}
function openPaymentModal(id){
  const loan=state.loans.find(l=>l.id===id);if(!loan)return;
  currentEditingPaymentId=null;
  activePaymentLoanId=id;el('pay-borrower-name').textContent=loan.loanNumber+' · '+routeLabel(loan);
  el('pay-date').value=getTodayInputStr();for(const id of ['pay-int','pay-prin','pay-note'])el(id).value='';
  el('pay-title').textContent='Record Repayment';el('pay-submit').textContent='Save Repayment';
  el('paymentModal').style.display='flex';
}
function editPayment(loanId,id){
  const loan=state.loans.find(l=>l.id===loanId),payment=state.payments.find(p=>p.id===id&&p.loanId===loanId);
  if(!loan||!payment||!auth().canRepay(account,loan)||auth().offline||!navigator.onLine)return;
  currentEditingPaymentId=id;activePaymentLoanId=loanId;
  el('pay-borrower-name').textContent=loan.loanNumber+' · '+routeLabel(loan);
  el('pay-date').value=payment.date;el('pay-int').value=payment.interestPaid;el('pay-prin').value=payment.principalPaid;el('pay-note').value=payment.note;
  el('pay-title').textContent='Edit Repayment';el('pay-submit').textContent='Save Changes';
  el('paymentModal').style.display='flex';
}
function savePayment(){
  const loanId=activePaymentLoanId;
  const loan=state.loans.find(l=>l.id===loanId);
  if(!loan||!auth().canRepay(account,loan)||auth().offline||!navigator.onLine){alert('Reconnect with repayment access to save.');return;}
  const paymentId=currentEditingPaymentId;
  const p={id:paymentId||uuid(),loanId,date:el('pay-date').value,interestPaid:Number(el('pay-int').value||0),
    principalPaid:Number(el('pay-prin').value||0),note:el('pay-note').value.trim()};
  mutate(data=>{
    validatePayment(data,p);
    if(p.date>getTodayInputStr())throw Error('Payment cannot be in the future.');
    const existing=data.payments.findIndex(r=>r.id===p.id);
    if(paymentId&&(existing<0||data.payments[existing].loanId!==loanId))throw Error('Repayment no longer exists. Refresh and try again.');
    if(!paymentId&&existing>=0)throw Error('Repayment ID already exists. Refresh and try again.');
    const total=loanPayments(loanId,data).filter(r=>r.id!==p.id).reduce((n,r)=>n+Math.round(r.principalPaid*100),0)+Math.round(p.principalPaid*100);
    if(total>Math.round(loan.amount*100))throw Error('Principal payment exceeds outstanding principal.');
    if(existing<0)data.payments.push(p);else data.payments[existing]=p;
  },()=>closeModal('paymentModal'));
}
function closeModal(id){
  el(id).style.display='none';
  if(id==='paymentModal'){currentEditingPaymentId=null;el('pay-title').textContent='Record Repayment';el('pay-submit').textContent='Save Repayment';}
}
function openLedgerModal(id){
  const loan=state.loans.find(l=>l.id===id);if(!loan)return;
  activePaymentLoanId=id;
  const summary=getLoanSummary(fullLoan(loan));
  el('ledg-borrower-name').textContent=loan.loanNumber+' · '+routeLabel(loan);
  for(const [key,value] of Object.entries({'ledg-init-prin':loan.amount,'ledg-curr-prin':summary.currentPrincipal,'ledg-accrued':summary.totalInterestAccrued,'ledg-paid':summary.totalInterestPaid}))el(key).textContent=formatCurrency(value);
  el('ledg-due').textContent=summary.interestDue<0?'Excess: '+formatCurrency(-summary.interestDue):formatCurrency(summary.interestDue);
  const box=el('ledg-transactions');box.replaceChildren();
  for(const p of [...loanPayments(id)].sort((a,b)=>b.date.localeCompare(a.date))){
    const div=node('div','txn-item'),head=node('div','txn-header'),body=node('div','txn-body');
    head.append(node('span','',formatShortDate(p.date)));
    body.append(node('span','txn-note',p.note||'Payment'),node('span','',formatCurrency(p.principalPaid)+' principal · '+formatCurrency(p.interestPaid)+' interest'));
    div.append(head,body);
    if(auth().canRepay(account,loan)&&!auth().offline&&navigator.onLine){
      const actions=node('div','txn-actions');
      actions.append(button('Edit','btn-edit',()=>editPayment(id,p.id)),button('Delete','btn-delete',()=>deletePayment(id,p.id)));
      div.append(actions);
    }
    box.append(div);
  }
  if(!box.childElementCount)box.append(node('p','muted','No payments recorded.'));
  el('ledgerModal').style.display='flex';
}
function deletePayment(loanId,id){
  const loan=state.loans.find(l=>l.id===loanId);
  if(!loan||!state.payments.some(p=>p.id===id&&p.loanId===loanId)||!auth().canRepay(account,loan)||auth().offline||!navigator.onLine)return;
  if(!confirm('Delete this repayment? The loan balance and interest totals will be recalculated.'))return;
  mutate(data=>{data.payments=data.payments.filter(p=>!(p.id===id&&p.loanId===loanId));},()=>openLedgerModal(loanId));
}
function loadHistory(){
  const box=el('history-list');box.replaceChildren();
  const query=normalName(el('searchFilter').value), person=el('person-filter').value;
  el('role-filter').disabled=!person;
  const direction=el('role-filter').value;
  const loans=[...state.loans].filter(l=>{
    const a=personById(l.lenderId),b=personById(l.borrowerId);
    const matchPerson=!person||(direction!=='borrowed'&&l.lenderId===person)||(direction!=='lent'&&l.borrowerId===person);
    return matchPerson&&[l.loanNumber,a?.name,a?.mobile,b?.name,b?.mobile].some(v=>normalName(v||'').includes(query));
  }).sort((a,b)=>b.createdAt-a.createdAt);
  if(!loans.length){box.append(node('p','muted',state.loans.length?'No matching loans.':'No loans saved yet. Add people then create a loan.'));return;}
  for(const loan of loans) {
    const summary=getLoanSummary(fullLoan(loan));
    const card=node('div','history-card'),top=node('div','history-card-top'),t=node('div','history-card-title');
    t.append(node('span','history-card-name',routeLabel(loan)),node('span','history-card-loan-id',loan.loanNumber),node('span','history-card-sub','Started: '+formatShortDate(loan.startDate)));
    if(loan.lenderId===LEGACY_LENDER_ID)t.append(node('span','legacy-warning','Assign the original lender in Edit Details.'));
    top.append(t);
    const grid=node('div','history-grid');
    for(const [label,value] of [['Initial Prin.',formatCurrency(loan.amount)],['Current Balance',formatCurrency(summary.currentPrincipal)],['Rate',loan.rate+'% / '+(loan.rateType==='month'?'mo':'yr')],['Interest Pending',formatCurrency(summary.interestDue)]])
    {const item=node('div','grid-item');item.append(node('span','grid-label',label),node('span','grid-value',value));grid.append(item);}
    const main=node('div','card-actions-main'),sub=node('div','card-actions-sub');
    if(!auth().offline&&navigator.onLine&&auth().canRepay(account,loan))main.append(button('Record Repayment','btn-pay',()=>openPaymentModal(loan.id)));
    main.append(button('View Ledger','btn-ledger',()=>openLedgerModal(loan.id)));
    if(!auth().offline&&!loanPayments(loan.id).length&&auth().canLend(account,loan.lenderId))sub.append(button('Edit Details','btn-edit',()=>editRecord(loan.id)));
    if(!auth().offline&&!loanPayments(loan.id).length&&isStaff())sub.append(button('Delete','btn-delete',()=>deleteRecord(loan.id)));
    card.append(top,grid,main,sub);box.append(card);
  }
}
async function exportCSV(){
  if(!account?.active||busy||auth().offline)return;
  try{
    const fresh=await auth().rpc('ll_snapshot');
    if(!fresh.persons.length&&!fresh.loans.length)return alert('No data to export.');
    const url=URL.createObjectURL(new Blob([encodeBackup(fresh)],{type:'text/csv;charset=utf-8'}));
    const a=node('a');a.href=url;a.download='Loan_Ledger_Backup_v2.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){alert(e.message);}
}
async function handleImport(event){
  const file=event.target.files[0];event.target.value='';if(!file||busy||!isAdmin()||auth().offline)return;
  if(file.size>20*1024*1024)return alert('Backup too large (20 MB maximum).');
  try{
    const parsed=decodeBackup(await file.text());
    if(!confirm('Merge this backup? Matching IDs must be identical; conflicts will abort without overwriting existing records.'))return;
    mutate(data=>mergeSnapshots(data,parsed.data||legacyToSnapshot(parsed.legacy,data.persons)));
  }catch(e){alert('Backup not imported: '+e.message);}
}
function showAuthMode(mode){
 authMode=mode;el('auth-title').textContent=mode==='signup'?'Create your account':mode==='recover'?'Reset your password':mode==='reset'?'Choose a new password':'Sign in to Loan Ledger';
 el('auth-submit').textContent=mode==='signup'?'Sign up':mode==='recover'?'Send reset email':mode==='reset'?'Update password':'Sign in';
 el('auth-email').parentElement.hidden=mode==='reset';el('auth-email').required=mode!=='reset';
 el('auth-password').parentElement.hidden=mode==='recover';el('auth-password').required=mode!=='recover';
 el('auth-password').autocomplete=mode==='login'?'current-password':'new-password';
 el('auth-password').minLength=mode==='login'?1:12;
 el('auth-signup').textContent=mode==='login'?'Create account':'Back to sign in';el('auth-forgot').hidden=mode!=='login';
 el('auth-password').value='';
 setPasswordVisibility(false);
}
function setPasswordVisibility(visible){
 el('auth-password').type=visible?'text':'password';
 el('auth-password-toggle').setAttribute('aria-label',(visible?'Hide':'Show')+' password');
 el('auth-password-toggle').setAttribute('aria-pressed',String(visible));
}
async function submitAuth(event){
 event.preventDefault();const email=el('auth-email').value.trim(),password=el('auth-password').value;
 el('auth-submit').disabled=true;el('auth-status').textContent='Please wait…';
 try{
  if(authMode==='signup'){await auth().signup(email,password);showAuthMode('login');el('auth-status').textContent='Check your email to confirm your account, then sign in. Administrator approval is required.';}
  else if(authMode==='recover'){await auth().recover(email);showAuthMode('login');el('auth-status').textContent='If the account exists, a reset link has been sent.';}
  else if(authMode==='reset'){await auth().reset(recoveryToken,password);recoveryToken=null;showAuthMode('login');el('auth-status').textContent='Password updated. Sign in again.';}
  else {await auth().login(email,password);await loadCloud();}
 }catch(e){el('auth-status').textContent=e.message||'Authentication failed.';}
 finally{el('auth-password').value='';setPasswordVisibility(false);el('auth-submit').disabled=!auth().configured;}
}
async function signOut(){
 clearLedger();el('auth-panel').hidden=false;showAuthMode('login');el('auth-status').textContent='Signed out.';await auth().logout();
}
async function loadUsers(){
 if(!isAdmin()||auth().offline)return;
 const user=auth().userId;const box=el('admin-users');
 try{
 const users=await auth().rpc('ll_admin_users');if(auth().userId!==user||!isAdmin())return;
 box.replaceChildren();
 const borrowerIds=new Set(state.loans.map(loan=>loan.borrowerId));
 for(const profile of users){if(profile.personId&&profile.roles.includes('borrower'))borrowerIds.add(profile.personId);for(const id of profile.managedBorrowers||[])borrowerIds.add(id);}
 for(const u of users){
  const row=node('div','admin-user');row.append(node('strong','',u.email));
  if(u.userId===user){row.append(node('p','muted','Your account · '+u.roles.join(', ')));box.append(row);continue;}
  const enabled=node('input');enabled.type='checkbox';enabled.checked=u.active;
  const activeLabel=node('label');activeLabel.append(enabled,document.createTextNode('Active / approved'));row.append(activeLabel);
  const choices=[],roleField=node('div','admin-role-choices');
  for(const role of ['admin','manager','lender','borrower']){
   const check=node('input');check.type='checkbox';check.checked=u.roles.includes(role);
   const label=node('label');label.append(check,document.createTextNode(role));roleField.append(label);choices.push([role,check]);
  }
  row.append(roleField);
  const personalField=node('div','admin-assignment-field'),personalLabel=node('label');
  const personalSelect=node('select');personalSelect.setAttribute('aria-label','Linked person for '+u.email);
  personalSelect.append(new Option('No linked person',''));
  for(const p of state.persons)if(p.id!==LEGACY_LENDER_ID)personalSelect.append(new Option(p.name+(p.mobile?' · '+p.mobile:''),p.id));
  personalSelect.value=u.personId||'';personalLabel.append(document.createTextNode('Person for lender / borrower roles'),personalSelect);personalField.append(personalLabel);row.append(personalField);

  const managerField=node('div','admin-assignment-field'),managerLabel=node('label');
  const managerSelect=node('select');managerSelect.multiple=true;managerSelect.size=Math.min(6,Math.max(3,borrowerIds.size));
  managerSelect.setAttribute('aria-label','Borrower records this manager can access');
  for(const p of state.persons)if(p.id!==LEGACY_LENDER_ID&&borrowerIds.has(p.id)){const option=new Option(p.name+(p.mobile?' · '+p.mobile:''),p.id);option.selected=(u.managedBorrowers||[]).includes(p.id);managerSelect.append(option);}
  managerLabel.append(document.createTextNode('Borrower records this manager can access'),managerSelect);
  managerField.append(managerLabel,node('p','muted','Hold Ctrl (Windows) or Command (Mac) to select multiple borrowers.'));
  row.append(managerField);

  const accessNote=node('p','muted');row.append(accessNote);
  const managerChoice=()=>choices.find(([role])=>role==='manager')[1].checked;
  const personalChoice=()=>choices.some(([role,check])=>(role==='borrower'||role==='lender')&&check.checked);
  const updateAssignmentControls=()=>{
   const selected=[...managerSelect.options].some(option=>option.selected);
   managerField.hidden=!managerChoice();personalField.hidden=!personalChoice();
   if(managerChoice()&&!selected){accessNote.textContent='Select one or more borrower records to scope manager access.';accessNote.hidden=false;}
   else if(!enabled.checked){accessNote.textContent='This account remains pending until Active / approved is checked and saved.';accessNote.hidden=false;}
   else{accessNote.textContent='';accessNote.hidden=true;}
  };
  enabled.addEventListener('change',updateAssignmentControls);
  managerSelect.addEventListener('change',updateAssignmentControls);
  for(const [,check] of choices)check.addEventListener('change',updateAssignmentControls);
  updateAssignmentControls();

  row.append(button('Save access','btn-import',async()=>{
   const roles=choices.filter(([,check])=>check.checked).map(([role])=>role);
   const managedBorrowers=roles.includes('manager')?[...managerSelect.selectedOptions].map(option=>option.value):[];
   const person=roles.includes('borrower')||roles.includes('lender')?personalSelect.value||null:null;
   if(roles.includes('manager')&&!managedBorrowers.length){alert('Select one or more borrower records for manager access.');return;}
   if(!confirm('Update access for '+u.email+'?'))return;
   try{await auth().rpc('ll_admin_assign',{target:u.userId,enabled:enabled.checked,person,roles,managed_borrowers:managedBorrowers});await refresh();}
   catch(e){alert(e.message);}
  }));
  box.append(row);
 }
 }catch(e){box.textContent=e.message;}
}
async function legacyRecords(){
 // Read retained same-origin IndexedDB and migrate original LocalStorage locally.
 const db=await openDatabase();try{return await migrateLegacy(db);}finally{db.close();}
}
async function importLocal(){
 if(!isAdmin()||auth().offline)return;
 try{const old=await legacyRecords();if(!old.persons.length&&!old.loans.length)return alert('No previous local records.');
 if(!confirm('Upload '+old.persons.length+' people and '+old.loans.length+' loans to this organization’s Supabase database? Admins may access the full import; manager access stays limited to assigned borrowers. Original local records are retained.'))return;
 mutate(data=>mergeSnapshots(data,old));
 }catch(e){alert(e.message);}
}
async function exportLocal(){
 if(!isAdmin()||auth().offline)return;
 try{const old=await legacyRecords();const url=URL.createObjectURL(new Blob([encodeBackup(old)],{type:'text/csv;charset=utf-8'}));const a=node('a');a.href=url;a.download='Loan_Ledger_Local_Backup.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){alert(e.message);}
}
async function initialize(){
 el('startDate').value=getTodayInputStr();
 showAuthMode('login');
 const configured=auth().configured;
 for(const id of ['auth-submit','auth-signup','auth-forgot'])el(id).disabled=!configured;
 el('auth-form').addEventListener('submit',submitAuth);
 el('auth-password-toggle').addEventListener('click',()=>setPasswordVisibility(el('auth-password').type==='password'));
 el('auth-signup').addEventListener('click',()=>showAuthMode(authMode==='login'?'signup':'login'));
 el('auth-forgot').addEventListener('click',()=>showAuthMode('recover'));
 el('auth-logout').addEventListener('click',signOut);el('auth-refresh').addEventListener('click',refresh);
 el('admin-refresh').addEventListener('click',loadUsers);el('legacy-copy').addEventListener('click',importLocal);el('legacy-export').addEventListener('click',exportLocal);
 if(!configured){el('auth-status').textContent='Authentication is not configured. Contact the application administrator.';return;}
 const cb=auth().callback();
 if(cb?.token){recoveryToken=cb.token;showAuthMode('reset');el('auth-status').textContent='Enter a new password.';return;}
 if(cb?.error)el('auth-status').textContent=cb.error;else el('auth-status').textContent='Sign in with your verified email.';
 if(auth().load())await refresh();
 window.addEventListener('focus',refresh);window.addEventListener('online',refresh);
 window.addEventListener('offline',()=>{if(account?.active)refresh();});
 setInterval(()=>{if(account?.active&&auth().expiresAt<=Date.now()){if(navigator.onLine)refresh();else signOut();}},15000);
}
window.onload=initialize;
