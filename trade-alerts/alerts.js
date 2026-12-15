/* Trade Alerts — content script.
 *
 * Top frame: the 🔔 Alerts button and menu. Click it with a trend line /
 * horizontal ray selected (or the Long/Short Position tool drawn), pick what
 * you want to be told about, and the level is calculated for you.
 *
 * Every frame: a 1-second poll of the live price. When price crosses an
 * armed level, the background fires a browser-wide notification and the
 * beeping overlay — regardless of which tab you are on.
 */
(() => {
  if (window.__tradeAlertsInstalled) return;
  window.__tradeAlertsInstalled = true;

  const M = window.TLAlertsMath || null;
  const isTopFrame = (() => { try { return window.top === window; } catch { return false; } })();

  const POLL_MS = 1000;

  /* ------------------------------------------------------------ messaging */

  async function send(message) {
    try {
      const reply = await chrome.runtime.sendMessage(message);
      return reply || {};
    } catch (error) {
      return { error: String(error?.message || error) };
    }
  }

  /* --------------------------------------------------------- page reading */

  /** Short visible texts — tool rows, drawing tags, legend pieces. */
  function collectLabels(limit = 6000) {
    const out = [];
    const seen = new Set();
    const scope = document.body || document.documentElement;
    if (!scope || typeof document.createTreeWalker !== 'function') return out;

    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
    let node;
    let examined = 0;
    while ((node = walker.nextNode()) && examined < limit) {
      examined++;
      if (node.children && node.children.length > 6) continue;
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 90 || seen.has(text)) continue;
      const useful = /\d/.test(text)
        || /\b(?:open|entry|stop|sl|target|tp|long|short|position|reward|ratio|swing|fib)\b/i.test(text);
      if (!useful) continue;
      if (node.closest && node.closest('#trade-alerts-host')) continue;

      let rect = null;
      try { rect = node.getBoundingClientRect(); } catch { /* no box */ }
      if (rect && (rect.width === 0 || rect.height === 0)) continue;

      seen.add(text);
      out.push({ text, x: rect ? rect.left + rect.width / 2 : 0, y: rect ? rect.top + rect.height / 2 : 0 });
    }
    return out;
  }

  /** Bare prices on screen: drawing tags on the scale, tool price labels. */
  function barePrices(labels) {
    const found = [];
    const seen = new Set();
    for (const label of labels || []) {
      if (!/^[-+]?\d[\d\s,'']*(?:\.\d+)?$/.test(label.text)) continue;
      const price = M ? M.parseNumber(label.text) : Number(label.text);
      if (!(price >= 0.5) || price > 10_000_000) continue;
      const key = price.toFixed(8);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ price, text: label.text, x: label.x, y: label.y });
    }
    return found.sort((a, b) => b.x - a.x).slice(0, 10);
  }

  /* -------------------------------------------------- live price tracking */

  const priceState = new Map(); // key → { value, changes, priority }

  function readPriceState() {
    const nodes = document.querySelectorAll(
      '[class*="price" i],[class*="last" i],[data-name*="price" i],[class*="value" i],'
      + '[class*="quote" i],[class*="bid" i],[class*="ask" i],[class*="legend" i]'
    );
    const seenKeys = new Set();
    let index = 0;

    for (const el of nodes) {
      index++;
      if (el.children && el.children.length > 4) continue;
      if (el.closest && el.closest('#trade-alerts-host')) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length > 30) continue;
      const value = M ? M.parsePrice(text) : null;
      if (value === null) continue;

      const cls = typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 2).join('.') : '';
      const key = `${el.tagName}#${el.id || ''}.${cls}|${el.getAttribute?.('data-name') || ''}|${index}`;
      seenKeys.add(key);

      const previous = priceState.get(key);
      if (previous) {
        if (previous.value !== value) previous.changes += 1;
        previous.value = value;
      } else {
        priceState.set(key, { value, changes: 0, priority: M ? M.pricePriority(key + ' ' + text) : 0 });
      }
    }

    for (const key of [...priceState.keys()]) {
      if (!seenKeys.has(key)) priceState.delete(key);
    }
    return priceState;
  }

  function currentPrice() {
    if (!M) return null;
    readPriceState();
    return M.pickLivePrice([...priceState.entries()].map(([key, state]) => ({
      key, value: state.value, changes: state.changes, priority: state.priority
    })));
  }

  /* ---------------------------------------------------------- alert store */

  let myTabId = null;
  let cachedAlerts = [];

  const refreshAlerts = async () => {
    const reply = await send({ type: 'alerts:list' });
    if (Array.isArray(reply.alerts)) cachedAlerts = reply.alerts;
    if (isTopFrame) renderAlertList();
    return cachedAlerts;
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.tradeAlerts) return;
    cachedAlerts = changes.tradeAlerts.newValue || [];
    if (isTopFrame) renderAlertList();
  });

  /* ------------------------------------------------------- crossing poller */

  const lastPrices = new Map(); // alert id → previous tick price

  function poll() {
    if (!M) return;
    const price = currentPrice();
    if (isTopFrame) updateLivePrice(price);

    if (price === null || myTabId === null) return;

    const armed = cachedAlerts.filter(alert =>
      alert.tabId === myTabId && alert.status === 'armed' && alert.kind === 'price' && alert.level != null);

    for (const alert of armed) {
      const previous = lastPrices.has(alert.id) ? lastPrices.get(alert.id) : price;
      lastPrices.set(alert.id, price);
      if (M.crossed(previous, price, alert.level, alert.side || 'any')) {
        send({ type: 'alerts:fire', id: alert.id, price });
        lastPrices.delete(alert.id);
      }
    }

    for (const id of [...lastPrices.keys()]) {
      if (!armed.some(alert => alert.id === id)) lastPrices.delete(id);
    }
  }

  /* ------------------------------------------------------------ shadow UI */

  const STYLE = `
    :host{all:initial}
    .ta-launch{position:fixed;left:18px;bottom:76px;z-index:2;border:0;border-radius:999px;padding:11px 15px;
      background:#b3261e;color:#fff;font:700 13px/1.2 system-ui,sans-serif;box-shadow:0 5px 24px #0008;
      cursor:pointer;pointer-events:auto;display:flex;align-items:center;gap:6px}
    .ta-launch:hover{background:#d13b32}
    .ta-count{background:#fff;color:#b3261e;border-radius:999px;padding:0 6px;font-size:11px}

    .ta-panel{position:fixed;z-index:10;width:min(320px,calc(100vw - 24px));max-height:min(86vh,640px);
      display:flex;flex-direction:column;background:#131722;border:1px solid #39445d;border-radius:14px;
      box-shadow:0 20px 60px #000c;font:13px/1.45 system-ui,sans-serif;color:#eef2ff;pointer-events:auto;overflow:hidden}
    .ta-panel *{box-sizing:border-box}
    .ta-head{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#182034;border-bottom:1px solid #2b3550;
      cursor:grab;user-select:none;touch-action:none}
    .ta-head.dragging{cursor:grabbing}
    .ta-title{font:600 13px/1.2 system-ui;color:#fff;flex:1}
    .ta-x{border:0;background:#243049;color:#c9d7f2;border-radius:7px;width:24px;height:24px;cursor:pointer;font:600 14px/1 system-ui;padding:0}
    .ta-x:hover{background:#33405c}
    .ta-body{padding:10px 12px;overflow:auto}
    .ta-panel label{display:block;color:#aeb8cc;font-size:10px;margin:0 0 3px}
    .ta-panel input,.ta-panel select{display:block;width:100%;padding:7px;border:1px solid #343b4c;border-radius:7px;
      background:#1c2230;color:#fff;font:12px/1.4 system-ui;user-select:text}
    .ta-panel input:focus,.ta-panel select:focus{outline:2px solid #4d7cff;outline-offset:1px;border-color:#4d7cff}
    .ta-row{display:flex;gap:6px;align-items:flex-end}
    .ta-row .ta-field{flex:1;min-width:0}
    .ta-btn{border:1px solid #3d4d6b;background:#243551;color:#e7edff;border-radius:8px;padding:8px 10px;
      font:600 11.5px/1.2 system-ui;cursor:pointer}
    .ta-btn:hover{background:#2c3f5f}
    .ta-primary{flex:1;border:0;background:linear-gradient(90deg,#b3261e,#e0563c);color:#fff;border-radius:8px;
      padding:10px;font:700 12.5px/1.2 system-ui;cursor:pointer}
    .ta-primary:hover{filter:brightness(1.1)}
    .ta-actions{display:flex;gap:6px;margin-top:8px}
    .ta-chips{display:flex;flex-wrap:wrap;gap:5px;margin:7px 0 2px}
    .ta-chip{border:1px solid #3a4763;background:#1b2a3f;color:#a9e7d4;border-radius:999px;padding:3px 9px;
      font:600 11px/1.3 ui-monospace,monospace;cursor:pointer}
    .ta-chip:hover{background:#233a55}
    .ta-preview{margin-top:8px;padding:8px 10px;background:#101a2a;border:1px solid #2d3d57;border-radius:9px;
      color:#c5cee0;font-size:11.5px}
    .ta-preview b{color:#7ef0cd}
    .ta-live{display:flex;justify-content:space-between;font-size:11px;color:#8798b5;margin-top:6px}
    .ta-live b{color:#ffcb76;font-family:ui-monospace,monospace}
    .ta-tool{font-size:11px;color:#9db8ff;margin-top:6px;line-height:1.5}
    .ta-list{margin-top:10px;border-top:1px solid #232c42;padding-top:8px}
    .ta-list h4{margin:0 0 6px;font-size:11px;color:#9db8ff;font-weight:600}
    .ta-item{display:flex;align-items:center;gap:8px;padding:6px 8px;background:#101724;border:1px solid #232c42;
      border-radius:8px;margin-bottom:5px;font-size:11.5px}
    .ta-dot{width:8px;height:8px;border-radius:99px;background:#4d7cff;flex:0 0 auto}
    .ta-dot.firing{background:#ff5a5f;animation:ta-blink .8s infinite}
    @keyframes ta-blink{50%{opacity:.25}}
    .ta-item-main{flex:1;min-width:0}
    .ta-item-main b{display:block;color:#fff;font-size:11.5px}
    .ta-item-main span{color:#8798b5;font-size:10.5px}
    .ta-clear{border:0;background:#243049;color:#c9d7f2;border-radius:6px;width:22px;height:22px;cursor:pointer;font:600 12px/1 system-ui;padding:0}
    .ta-clear:hover{background:#4a2430;color:#ff8d9c}
    .ta-empty{color:#7f8ea8;font-size:11px;padding:4px 2px}
    .ta-error{color:#ff7d8e;font-size:11px;min-height:14px;margin-top:6px}
    .ta-hint{color:#7f8ea8;font-size:10px;margin-top:7px;line-height:1.5}
    .ta-toast{position:fixed;left:18px;bottom:128px;max-width:300px;background:#18243a;color:#fff;border:1px solid #445779;
      border-radius:9px;padding:10px 13px;font:12.5px/1.45 system-ui;box-shadow:0 6px 24px #0008;pointer-events:auto;z-index:3}
  `;

  let ui = null;
  let panel = null;
  let launcher = null;
  let reading = { tool: null, candidates: [] };

  function ensureUi() {
    if (!isTopFrame) return null;
    if (ui && ui.host.isConnected) return ui;
    const host = document.createElement('div');
    host.id = 'trade-alerts-host';
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none';
    (document.body || document.documentElement).append(host);
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    root.append(style);
    ui = { host, root };
    return ui;
  }

  function showToast(text) {
    const context = ensureUi();
    if (!context) return;
    const toast = document.createElement('div');
    toast.className = 'ta-toast';
    toast.textContent = text;
    context.root.append(toast);
    setTimeout(() => toast.remove(), 5000);
  }

  function renderLauncher() {
    const context = ensureUi();
    if (!context) return;
    if ($('.ta-launch', context.root)) return;
    launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'ta-launch';
    launcher.innerHTML = '🔔 Alerts<span class="ta-count" hidden></span>';
    launcher.title = 'Set a price alert from your trend line, ray or position tool';
    launcher.addEventListener('click', togglePanel);
    context.root.append(launcher);
  }

  const $ = (selector, root) => (root || document).querySelector(selector);

  function updateLivePrice(price) {
    // The badge counts even while the menu is closed.
    const badge = launcher && launcher.querySelector('.ta-count');
    if (badge) {
      const armed = cachedAlerts.filter(a => a.status === 'armed' || a.status === 'firing').length;
      badge.hidden = armed === 0;
      badge.textContent = String(armed);
    }
    if (!panel || !panel.isConnected) return;
    const el = panel.querySelector('#ta-live-price');
    if (el) el.textContent = price === null ? '—' : String(price);
  }

  function togglePanel() {
    if (panel && panel.isConnected) { closePanel(); return; }
    openPanel();
  }

  function closePanel() {
    if (panel) panel.remove();
    panel = null;
  }

  /* --------------------------------------------------------------- panel */

  function openPanel() {
    if (!isTopFrame) return;
    const context = ensureUi();
    if (!context || (panel && panel.isConnected)) return;

    const element = document.createElement('section');
    element.className = 'ta-panel';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-label', 'Trade Alerts');
    element.innerHTML = `
      <header class="ta-head" id="ta-head">
        <span style="color:#6f7f9c;font-size:11px">⣿</span>
        <span class="ta-title">Trade Alerts</span>
        <button class="ta-x" type="button" title="Close" aria-label="Close">×</button>
      </header>
      <div class="ta-body">
        <div class="ta-actions">
          <button class="ta-btn" type="button" id="ta-read">📍 Read level from chart</button>
        </div>
        <div class="ta-chips" id="ta-chips" hidden></div>
        <div class="ta-tool" id="ta-tool"></div>

        <div style="margin-top:8px">
          <label for="ta-type">Alert type</label>
          <select id="ta-type">${(M ? M.ALERT_TYPES : []).map(type =>
            `<option value="${type.id}">${type.label.replace(/&/g, '&amp;')}</option>`).join('')}</select>
        </div>

        <div class="ta-row" style="margin-top:7px">
          <div class="ta-field">
            <label for="ta-level">Level</label>
            <input id="ta-level" inputmode="decimal" placeholder="auto / tap a price" spellcheck="false">
          </div>
          <button class="ta-btn" type="button" id="ta-use-live" title="Use the current price">⌖ now</button>
        </div>

        <div class="ta-row" style="margin-top:7px">
          <div class="ta-field">
            <label for="ta-direction">Direction (from tool)</label>
            <select id="ta-direction"><option value="">auto</option><option value="buy">Long</option><option value="sell">Short</option></select>
          </div>
        </div>

        <div class="ta-preview" id="ta-preview">—</div>
        <div class="ta-live"><span>Live price</span><b id="ta-live-price">—</b></div>

        <div class="ta-actions">
          <button class="ta-primary" type="button" id="ta-set">Set alert</button>
        </div>
        <div class="ta-error" id="ta-error" aria-live="polite"></div>

        <div class="ta-list">
          <h4>Active alerts</h4>
          <div id="ta-items"><div class="ta-empty">None yet.</div></div>
        </div>

        <div class="ta-hint">Draw a trend line / horizontal ray and select it, then press Read —
          or draw the Long/Short Position tool: R-based alerts compute from its entry and stop.
          Alarms fire as browser notifications with a 30-second beep on any open tab, repeating
          every 3 minutes until you press Seen.</div>
      </div>
    `;

    context.root.append(element);
    panel = element;

    const field = id => element.querySelector('#' + id);
    const errorBox = field('ta-error');

    field('ta-read').addEventListener('click', () => readChart(true));
    field('ta-type').addEventListener('change', () => { syncLevel(); errorBox.textContent = ''; });
    field('ta-direction').addEventListener('change', syncLevel);
    field('ta-level').addEventListener('input', updatePreview);
    field('ta-use-live').addEventListener('click', () => {
      const price = currentPrice();
      if (price === null) { errorBox.textContent = 'No live price found on this chart yet.'; return; }
      field('ta-level').value = String(price);
      updatePreview();
    });

    field('ta-set').addEventListener('click', setAlert);
    element.querySelector('.ta-x').addEventListener('click', closePanel);

    ['keydown', 'keyup', 'keypress'].forEach(type => {
      element.addEventListener(type, event => {
        if (type === 'keydown' && event.key === 'Escape') closePanel();
        event.stopPropagation();
      }, true);
    });

    // Drag by the header.
    const head = field('ta-head');
    let dragStart = null;
    head.addEventListener('pointerdown', event => {
      if (event.target.closest('.ta-x')) return;
      const rect = element.getBoundingClientRect();
      dragStart = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
      head.classList.add('dragging');
      try { head.setPointerCapture(event.pointerId); } catch { /* older engines */ }
      event.preventDefault();
    });
    head.addEventListener('pointermove', event => {
      if (!dragStart) return;
      const left = Math.min(Math.max(8, dragStart.left + event.clientX - dragStart.x), Math.max(8, window.innerWidth - 332));
      const top = Math.min(Math.max(8, dragStart.top + event.clientY - dragStart.y), Math.max(8, window.innerHeight - 120));
      element.style.left = left + 'px';
      element.style.top = top + 'px';
    });
    const endDrag = () => { dragStart = null; head.classList.remove('dragging'); };
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);

    element.style.left = '18px';
    element.style.top = Math.max(60, window.innerHeight - 620) + 'px';

    readChart(false);
    refreshAlerts();
    updatePreview();
  }

  /* ------------------------------------------------------- reading levels */

  function readChart(announce) {
    const labels = collectLabels();
    const tool = M ? M.extractToolPrices(labels) : null;
    const live = currentPrice();
    const candidates = (M ? barePrices(labels) : [])
      .filter(candidate => candidate.price !== live); // the live price is not a level

    reading = { tool, candidates };
    renderChips();
    renderTool();
    syncLevel();

    if (announce) {
      const got = tool && (tool.entry || tool.sl);
      showToast(got
        ? 'Read: entry/stop/target from the position tool.'
        : candidates.length
          ? `Read: ${candidates.length} level price${candidates.length > 1 ? 's' : ''} found — tap one.`
          : 'Nothing found. Select the drawing, or draw the position tool, then Read again.');
    }
  }

  function renderChips() {
    const chips = panel && panel.querySelector('#ta-chips');
    if (!chips) return;
    const list = reading.candidates || [];
    if (!list.length) { chips.hidden = true; chips.innerHTML = ''; return; }
    chips.hidden = false;
    chips.innerHTML = `<span style="color:#7f8ea8;font-size:10px;align-self:center">Levels on chart:</span>`
      + list.slice(0, 8).map(c => `<button class="ta-chip" type="button" data-price="${c.price}">${c.text}</button>`).join('');
    chips.querySelectorAll('.ta-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const input = panel.querySelector('#ta-level');
        input.value = chip.dataset.price;
        updatePreview();
      });
    });
  }

  function renderTool() {
    const box = panel && panel.querySelector('#ta-tool');
    if (!box) return;
    const tool = reading.tool;
    if (tool && (tool.entry || tool.sl)) {
      const dir = tool.direction === 'sell' ? 'short' : 'long';
      box.textContent = `Tool: ${tool.entry ?? '—'} / ${tool.sl ?? '—'} / ${tool.tp ?? '—'} (${dir})`;
      if (tool.direction && panel) {
        const direction = panel.querySelector('#ta-direction');
        if (direction && !direction.value) direction.value = tool.direction;
      }
    } else {
      box.textContent = '';
    }
  }

  function contextForLevel() {
    const tool = reading.tool || {};
    const levelInput = panel && panel.querySelector('#ta-level');
    const linePrice = levelInput && M ? M.parseNumber(levelInput.value) : null;
    const directionSelect = panel && panel.querySelector('#ta-direction');
    return {
      linePrice: linePrice !== null && linePrice > 0 ? linePrice : null,
      entry: tool.entry,
      sl: tool.sl,
      direction: (directionSelect && directionSelect.value) || tool.direction || ''
    };
  }

  function currentResolved() {
    if (!M || !panel) return null;
    const type = panel.querySelector('#ta-type').value;
    return M.levelFor(type, contextForLevel());
  }

  function syncLevel() {
    if (!panel) return;
    const resolved = currentResolved();
    if (!resolved) return;
    const input = panel.querySelector('#ta-level');
    if (resolved.kind === 'timer') input.value = '';
    else if (resolved.level != null) input.value = String(resolved.level);
    updatePreview();
  }

  function updatePreview() {
    if (!panel) return;
    const preview = panel.querySelector('#ta-preview');
    const resolved = currentResolved();
    if (!resolved) { preview.textContent = '—'; return; }

    if (resolved.kind === 'timer') {
      preview.innerHTML = `Fires <b>${resolved.minutes} minutes</b> after you set it — no price needed.`;
      return;
    }
    const typed = panel.querySelector('#ta-level').value;
    const level = typed ? Number(typed) : resolved.level;
    if (level == null || !Number.isFinite(level)) {
      preview.innerHTML = 'Tap a level from the chart, or type one — <b>level needed</b>.';
      return;
    }
    const side = resolved.side === 'above' ? '↑ crossing up' : resolved.side === 'below' ? '↓ crossing down' : '↔ either touch';
    preview.innerHTML = `Alert at <b>${level}</b> · ${side}`;
  }

  /* ------------------------------------------------------------ set alert */

  async function setAlert() {
    const errorBox = panel.querySelector('#ta-error');
    errorBox.textContent = '';

    if (!M) { errorBox.textContent = 'Alerts module failed to load — reload the tab.'; return; }

    const typeId = panel.querySelector('#ta-type').value;
    const type = M.findType(typeId);
    if (!type) { errorBox.textContent = 'Pick an alert type.'; return; }

    const resolved = M.levelFor(type, contextForLevel());
    const alert = {
      typeId: type.id,
      label: type.label,
      kind: resolved.kind,
      side: resolved.side || 'any',
      minutes: resolved.minutes || 0,
      direction: (panel.querySelector('#ta-direction').value || (reading.tool && reading.tool.direction) || '')
    };

    if (resolved.kind === 'timer') {
      // no level
    } else {
      const typed = panel.querySelector('#ta-level').value;
      const level = typed ? M.parseNumber(typed) : null;
      if (level === null || !(level > 0)) {
        errorBox.textContent = 'Set a level first: tap a price from the chart, use ⌖ now, or type it.';
        return;
      }
      alert.level = Math.abs(level);
    }

    const reply = await send({ type: 'alerts:set', alert });
    if (reply?.error) {
      errorBox.textContent = `Could not save: ${reply.error}`;
      return;
    }

    cachedAlerts = reply.alerts || cachedAlerts;
    renderAlertList();
    updateLivePrice(currentPrice());

    showToast(alert.kind === 'timer'
      ? `${alert.label} armed — fires in ${alert.minutes} min.`
      : `${alert.label} armed at ${alert.level} (${alert.side}).`);
  }

  function renderAlertList() {
    if (!panel || !panel.isConnected) return;
    const box = panel.querySelector('#ta-items');
    if (!box) return;

    const mine = cachedAlerts.filter(alert => alert.tabId === myTabId);
    if (!mine.length) {
      box.innerHTML = '<div class="ta-empty">None yet.</div>';
      return;
    }

    box.innerHTML = mine.map(alert => `
      <div class="ta-item" data-id="${alert.id}">
        <span class="ta-dot ${alert.status === 'firing' ? 'firing' : ''}"></span>
        <div class="ta-item-main">
          <b></b>
          <span></span>
        </div>
        <button class="ta-clear" type="button" title="Remove" aria-label="Remove">×</button>
      </div>`).join('');

    [...box.querySelectorAll('.ta-item')].forEach((item, index) => {
      const alert = mine[index];
      item.querySelector('b').textContent = alert.label;
      item.querySelector('span').textContent = alert.kind === 'timer'
        ? `in ${alert.minutes} min · ${alert.status}`
        : `${alert.level} · ${alert.side} · ${alert.status}`;
      item.querySelector('.ta-clear').addEventListener('click', async () => {
        await send({ type: 'alerts:ack', id: alert.id });
        await refreshAlerts();
      });
    });
  }

  /* ----------------------------------------------------------------- boot */

  (async () => {
    const hello = await send({ type: 'alerts:hello' });
    myTabId = hello?.tabId ?? null;
    await refreshAlerts();
    setInterval(poll, POLL_MS);
    poll();
  })();

  if (isTopFrame) {
    const boot = () => renderLauncher();
    if (document.body) boot();
    else document.addEventListener('DOMContentLoaded', boot, { once: true });
  }
})();
