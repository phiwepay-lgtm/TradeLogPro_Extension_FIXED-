/* Trade Alerts — injected into open tabs when an alert fires.
 *
 * Renders an overlay with the alert and a big Seen button, and beeps
 * continuously for up to 30 seconds (or until Seen). The background re-runs
 * this every 3 minutes while the alert is unacknowledged, so stepping away
 * and coming back starts the beep again.
 *
 * This file is idempotent: re-injection just re-shows the overlay.
 */
(() => {
  if (window.__tradeAlertBeepReady) return;
  window.__tradeAlertBeepReady = true;

  const BEEP_MS = 30000;
  let audioContext = null;
  let beepTimer = null;
  let stopTimer = null;
  let host = null;
  let root = null;
  let currentId = null;

  const CSS = `
    :host{all:initial}
    .ta-wrap{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;
      font:14px/1.5 system-ui,sans-serif}
    .ta-card{pointer-events:auto;min-width:300px;max-width:min(440px,calc(100vw - 24px));background:#1a0f14;
      border:2px solid #ff5a5f;border-radius:14px;box-shadow:0 12px 44px #000c,0 0 22px #ff5a5f66;
      padding:14px 16px;color:#ffe9ea;animation:ta-pulse 1s ease-in-out infinite}
    @keyframes ta-pulse{0%,100%{border-color:#ff5a5f}50%{border-color:#ffb020}}
    .ta-title{font:700 13px/1.2 system-ui;letter-spacing:1.5px;color:#ff8d9c;text-transform:uppercase;margin-bottom:6px}
    .ta-msg{font:600 15px/1.45 system-ui;color:#fff;margin-bottom:4px}
    .ta-sub{font:400 12px/1.4 system-ui;color:#ffb9be;margin-bottom:10px}
    .ta-seen{display:block;width:100%;border:0;border-radius:9px;padding:11px;font:700 14px/1.2 system-ui;
      background:linear-gradient(90deg,#ff5a5f,#ff8d3c);color:#2b0a0d;cursor:pointer}
    .ta-seen:hover{filter:brightness(1.08)}
    .ta-ringing{font:600 11px/1 system-ui;color:#ffb020;text-align:center;margin-top:8px;letter-spacing:.5px}
  `;

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = 'trade-alerts-host';
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    (document.body || document.documentElement).append(host);
    root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    root.append(style);
  }

  function beepOnce() {
    try {
      if (!audioContext) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioContext = new Ctx();
      }
      if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
      const osc = audioContext.createOscillator();
      const gain = audioContext.createGain();
      osc.type = 'square';
      osc.frequency.value = 950;
      osc.connect(gain);
      gain.connect(audioContext.destination);
      const t = audioContext.currentTime;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.22, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
      osc.start(t);
      osc.stop(t + 0.36);
    } catch { /* audio blocked — the notification still sounds */ }
  }

  function stopBeep() {
    if (beepTimer) { clearInterval(beepTimer); beepTimer = null; }
    if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
    try { if (audioContext && audioContext.state === 'running') audioContext.suspend().catch(() => {}); } catch { /* ignore */ }
  }

  function startBeep() {
    stopBeep();
    beepOnce();
    beepTimer = setInterval(beepOnce, 500);
    // 30 seconds of ringing, then silence until the next repeat.
    stopTimer = setTimeout(() => {
      if (beepTimer) { clearInterval(beepTimer); beepTimer = null; }
      const ringing = root && root.querySelector('.ta-ringing');
      if (ringing) ringing.textContent = '🔇 Sound off — press Seen to clear';
    }, BEEP_MS);
  }

  function dismiss(id) {
    if (id && currentId && id !== currentId) return;
    stopBeep();
    if (host) host.remove();
    host = null;
    root = null;
    currentId = null;
  }

  function show(alert) {
    ensureHost();
    currentId = alert && alert.id ? alert.id : currentId;

    const wrap = document.createElement('div');
    wrap.className = 'ta-wrap';
    wrap.innerHTML = `
      <div class="ta-card" role="alertdialog" aria-live="assertive">
        <div class="ta-title">🔔 Trade Alert</div>
        <div class="ta-msg"></div>
        <div class="ta-sub"></div>
        <button class="ta-seen" type="button">✔ Seen — stop the alarm</button>
        <div class="ta-ringing">🔊 Ringing… 30s</div>
      </div>`;

    wrap.querySelector('.ta-msg').textContent = (alert && (alert.message || alert.label)) || 'Price alert triggered';
    wrap.querySelector('.ta-sub').textContent = alert && alert.level != null
      ? `Level ${alert.level} · repeats every 3 min until Seen`
      : 'Repeats every 3 min until Seen';
    wrap.querySelector('.ta-seen').addEventListener('click', () => {
      const id = currentId;
      dismiss(null);
      try {
        if (chrome && chrome.runtime && chrome.runtime.id) {
          chrome.runtime.sendMessage({ type: 'alerts:ack', id }).catch(() => {});
        }
      } catch { /* page chrome is not the extension */ }
    });

    // Replacing keeps exactly one overlay, even on a repeat.
    if (root) root.innerHTML = '';
    const style = document.createElement('style');
    style.textContent = CSS;
    root.append(style, wrap);

    startBeep();
  }

  window.__tradeAlertShow = show;
  window.__tradeAlertDismiss = dismiss;
})();
