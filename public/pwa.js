(() => {
  const installButton = document.getElementById('install-app');
  const dialog = document.getElementById('install-dialog');
  const action = document.getElementById('install-confirm');
  const dismiss = document.getElementById('install-dismiss');
  const instructions = document.getElementById('install-instructions');
  const status = document.getElementById('pwa-status');
  const userAgent = navigator.userAgent || '';
  const appleMobile = /iPhone|iPad|iPod/.test(userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const installed = () => window.matchMedia('(display-mode: standalone)').matches ||
    navigator.standalone === true;
  let pendingPrompt = null;
  let installedByEvent = false;
  let updateWaiting = false;
  let offlineReady = false;
  let shownThisPage = false;
  const isInstalled = () => installedByEvent || installed();
  function wasDismissed() {
    try { return sessionStorage.getItem('loan-ledger-install-seen') === '1'; }
    catch { return shownThisPage; }
  }
  function remember() {
    shownThisPage = true;
    try { sessionStorage.setItem('loan-ledger-install-seen', '1'); } catch {}
  }
  function showStatus() {
    const parts = [];
    if (!navigator.onLine) parts.push('Offline — records stay on this device.');
    else if (offlineReady) parts.push('Available offline');
    if (updateWaiting) parts.push('Update ready. Close all Loan Ledger windows and reopen to update.');
    status.textContent = parts.join(' ');
    status.hidden = !parts.length;
  }
  function refreshPrompt() {
    installButton.hidden = isInstalled();
    if (pendingPrompt) {
      instructions.textContent = 'Install Loan Ledger to open it from your home screen or desktop, even offline after the first successful load.';
      action.textContent = 'Install app';
    } else if (appleMobile) {
      instructions.textContent = 'On iPhone or iPad, open in Safari, tap Share, then Add to Home Screen (or Open as Web App if offered).';
      action.textContent = 'Got it';
    } else {
      instructions.textContent = 'Use your browser’s Install app or Add to Home Screen option (in Chrome or Edge, check the address bar or menu). If unavailable, bookmark this page.';
      action.textContent = 'Got it';
    }
  }
  function openInstall(auto = false) {
    if (isInstalled() || dialog.open || (auto && wasDismissed())) return;
    refreshPrompt();
    if (typeof dialog.showModal !== 'function') return;
    dialog.showModal();
    remember();
  }
  installButton.addEventListener('click', () => openInstall());
  dismiss.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', remember);
  action.addEventListener('click', async () => {
    const prompt = pendingPrompt;
    pendingPrompt = null;
    if (!prompt) { dialog.close(); return; }
    try {
      await prompt.prompt();
      const result = await prompt.userChoice;
      if (result.outcome === 'accepted') { installedByEvent = true; dialog.close(); }
      else dialog.close();
    } catch { refreshPrompt(); }
    refreshPrompt();
  });
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    pendingPrompt = event;
    refreshPrompt();
    openInstall(true);
  });
  window.addEventListener('appinstalled', () => {
    installedByEvent = true;
    pendingPrompt = null;
    if (dialog.open) dialog.close();
    refreshPrompt();
  });
  window.addEventListener('online', showStatus);
  window.addEventListener('offline', showStatus);
  refreshPrompt();
  // Browser-native prompts require a user gesture and may not be supported.
  // Show our own non-recurring install help on the first visit as a fallback.
  window.addEventListener('load', () => {
    setTimeout(() => openInstall(true), 1500);
  }, {once: true});
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'}).then(reg => {
      const noticeUpdate = () => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          updateWaiting = true;
          showStatus();
        }
      };
      noticeUpdate();
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (worker) worker.addEventListener('statechange', noticeUpdate);
      });
      navigator.serviceWorker.ready.then(() => {
        offlineReady = true;
        showStatus();
      });
      // Check for a new release when the user returns to a long-lived app.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {});
      });
    }).catch(() => {
      status.textContent = 'Offline setup unavailable. Try reloading while online.';
      status.hidden = false;
    });
  }
  showStatus();
})();
