(async () => {
  const balance = document.getElementById('balance');
  const risk = document.getElementById('risk');
  const targetR = document.getElementById('target-r');
  const status = document.getElementById('status');

  const stored = await chrome.storage.local.get('pscSettings').catch(() => ({}));
  const settings = stored.pscSettings || {};
  balance.value = settings.balance ?? '';
  risk.value = settings.riskPercent ?? '';
  targetR.value = settings.targetR ?? '';

  document.getElementById('save').addEventListener('click', async () => {
    const next = {
      balance: balance.value.trim(),
      riskPercent: risk.value.trim(),
      targetR: targetR.value.trim()
    };
    await chrome.storage.local.set({ pscSettings: next }).catch(() => {});
    status.textContent = 'Saved. The panel picks this up next time it opens.';
    setTimeout(() => { status.textContent = ''; }, 2600);
  });
})();
