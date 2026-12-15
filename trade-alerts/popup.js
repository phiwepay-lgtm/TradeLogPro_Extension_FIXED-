(async () => {
  const list = document.getElementById('list');
  const summary = document.getElementById('summary');
  const status = document.getElementById('status');

  const load = async () => {
    const reply = await chrome.runtime.sendMessage({ type: 'alerts:list' }).catch(() => ({}));
    const alerts = reply?.alerts || [];

    if (!alerts.length) {
      summary.textContent = 'No alerts armed.';
      list.innerHTML = '<div class="empty">Open your chart, press 🔔 Alerts, pick a type and set a level.</div>';
      return;
    }

    const armed = alerts.filter(a => a.status === 'armed').length;
    const firing = alerts.filter(a => a.status === 'firing').length;
    summary.textContent = `${armed} armed${firing ? `, ${firing} ringing` : ''}.`;

    list.innerHTML = alerts.map(alert => `
      <div class="item" data-id="${alert.id}">
        <span class="dot ${alert.status === 'firing' ? 'firing' : ''}"></span>
        <div class="main"><b></b><span></span></div>
      </div>`).join('');

    [...list.querySelectorAll('.item')].forEach((item, index) => {
      const alert = alerts[index];
      item.querySelector('b').textContent = alert.label;
      item.querySelector('span').textContent = alert.kind === 'timer'
        ? `in ${alert.minutes} min · ${alert.status}`
        : `${alert.level} · ${alert.side} · ${alert.status}`;
    });
  };

  document.getElementById('refresh').addEventListener('click', load);

  document.getElementById('ack-all').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'alerts:ack' }).catch(() => {});
    status.textContent = 'All alerts silenced.';
    await load();
    setTimeout(() => { status.textContent = ''; }, 2500);
  });

  await load();
})();
