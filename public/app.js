// Global State
  let currentEditingId = null;
  let currentEditingLoanNumber = null;
  let activePaymentLoanId = null;


  const searchFilterInput = document.getElementById('searchFilter');


  // Format Helpers
  const formatCurrency = (num) => '₹' + parseFloat(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const DAY_MS = 86400000;
  // Treat date inputs as calendar dates, not instants or local-midnight timestamps.
  const calendarDate = (value) => new Date(value + 'T00:00:00Z');
  const formatShortDate = (dateString) => {
    if (!dateString) return '';
    const d = calendarDate(dateString);
    return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
  };
  const getTodayInputStr = () => {
    const d = new Date();
    return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };


  // Set default start date to today
  document.getElementById('startDate').value = getTodayInputStr();


  function generateLoanNumber() {
    let counter = parseInt(localStorage.getItem('loanTrackerCounter')) || 1000;
    counter++;
    localStorage.setItem('loanTrackerCounter', counter);
    return 'LN-' + counter;
  }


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


  // --- Form Actions ---
  function createOrUpdateLoan() {
    const name = document.getElementById('name').value.trim();
    const mobile = document.getElementById('mobile').value.trim();
    const amount = parseFloat(document.getElementById('amount').value);
    const rate = parseFloat(document.getElementById('rate').value);
    const rateType = document.getElementById('rateType').value;
    const startDate = document.getElementById('startDate').value;


    if (!name || isNaN(amount) || isNaN(rate) || !startDate || !mobile) {
      alert("Please fill in all required fields.");
      return;
    }
    
    // Validate Mobile Number (Must be exactly 10 digits)
    if (!/^\d{10}$/.test(mobile)) {
        alert("Please enter a valid 10-digit mobile number.");
        return;
    }


    let history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];


    if (currentEditingId) {
        // Update existing
        const index = history.findIndex(r => r.id === currentEditingId);
        if (index !== -1) {
            history[index].name = name;
            history[index].mobile = mobile;
            history[index].amount = amount;
            history[index].rate = rate;
            history[index].rateType = rateType;
            history[index].startDate = startDate;
        }
    } else {
        // Create new
        const newLoan = {
            id: Date.now(),
            loanNumber: generateLoanNumber(),
            name: name,
            mobile: mobile,
            amount: amount,
            rate: rate,
            rateType: rateType,
            startDate: startDate,
            payments: []
        };
        history.unshift(newLoan);
    }
    
    localStorage.setItem('loanTrackerHistoryUI', JSON.stringify(history));
    
    cancelEdit(); // resets form
    loadHistory();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }


  function editRecord(id) {
    const history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
    const record = history.find(r => r.id === id);
    if (!record) return;


    document.getElementById('name').value = record.name;
    document.getElementById('mobile').value = record.mobile || '';
    document.getElementById('amount').value = record.amount;
    document.getElementById('rate').value = record.rate;
    document.getElementById('rateType').value = record.rateType;
    document.getElementById('startDate').value = record.startDate;
    
    currentEditingId = record.id;
    currentEditingLoanNumber = record.loanNumber;
    
    document.getElementById('saveBtn').innerText = "Update Details";
    document.getElementById('cancelBtn').style.display = "block";
    document.getElementById('edit-banner').style.display = "block";
    document.getElementById('editing-loan-id').innerText = record.loanNumber + " (" + record.name + ")";
    
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }


  function cancelEdit() {
    currentEditingId = null;
    currentEditingLoanNumber = null;
    
    document.getElementById('name').value = '';
    document.getElementById('mobile').value = '';
    document.getElementById('amount').value = '';
    document.getElementById('rate').value = '';
    document.getElementById('startDate').value = getTodayInputStr();
    
    document.getElementById('saveBtn').innerText = "Create New Loan";
    document.getElementById('cancelBtn').style.display = "none";
    document.getElementById('edit-banner').style.display = "none";
  }
  
  function deleteRecord(id) {
    if (confirm("Are you sure you want to completely delete this loan and all its payments?")) {
      let history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
      history = history.filter(record => record.id !== id);
      localStorage.setItem('loanTrackerHistoryUI', JSON.stringify(history));
      loadHistory();
      if (currentEditingId === id) cancelEdit();
    }
  }


  // --- Payment Modal Actions ---
  function openPaymentModal(id) {
    const history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
    const record = history.find(r => r.id === id);
    if (!record) return;


    activePaymentLoanId = id;
    document.getElementById('pay-borrower-name').innerText = `${record.loanNumber} • ${record.name}`;
    document.getElementById('pay-date').value = getTodayInputStr();
    document.getElementById('pay-int').value = '';
    document.getElementById('pay-prin').value = '';
    document.getElementById('pay-note').value = '';
    
    document.getElementById('paymentModal').style.display = 'flex';
  }


  function savePayment() {
    const pDate = document.getElementById('pay-date').value;
    const pInt = parseFloat(document.getElementById('pay-int').value) || 0;
    const pPrin = parseFloat(document.getElementById('pay-prin').value) || 0;
    const pNote = document.getElementById('pay-note').value.trim();


    if (!pDate) return alert("Select a date.");
    if (pInt === 0 && pPrin === 0) return alert("Enter an amount for Interest or Principal.");


    let history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
    const index = history.findIndex(r => r.id === activePaymentLoanId);
    if (index === -1) return;


    if (new Date(pDate) < new Date(history[index].startDate)) {
        return alert("Payment date cannot be before the loan start date (" + formatShortDate(history[index].startDate) + ")");
    }


    if (pDate > getTodayInputStr()) return alert("Payment date cannot be in the future.");

    if (!history[index].payments) history[index].payments = [];
    
    history[index].payments.push({
        id: Date.now(),
        date: pDate,
        interestPaid: pInt,
        principalPaid: pPrin,
        note: pNote
    });


    localStorage.setItem('loanTrackerHistoryUI', JSON.stringify(history));
    closeModal('paymentModal');
    loadHistory();
  }


  // --- Ledger Modal Actions ---
  function openLedgerModal(id) {
    const history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
    const record = history.find(r => r.id === id);
    if (!record) return;
    
    activePaymentLoanId = id; // used for delete payment context
    const summary = getLoanSummary(record);
    
    document.getElementById('ledg-borrower-name').innerText = `${record.loanNumber} • ${record.name}`;
    document.getElementById('ledg-init-prin').innerText = formatCurrency(record.amount);
    document.getElementById('ledg-curr-prin').innerText = formatCurrency(summary.currentPrincipal);
    document.getElementById('ledg-accrued').innerText = formatCurrency(summary.totalInterestAccrued);
    document.getElementById('ledg-paid').innerText = formatCurrency(summary.totalInterestPaid);
    
    const dueEl = document.getElementById('ledg-due');
    dueEl.innerText = formatCurrency(summary.interestDue);
    
    // Change color if paid extra
    if (summary.interestDue < 0) {
        dueEl.innerText = "Excess: " + formatCurrency(Math.abs(summary.interestDue));
        dueEl.style.color = "var(--success)";
        dueEl.parentElement.style.backgroundColor = "var(--success-bg)";
    } else {
        dueEl.style.color = "var(--danger-text)";
        dueEl.parentElement.style.backgroundColor = "var(--danger-bg)";
    }


    // Render Transactions
    const txnContainer = document.getElementById('ledg-transactions');
    txnContainer.innerHTML = '';
    
    let payments = [...(record.payments || [])].sort((a,b) => new Date(b.date) - new Date(a.date)); // Descending for ledger
    
    if (payments.length === 0) {
        txnContainer.innerHTML = '<p style="text-align:center; color:var(--text-muted); font-size:0.9rem;">No payments recorded yet.</p>';
    } else {
        payments.forEach(p => {
            const div = document.createElement('div');
            div.className = 'txn-item';
            
            let badges = '';
            if (p.principalPaid > 0) badges += `<span class="badge-prin">Prin: ${formatCurrency(p.principalPaid)}</span>`;
            if (p.interestPaid > 0) badges += `<span class="badge-int">Int: ${formatCurrency(p.interestPaid)}</span>`;
            
            div.innerHTML = `
                <div class="txn-header">
                    <span>${formatShortDate(p.date)}</span>
                    <button class="txn-delete" onclick="deletePayment(${record.id}, ${p.id})">&times;</button>
                </div>
                <div class="txn-body">
                    <span class="txn-note">${p.note || 'Payment'}</span>
                    <div class="txn-badges">${badges}</div>
                </div>
            `;
            txnContainer.appendChild(div);
        });
    }


    document.getElementById('ledgerModal').style.display = 'flex';
  }


  function deletePayment(loanId, paymentId) {
    if(!confirm("Remove this transaction?")) return;
    let history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
    const index = history.findIndex(r => r.id === loanId);
    if (index !== -1) {
        history[index].payments = history[index].payments.filter(p => p.id !== paymentId);
        localStorage.setItem('loanTrackerHistoryUI', JSON.stringify(history));
        openLedgerModal(loanId); 
        loadHistory(); 
    }
  }


  function closeModal(modalId) {
    document.getElementById(modalId).style.display = 'none';
  }


  // --- Main History Rendering ---
  function loadHistory() {
    const history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
    const historySection = document.getElementById('history-section');
    const historyList = document.getElementById('history-list');


    // Section is always displayed so Import button is always accessible
    historySection.style.display = 'block';


    if (history.length === 0) {
      historyList.innerHTML = '<p style="text-align:center; color:var(--text-muted); margin-top:2rem;">No loans saved yet. Create a new loan above or click <b>Import CSV</b> to restore a backup.</p>';
      return;
    }
    
    const filterText = searchFilterInput.value.toLowerCase().trim();
    const filteredHistory = history.filter(record => 
        record.name.toLowerCase().includes(filterText) || 
        (record.mobile && record.mobile.includes(filterText)) ||
        (record.loanNumber && record.loanNumber.toLowerCase().includes(filterText))
    );


    historyList.innerHTML = '';
    if (filteredHistory.length === 0) {
        historyList.innerHTML = `<p style="text-align:center; color:var(--text-muted); margin-top:1rem;">No matching loans found.</p>`;
        return;
    }


    filteredHistory.forEach(record => {
      const summary = getLoanSummary(record);
      const card = document.createElement('div');
      card.className = 'history-card';
      const rateLabel = record.rateType === 'month' ? '% / mo' : '% / yr';
      
      let dueColor = summary.interestDue > 0 ? "var(--danger-text)" : "var(--success)";


      card.innerHTML = `
        <div class="history-card-top">
          <div class="history-card-title">
            <span class="history-card-name">
                ${record.name} 
                <span class="history-card-loan-id">${record.loanNumber}</span>
            </span>
            <span class="history-card-sub">📱 ${record.mobile || 'N/A'} • Started: ${formatShortDate(record.startDate)}</span>
          </div>
        </div>
        
        <div class="history-grid">
          <div class="grid-item">
            <span class="grid-label">Initial Prin.</span>
            <span class="grid-value">${formatCurrency(record.amount)}</span>
          </div>
          <div class="grid-item">
            <span class="grid-label">Current Balance</span>
            <span class="grid-value" style="color:var(--primary); font-size:1.1rem;">${formatCurrency(summary.currentPrincipal)}</span>
          </div>
          <div class="grid-item">
            <span class="grid-label">Rate</span>
            <span class="grid-value">${record.rate}${rateLabel}</span>
          </div>
          <div class="grid-item">
            <span class="grid-label">Interest Pending</span>
            <span class="grid-value" style="color:${dueColor}">${formatCurrency(summary.interestDue)}</span>
          </div>
        </div>
        
        <div class="card-actions-main">
            <button class="btn-pay" onclick="openPaymentModal(${record.id})">💰 Add Payment</button>
            <button class="btn-ledger" onclick="openLedgerModal(${record.id})">📖 View Ledger</button>
        </div>
        <div class="card-actions-sub">
            <button class="btn-edit" onclick="editRecord(${record.id})">✏️ Edit Details</button>
            <button class="btn-delete" onclick="deleteRecord(${record.id})">🗑️ Delete</button>
        </div>
      `;
      historyList.appendChild(card);
    });
  }
  
  // --- Import / Export CSV ---
  function exportCSV() {
    const history = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
    if (history.length === 0) return alert("No data to export.");
    
    // The final column "APP_BACKUP_DATA" is a system column used to perfectly restore all nested payments when importing on another device.
    let csvContent = "data:text/csv;charset=utf-8,";
    csvContent += "Loan ID,Mobile,Borrower,Start Date,Rate,Initial Principal,Current Balance,Total Interest Paid,Pending Interest,APP_BACKUP_DATA\n";
    
    history.forEach(r => {
        const summary = getLoanSummary(r);
        
        // Remove commas from name to prevent CSV column breaking
        const safeName = r.name.replace(/,/g, ' '); 
        
        // Encode the entire raw data object (including nested payments) into a URL string for flawless import
        const appBackupData = encodeURIComponent(JSON.stringify(r));


        const rowData = [
            r.loanNumber, 
            r.mobile || '',
            safeName, 
            formatShortDate(r.startDate), 
            `${r.rate}% / ${r.rateType}`,
            r.amount.toFixed(2), 
            summary.currentPrincipal.toFixed(2), 
            summary.totalInterestPaid.toFixed(2), 
            summary.interestDue.toFixed(2),
            appBackupData
        ];
        csvContent += rowData.join(",") + "\n";
    });
    
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", "Loan_Database_Backup.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }


  function handleImport(event) {
    const file = event.target.files[0];
    if (!file) return;


    const reader = new FileReader();
    reader.onload = function(e) {
        const text = e.target.result;
        const lines = text.split(/\r?\n/);
        let importedHistory = [];


        // Loop through lines (skip index 0 which is headers)
        for (let i = 1; i < lines.length; i++) {
            if (!lines[i].trim()) continue;
            
            const cols = lines[i].split(',');
            if (cols.length < 10) continue; // Invalid row


            // The very last column contains the exact encoded app state for this loan
            const appDataStr = cols[cols.length - 1].trim();
            try {
                const record = JSON.parse(decodeURIComponent(appDataStr));
                if (record.id && record.loanNumber && record.mobile) {
                    importedHistory.push(record);
                }
            } catch(err) {
                console.error("Row import failed", err);
            }
        }


        if (importedHistory.length > 0) {
            let currentHistory = JSON.parse(localStorage.getItem('loanTrackerHistoryUI')) || [];
            
            // Merge logic: Overwrite exact matching loan numbers, otherwise append
            importedHistory.forEach(importedRecord => {
                const existingIndex = currentHistory.findIndex(r => r.loanNumber === importedRecord.loanNumber);
                if (existingIndex !== -1) {
                    currentHistory[existingIndex] = importedRecord;
                } else {
                    currentHistory.push(importedRecord);
                }
            });


            // Sort by creation ID descending
            currentHistory.sort((a, b) => b.id - a.id);


            localStorage.setItem('loanTrackerHistoryUI', JSON.stringify(currentHistory));
            loadHistory();
            alert(`Successfully imported/updated ${importedHistory.length} loans!`);
        } else {
            alert("No valid backup data found in the CSV. Make sure it's the exact file exported from this app.");
        }
        
        // Reset file input so same file can be clicked again
        event.target.value = '';
    };
    
    reader.readAsText(file);
  }


  window.onload = loadHistory;
