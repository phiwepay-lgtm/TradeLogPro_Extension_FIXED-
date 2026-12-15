/* Position Size Calculator (PSC) — content script.
 *
 * Draw a Long/Short Position tool on the chart, press PSC: Entry, Stop and
 * Target are read from the tool's labels (in any frame of the tab), the
 * position size is calculated from your balance and risk %, and "Apply size"
 * types it into the broker's lot field when one is on screen.
 *
 * Nothing is ever submitted: Apply only fills inputs the same way a person
 * would, and always falls back to copying the number.
 */
(() => {
  if (window.__pscInstalled) return;
  window.__pscInstalled = true;

  const M = window.PSCMath || null;
  const isTopFrame = (() => { try { return window.top === window; } catch { return false; } })();

  const SETTINGS_KEY = 'pscSettings';
  const POSITION_KEY = 'pscPanelPosition';

  const $ = (selector, root) => (root || document).querySelector(selector);

  /* ------------------------------------------------------------ messaging */

  const STALE = 'PSC was reloaded, so this page lost its connection. Refresh the tab (F5).';

  function extensionAlive() {
    try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch { return false; }
  }

  async function send(message) {
    if (!extensionAlive()) return { error: STALE, stale: true };
    try {
      const reply = await chrome.runtime.sendMessage(message);
      return reply || {};
    } catch (error) {
      const text = String(error?.message || error);
      if (/context invalidated|message port closed|receiving end does not exist/i.test(text)) {
        return { error: STALE, stale: true };
      }
      return { error: text };
    }
  }

  /* ------------------------------------------------------------- helpers */

  function escapeHtml(text) {
    return String(text || '').replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
  }

  function readNumber(input) {
    if (!input) return null;
    const raw = String(input.value || '').trim();
    if (!raw) return null;
    const parsed = M ? M.parseNumber(raw) : Number(raw);
    return parsed === null || Number.isNaN(parsed) ? null : Math.abs(parsed);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* denied */ }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;opacity:0';
      (document.body || document.documentElement).append(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  /* ------------------------------------------------------- chart reading */

  /**
   * Short visible texts from the page: the position tool draws its rows as
   * short labels ("Open 1.08421", "Stop", "1.08300", "Risk/Reward Ratio 2").
   * Element-level text is used so a row split across spans still reads whole.
   */
  function collectLabels(limit = 8000) {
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
        || /\b(?:open|entry|stop|sl|target|tp|long|short|position|reward|ratio)\b/i.test(text)
        || /\b[A-Z]{2,8}\b/.test(text); // EUR/USD, XAUUSD, NAS100, SPX…
      if (!useful) continue;
      if (node.closest && node.closest('#psc-shadow-host')) continue;

      let rect = null;
      try { rect = node.getBoundingClientRect(); } catch { /* no box */ }
      if (rect && (rect.width === 0 || rect.height === 0)) continue;

      seen.add(text);
      out.push({ text, x: rect ? rect.left + rect.width / 2 : 0, y: rect ? rect.top + rect.height / 2 : 0 });
    }
    return out;
  }

  /** Bare prices on screen (price tags on the scale, tool price labels). */
  function barePriceCandidates(labels) {
    const found = [];
    const seen = new Set();
    for (const label of labels || []) {
      if (!/^[-+]?\d[\d\s,']*(?:\.\d+)?$/.test(label.text)) continue;
      const price = M ? M.parsePositive(label.text) : Number(label.text);
      if (!(price > 0.0001) || price > 1_000_000) continue;
      const key = price.toFixed(8);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ price, x: label.x, y: label.y, text: label.text });
    }
    // Right side first — that is where the price scale and the tool's tags live.
    return found.sort((a, b) => b.x - a.x).slice(0, 8);
  }

  /**
   * Best-effort instrument read from the page (the legend usually says
   * "EUR/USD" or "XAUUSD"), so the contract value can be derived without
   * typing. Only ever fills an empty field, and only with something known.
   */
  function detectSymbol() {
    if (!M) return '';
    const known = (M.SYMBOLS || []).map(symbol => ({ symbol, key: symbol.replace(/[^A-Z0-9]/g, '') }));
    for (const label of collectLabels(4000)) {
      const text = label.text.trim().toUpperCase();
      const compactText = text.replace(/[^A-Z0-9]/g, '');
      if (compactText.length < 3 || compactText.length > 14) continue;
      const hit = known.find(entry => compactText.includes(entry.key));
      if (hit) return hit.symbol;
      if (/^[A-Z]{3}[\/\s][A-Z]{3}$/.test(text) || /^[A-Z]{6}$/.test(text)
        || /^[A-Z]{2,5}\d{2,5}$/.test(text)) {
        return text.replace(/\s+/g, '');
      }
    }
    return '';
  }

  async function scanChart() {
    const labels = collectLabels();
    const prices = M ? M.extractToolPrices(labels) : null;
    const candidates = barePriceCandidates(labels);
    return { prices, candidates };
  }

  /* ---------------------------------------------------------- ticket fill */

  const SIZE_RE = /\blots?\b|\bvolume\b|\bquantity\b|\bsize\b/;
  const PRICE_ROLES = [
    { key: 'entry', re: /\bentry\b|\bopen\b|\bopen price\b/ },
    { key: 'sl', re: /\bstop\b|\bsl\b/ },
    { key: 'tp', re: /\btarget\b|\btp\b|take\s*profit/ }
  ];

  function fieldHay(el) {
    const label = el.closest && el.closest('label');
    const near = el.closest && el.closest('[class*="field" i],[class*="group" i],[class*="row" i],div');
    const nearText = near ? (near.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90) : '';
    return {
      tight: [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('data-name'), label && label.textContent]
        .filter(Boolean).join(' ').toLowerCase(),
      near: [el.className, nearText].filter(Boolean).join(' ').toLowerCase()
    };
  }

  /**
   * Best visible input on the page whose label matches the role.
   * Tight matches (name / id / aria-label / placeholder / label) count double;
   * surrounding text counts single. Our own panel never qualifies.
   */
  function findTicketInput(roleRe, { sizeMode = false } = {}) {
    const pool = document.querySelectorAll('input, select');
    let best = null;
    let bestScore = 0;

    for (const el of pool) {
      if (el.disabled || el.readOnly) continue;
      if (el.type === 'hidden') continue;
      if (el.closest && el.closest('#psc-shadow-host')) continue;
      let rect = null;
      try { rect = el.getBoundingClientRect(); } catch { continue; }
      if (!rect || rect.width < 4 || rect.height < 4) continue;

      const { tight, near } = fieldHay(el);
      let score = 0;
      if (roleRe.test(tight)) score += 2;
      if (roleRe.test(near)) score += 1;
      if (score === 0) continue;
      if (sizeMode && score < 1) continue;
      if (!sizeMode && score < 2) continue; // prices need a tight label match
      if (score > bestScore) { best = el; bestScore = score; }
    }
    return best;
  }

  /** Fill an input the way a person would, firing the events frameworks watch. */
  function setValue(el, value) {
    if (!el) return false;
    const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement : window.HTMLInputElement;
    const descriptor = Object.getOwnPropertyDescriptor(proto.prototype, 'value');
    try {
      if (descriptor && descriptor.set) descriptor.set.call(el, String(value));
      else el.value = String(value);
    } catch {
      el.value = String(value);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  }

  /* ------------------------------------------------------------- shadow UI */

  const STYLE = `
    :host{all:initial}
    .psc-launch{position:fixed;left:18px;bottom:18px;z-index:2;border:0;border-radius:999px;padding:12px 16px;
      background:#0e7a5f;color:#fff;font:700 13px/1.2 system-ui,sans-serif;box-shadow:0 5px 24px #0008;
      cursor:pointer;pointer-events:auto;letter-spacing:.5px}
    .psc-launch:hover{background:#119375}
    .psc-launch.psc-open{background:#754cff}

    .psc-panel{position:fixed;z-index:10;width:min(320px,calc(100vw - 24px));max-height:min(86vh,620px);
      display:flex;flex-direction:column;background:#131722;border:1px solid #39445d;border-radius:14px;
      box-shadow:0 20px 60px #000c;font:13px/1.45 system-ui,sans-serif;color:#eef2ff;pointer-events:auto;overflow:hidden}
    .psc-panel *{box-sizing:border-box}
    .psc-panel.psc-collapsed{max-height:none}
    .psc-panel.psc-collapsed .psc-body{display:none}

    .psc-head{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#182034;
      border-bottom:1px solid #2b3550;cursor:grab;user-select:none;touch-action:none}
    .psc-head.dragging{cursor:grabbing}
    .psc-grip{color:#6f7f9c;font-size:11px}
    .psc-title{font:600 13px/1.2 system-ui;color:#fff;flex:1}
    .psc-mini-btn{border:0;background:#243049;color:#c9d7f2;border-radius:7px;width:24px;height:24px;cursor:pointer;font:600 13px/1 system-ui;padding:0}
    .psc-mini-btn:hover{background:#33405c}

    .psc-body{padding:10px 12px;overflow:auto}
    .psc-panel label{display:block;color:#aeb8cc;font-size:10px;margin:0 0 3px}
    .psc-panel input,.psc-panel select{display:block;width:100%;min-width:0;padding:7px;border:1px solid #343b4c;
      border-radius:7px;background:#1c2230;color:#fff;font:12px/1.4 system-ui;pointer-events:auto;user-select:text}
    .psc-panel input:focus,.psc-panel select:focus{outline:2px solid #4d7cff;outline-offset:1px;border-color:#4d7cff}
    .psc-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px 9px}
    .psc-field{margin-bottom:7px;min-width:0}

    .psc-sec{border-top:1px solid #232c42;margin-top:7px;padding-top:5px}
    .psc-sec:first-child{border-top:0;margin-top:0;padding-top:0}
    .psc-sec-toggle{display:flex;align-items:center;gap:7px;width:100%;border:0;background:transparent;color:#9db8ff;
      font:600 11px/1.4 system-ui;padding:3px 2px;cursor:pointer;text-align:left}
    .psc-sec-toggle:hover{color:#c3d4ff}
    .psc-sec-toggle::before{content:'▸';color:#6f7f9c;font-size:10px}
    .psc-sec.open>.psc-sec-toggle::before{content:'▾'}
    .psc-sec-hint{margin-left:auto;color:#7f8ea8;font-weight:400;font-size:10px}
    .psc-sec-body{padding-top:5px}

    .psc-actions{display:flex;gap:6px;margin-top:6px}
    .psc-btn{flex:1;border:1px solid #3d4d6b;background:#243551;color:#e7edff;border-radius:8px;
      padding:8px 9px;font:600 11.5px/1.2 system-ui;cursor:pointer}
    .psc-btn:hover{background:#2c3f5f}
    .psc-btn[disabled]{opacity:.5;cursor:default}
    .psc-primary{flex:1;border:0;background:linear-gradient(90deg,#0e7a5f,#12a584);color:#fff;border-radius:8px;
      padding:9px;font:700 12px/1.2 system-ui;cursor:pointer}
    .psc-primary:hover{filter:brightness(1.1)}
    .psc-primary[disabled]{opacity:.5;cursor:default}

    .psc-chips{display:flex;flex-wrap:wrap;gap:5px;margin:6px 0 2px}
    .psc-chip{border:1px solid #3a4763;background:#1b2a3f;color:#a9e7d4;border-radius:999px;padding:3px 9px;
      font:600 11px/1.3 ui-monospace,monospace;cursor:pointer}
    .psc-chip:hover{background:#233a55}

    .psc-result{margin-top:4px;padding:10px;background:#101a2a;border:1px solid #2d3d57;border-radius:10px;text-align:center}
    .psc-lot{font:700 30px/1.1 ui-monospace,SFMono-Regular,monospace;color:#7ef0cd}
    .psc-sub{color:#7f8ea8;font-size:10px;letter-spacing:2px;text-transform:uppercase;margin-top:2px}
    .psc-out{display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;color:#c5cee0;font-size:11px;margin:7px 0 2px}
    .psc-out b{color:#a4f0c7}
    .psc-note{color:#7f8ea8;font-size:10px;margin-top:6px;line-height:1.5}
    .psc-error{color:#ff7d8e;font-size:11px;min-height:14px;padding:6px 12px 8px}
    .psc-badge{display:inline-block;padding:1px 6px;border-radius:999px;font-size:9px;background:#3a2f12;color:#ffcb76;border:1px solid #6b5520}

    .psc-toast{position:fixed;left:18px;bottom:74px;max-width:300px;background:#18243a;color:#fff;border:1px solid #445779;
      border-radius:9px;padding:10px 13px;font:12.5px/1.45 system-ui;box-shadow:0 6px 24px #0008;pointer-events:auto;z-index:3}
  `;

  let ui = null;
  let panel = null;
  let launcher = null;
  let panelCollapsed = false;
  let pendingReading = null; // findings that arrive before the panel exists
  // Set by the panel while it is open so child-frame findings have a target.
  let applyReadingFromMessage = () => {};

  function ensureUi() {
    if (!isTopFrame) return null;
    if (ui && ui.host.isConnected) return ui;

    const host = document.createElement('div');
    host.id = 'psc-shadow-host';
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none';
    (document.body || document.documentElement).append(host);

    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    root.append(style);

    ui = { host, root };
    return ui;
  }

  let lastToast = { text: '', at: 0 };
  function showToast(text) {
    const context = ensureUi();
    if (!context) return;
    const now = Date.now();
    if (text === lastToast.text && now - lastToast.at < 2500) return; // one frame's read, one toast
    lastToast = { text, at: now };
    const toast = document.createElement('div');
    toast.className = 'psc-toast';
    toast.textContent = text;
    context.root.append(toast);
    setTimeout(() => toast.remove(), 5000);
  }

  function renderLauncher() {
    const context = ensureUi();
    if (!context) return;
    if ($('.psc-launch', context.root)) return;

    launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'psc-launch';
    launcher.textContent = 'PSC';
    launcher.title = 'Position Size Calculator — read the Long/Short Position tool and size the trade';
    launcher.addEventListener('click', togglePanel);
    context.root.append(launcher);
  }

  function togglePanel() {
    if (panel && panel.isConnected) {
      panel.remove();
      panel = null;
      if (launcher) launcher.classList.remove('psc-open');
      return;
    }
    openPanel();
  }

  /* --------------------------------------------------------------- panel */

  async function openPanel() {
    if (!isTopFrame) return;
    const context = ensureUi();
    if (!context) return;
    if (panel && panel.isConnected) return;

    const stored = await chrome.storage.local.get([POSITION_KEY, SETTINGS_KEY]).catch(() => ({}));
    const savedPosition = stored?.[POSITION_KEY] || null;
    const settings = stored?.[SETTINGS_KEY] || {};

    const element = document.createElement('section');
    element.className = 'psc-panel';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-label', 'Position Size Calculator');
    element.innerHTML = `
      <header class="psc-head" id="psc-head">
        <span class="psc-grip">⣿</span>
        <span class="psc-title">Position Size</span>
        <button class="psc-mini-btn" type="button" id="psc-collapse" title="Collapse">–</button>
        <button class="psc-mini-btn" type="button" id="psc-close" title="Close" aria-label="Close">×</button>
      </header>

      <div class="psc-body">
        <section class="psc-sec open" id="pscsec-chart">
          <button class="psc-sec-toggle" type="button" aria-expanded="true">From chart<span class="psc-sec-hint" id="psc-tool-hint">not read</span></button>
          <div class="psc-sec-body">
            <div class="psc-actions">
              <button class="psc-btn" type="button" id="psc-read">Read from chart</button>
            </div>
            <div class="psc-chips" id="psc-chips" hidden></div>
            <div class="psc-field">
              <label for="psc-direction">Direction</label>
              <select id="psc-direction"><option value="buy">Long</option><option value="sell">Short</option></select>
            </div>
            <div class="psc-grid">
              <div class="psc-field">
                <label for="psc-entry">Entry</label>
                <input id="psc-entry" inputmode="decimal" placeholder="from tool" spellcheck="false">
              </div>
              <div class="psc-field">
                <label for="psc-sl">Stop loss</label>
                <input id="psc-sl" inputmode="decimal" placeholder="from tool" spellcheck="false">
              </div>
            </div>
            <div class="psc-grid">
              <div class="psc-field">
                <label for="psc-tp">Take profit</label>
                <input id="psc-tp" inputmode="decimal" placeholder="from tool / R" spellcheck="false">
              </div>
              <div class="psc-field">
                <label for="psc-symbol">Instrument</label>
                <input id="psc-symbol" list="psc-symbols" placeholder="EUR/USD" spellcheck="false">
                <datalist id="psc-symbols">${((M && M.SYMBOLS) || ['EUR/USD']).map(s => `<option value="${escapeHtml(s)}"></option>`).join('')}</datalist>
              </div>
            </div>
          </div>
        </section>

        <section class="psc-sec open" id="pscsec-account">
          <button class="psc-sec-toggle" type="button" aria-expanded="true">Account<span class="psc-sec-hint" id="psc-acc-hint">balance · risk</span></button>
          <div class="psc-sec-body">
            <div class="psc-grid">
              <div class="psc-field">
                <label for="psc-balance">Balance</label>
                <input id="psc-balance" inputmode="decimal" placeholder="10000">
              </div>
              <div class="psc-field">
                <label for="psc-risk">Risk %</label>
                <input id="psc-risk" inputmode="decimal" placeholder="1">
              </div>
            </div>
            <div class="psc-grid">
              <div class="psc-field">
                <label for="psc-target-r">Target R → TP</label>
                <input id="psc-target-r" inputmode="decimal" placeholder="2">
              </div>
              <div class="psc-field">
                <label for="psc-pv">Per 1.0 / lot <span id="psc-pv-badge"></span></label>
                <input id="psc-pv" inputmode="decimal" placeholder="Auto">
              </div>
            </div>
            <div class="psc-actions">
              <button class="psc-btn" type="button" id="psc-tp-from-r">Set TP from Target R</button>
            </div>
          </div>
        </section>

        <section class="psc-sec open" id="pscsec-size">
          <button class="psc-sec-toggle" type="button" aria-expanded="true">Position size<span class="psc-sec-hint" id="psc-size-hint">—</span></button>
          <div class="psc-sec-body">
            <div class="psc-result">
              <div class="psc-lot" id="psc-lots">—</div>
              <div class="psc-sub">lots</div>
            </div>
            <div class="psc-out">
              <span>Risk <b id="psc-risk-amt">—</b></span>
              <span>Stop <b id="psc-stop-dist">—</b></span>
              <span>R:R <b id="psc-rr">—</b></span>
            </div>
            <div class="psc-actions">
              <button class="psc-primary" type="button" id="psc-apply" disabled>Apply size</button>
              <button class="psc-btn" type="button" id="psc-copy" disabled>Copy</button>
            </div>
            <div class="psc-actions">
              <button class="psc-btn" type="button" id="psc-apply-prices">Apply prices to ticket</button>
            </div>
            <div class="psc-note" id="psc-note">Draw a Long/Short Position tool, then press Read from chart.</div>
          </div>
        </section>
      </div>

      <div class="psc-error" id="psc-error" aria-live="polite"></div>
    `;

    context.root.append(element);
    panel = element;
    if (launcher) launcher.classList.add('psc-open');

    const field = id => $('#' + id, element);
    const errorBox = field('psc-error');

    /* ------------------------------------------------------- preferences */

    field('psc-balance').value = settings.balance ?? '';
    field('psc-risk').value = settings.riskPercent ?? '';
    field('psc-target-r').value = settings.targetR ?? '';
    if (!field('psc-symbol').value) {
      const detected = detectSymbol();
      if (detected) field('psc-symbol').value = detected;
    }

    const saveSettings = () => {
      chrome.storage.local.set({
        [SETTINGS_KEY]: {
          balance: field('psc-balance').value.trim(),
          riskPercent: field('psc-risk').value.trim(),
          targetR: field('psc-target-r').value.trim()
        }
      }).catch(() => {});
    };

    /* ------------------------------------------------- sections + collapse */

    element.querySelectorAll('.psc-sec').forEach(section => {
      const toggle = section.querySelector('.psc-sec-toggle');
      const body = section.querySelector('.psc-sec-body');
      if (!toggle || !body) return;
      toggle.addEventListener('click', () => {
        const willOpen = body.hidden;
        body.hidden = !willOpen;
        section.classList.toggle('open', willOpen);
        toggle.setAttribute('aria-expanded', String(willOpen));
      });
    });

    const applyCollapsed = () => {
      element.classList.toggle('psc-collapsed', panelCollapsed);
      field('psc-collapse').textContent = panelCollapsed ? '▴' : '–';
    };
    field('psc-collapse').addEventListener('click', () => {
      panelCollapsed = !panelCollapsed;
      applyCollapsed();
    });
    applyCollapsed();

    /* ------------------------------------------------------------ position */

    const place = position => {
      const width = 320;
      const height = element.offsetHeight || 470;
      const maxLeft = Math.max(8, window.innerWidth - width - 12);
      const maxTop = Math.max(8, window.innerHeight - Math.min(height, 200) - 12);
      let left = position && Number.isFinite(position.left) ? position.left : 18;
      let top = position && Number.isFinite(position.top)
        ? position.top
        : Math.max(60, window.innerHeight - height - 70);
      left = Math.min(Math.max(8, left), maxLeft);
      top = Math.min(Math.max(8, top), maxTop);
      element.style.left = left + 'px';
      element.style.top = top + 'px';
    };
    place(savedPosition);

    const head = field('psc-head');
    let dragStart = null;
    let pendingPosition = null;

    head.addEventListener('pointerdown', event => {
      if (event.target.closest('.psc-mini-btn')) return;
      const rect = element.getBoundingClientRect();
      dragStart = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
      head.classList.add('dragging');
      try { head.setPointerCapture(event.pointerId); } catch { /* older engines */ }
      event.preventDefault();
    });
    head.addEventListener('pointermove', event => {
      if (!dragStart) return;
      place({ left: dragStart.left + (event.clientX - dragStart.x), top: dragStart.top + (event.clientY - dragStart.y) });
      pendingPosition = { left: parseFloat(element.style.left) || 0, top: parseFloat(element.style.top) || 0 };
    });
    const endDrag = () => {
      if (!dragStart) return;
      dragStart = null;
      head.classList.remove('dragging');
      if (pendingPosition) chrome.storage.local.set({ [POSITION_KEY]: pendingPosition }).catch(() => {});
    };
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);

    const close = () => {
      element.remove();
      panel = null;
      applyReadingFromMessage = () => {};
      if (launcher) launcher.classList.remove('psc-open');
    };
    field('psc-close').addEventListener('click', close);
    ['keydown', 'keyup', 'keypress'].forEach(type => {
      element.addEventListener(type, event => {
        if (type === 'keydown' && event.key === 'Escape') close();
        event.stopPropagation();
      }, true);
    });

    /* ------------------------------------------------------------ numbers */

    const currentSuggested = { lots: 0, result: null };

    const recalc = () => {
      errorBox.textContent = '';
      const entry = readNumber(field('psc-entry'));
      const sl = readNumber(field('psc-sl'));
      const balance = readNumber(field('psc-balance'));
      const riskPercent = readNumber(field('psc-risk'));
      const targetR = readNumber(field('psc-target-r'));
      const direction = field('psc-direction').value;

      // Contract value: as typed, else derived from the instrument.
      let pv = readNumber(field('psc-pv'));
      let assumed = false;
      if (!(pv > 0) && M) {
        const model = M.pointValueFor(field('psc-symbol').value, entry);
        if (model.value) {
          pv = model.value;
          field('psc-pv').value = Number(model.value.toFixed(6));
          assumed = !!model.assumed;
          field('psc-note').textContent = model.note || '';
        }
      }
      field('psc-pv-badge').innerHTML = assumed ? '<span class="psc-badge">assumed</span>' : '';

      // No TP from the tool? Derive it from the Target R — "everything calculated".
      let tp = readNumber(field('psc-tp'));
      if (!(tp > 0) && entry && sl && targetR && M) {
        const derived = M.targetFromR(entry, sl, targetR, direction);
        if (derived) {
          tp = derived;
          field('psc-tp').value = String(derived);
        }
      }

      let result = null;
      if (M) {
        result = M.recommendLots({ balance, riskPercent, pointValue: pv, entry, sl, step: 0.01 });
      }

      const lots = result && result.suggested > 0 ? Number(result.suggested.toFixed(4)) : 0;
      currentSuggested.lots = lots;
      currentSuggested.result = result;

      field('psc-lots').textContent = lots > 0 ? String(lots) : '—';
      field('psc-size-hint').textContent = lots > 0 ? `${lots} lots` : '—';
      field('psc-risk-amt').textContent = result && result.riskAmount > 0 ? result.riskAmount.toFixed(2) : '—';
      field('psc-stop-dist').textContent = result && result.stopDistance > 0 ? String(Number(result.stopDistance.toFixed(6))) : '—';

      const rr = M && entry && sl && tp ? M.rewardRisk({ entry, sl, tp }) : null;
      field('psc-rr').textContent = rr === null ? '—' : `${Number(rr.toFixed(2))}:1`;

      field('psc-apply').disabled = !lots;
      field('psc-copy').disabled = !lots;

      if (!lots && balance && riskPercent && entry && sl && result && result.reason) {
        field('psc-note').textContent = result.reason;
      } else if (!field('psc-note').dataset.locked) {
        field('psc-note').textContent = lots
          ? 'Apply size types this into the broker lot field when one is visible.'
          : 'Draw a Long/Short Position tool, then press Read from chart.';
      }

      const accHint = field('psc-acc-hint');
      if (accHint) accHint.textContent = balance ? `${balance} @ ${riskPercent || 0}%` : 'balance · risk';
      saveSettings();
      return { lots, entry, sl, tp, pv, result };
    };

    ['psc-entry', 'psc-sl', 'psc-tp', 'psc-balance', 'psc-risk', 'psc-target-r', 'psc-pv'].forEach(id => {
      // Editing a price by hand releases the "read from tool" note, so the
      // calculator's own guidance takes over again.
      field(id).addEventListener('input', () => {
        if (['psc-entry', 'psc-sl', 'psc-tp'].includes(id)) delete field('psc-note').dataset.locked;
        recalc();
      });
      field(id).addEventListener('change', recalc);
    });
    ['psc-direction', 'psc-symbol'].forEach(id => {
      field(id).addEventListener('change', recalc);
    });

    field('psc-tp-from-r').addEventListener('click', () => {
      const entry = readNumber(field('psc-entry'));
      const sl = readNumber(field('psc-sl'));
      const targetR = readNumber(field('psc-target-r')) || 2;
      if (!M || !entry || !sl) {
        errorBox.textContent = 'Entry and stop loss are needed first.';
        return;
      }
      const tp = M.targetFromR(entry, sl, targetR, field('psc-direction').value);
      if (!tp) {
        errorBox.textContent = 'Could not derive a target from the stop distance.';
        return;
      }
      field('psc-tp').value = String(tp);
      recalc();
    });

    /* --------------------------------------------------- reading the tool */

    const renderChips = candidates => {
      const chips = field('psc-chips');
      if (!candidates || !candidates.length) {
        chips.hidden = true;
        chips.innerHTML = '';
        return;
      }
      chips.hidden = false;
      chips.innerHTML = `<span style="color:#7f8ea8;font-size:10px;align-self:center">Found:</span>`
        + candidates.slice(0, 6).map(c => `<button class="psc-chip" type="button" data-price="${c.price}">${escapeHtml(c.text)}</button>`).join('');
      chips.querySelectorAll('.psc-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          const price = chip.dataset.price;
          const order = ['psc-entry', 'psc-sl', 'psc-tp'];
          const target = order.map(field).find(input => !input.value) || field('psc-entry');
          target.value = price;
          recalc();
          showToast(`${price} → ${target.id.replace('psc-', '').toUpperCase()}`);
        });
      });
    };

    const applyReading = (prices, candidates) => {
      if (!field('psc-symbol').value) {
        const detected = detectSymbol();
        if (detected) field('psc-symbol').value = detected;
      }
      if (prices) {
        if (prices.direction) field('psc-direction').value = prices.direction;
        if (prices.entry) field('psc-entry').value = String(prices.entry);
        if (prices.sl) field('psc-sl').value = String(prices.sl);
        if (prices.tp) field('psc-tp').value = String(prices.tp);

        const got = ['entry', 'sl', 'tp'].filter(key => prices[key]).length;
        field('psc-tool-hint').textContent = got ? `${got}/3 from tool` : 'no labels found';
        if (got) {
          field('psc-note').dataset.locked = '1';
          field('psc-note').textContent = 'Read from the position tool — Apply size types it into the broker ticket.';
        }
      }
      renderChips(candidates);
      recalc();
      if (prices && (prices.entry || prices.sl)) {
        showToast(prices.entry && prices.sl
          ? 'Entry, stop and target read from the position tool.'
          : 'Partial read — fill the missing price by hand.');
      } else if (candidates && candidates.length) {
        showToast('No tool labels found — tap a detected price to fill a field.');
      } else {
        showToast('Nothing found. Select the position tool and press Read again.');
      }
    };

    applyReadingFromMessage = message => applyReading(message.prices, message.candidates);

    const requestScan = async () => {
      field('psc-tool-hint').textContent = 'reading…';
      const reply = await send({ type: 'psc:request-scan' });
      if (reply?.stale) errorBox.textContent = reply.error;
      setTimeout(() => {
        if (field('psc-tool-hint').textContent === 'reading…') field('psc-tool-hint').textContent = 'not found';
      }, 4000);
    };

    field('psc-read').addEventListener('click', requestScan);

    // Anything that arrived while the panel was being built.
    if (pendingReading) {
      const reading = pendingReading;
      pendingReading = null;
      applyReading(reading.prices, reading.candidates);
    }
    requestScan();

    /* ------------------------------------------------------------- apply */

    field('psc-apply').addEventListener('click', async () => {
      const { lots } = recalc();
      if (!lots) {
        errorBox.textContent = 'Fill balance, risk %, entry and stop first.';
        return;
      }
      const input = findTicketInput(SIZE_RE, { sizeMode: true });
      if (input) {
        setValue(input, lots);
        showToast(`${lots} lots entered into the ticket field.`);
      } else {
        const copied = await copyText(String(lots));
        showToast(copied
          ? `No lot field found on screen — ${lots} lots copied instead.`
          : `No lot field found — the size is ${lots} lots.`);
      }
    });

    field('psc-copy').addEventListener('click', async () => {
      const { lots } = recalc();
      if (!lots) return;
      const copied = await copyText(String(lots));
      showToast(copied ? `${lots} lots copied.` : `Size: ${lots} lots (copy blocked — select it manually).`);
    });

    field('psc-apply-prices').addEventListener('click', () => {
      const values = {
        entry: readNumber(field('psc-entry')),
        sl: readNumber(field('psc-sl')),
        tp: readNumber(field('psc-tp'))
      };
      let filled = 0;
      PRICE_ROLES.forEach(role => {
        if (!(values[role.key] > 0)) return;
        const input = findTicketInput(role.re);
        if (input && setValue(input, values[role.key])) filled++;
      });
      showToast(filled
        ? `Filled ${filled} price field${filled > 1 ? 's' : ''} on the ticket.`
        : 'No matching price fields found on the ticket.');
    });

    recalc();
  }

  /* --------------------------------------------------------- frame bridge */

  // Every frame answers scan requests; the background relays findings to the
  // top frame, where the panel lives.
  if (extensionAlive() && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message?.type === 'psc:scan') {
        scanChart()
          .then(({ prices, candidates }) => {
            const found = !!(prices && (prices.entry || prices.sl || prices.tp)) || candidates.length > 0;
            if (found) {
              if (isTopFrame) {
                // Apply our own findings directly — no round trip, no double toast.
                if (panel && panel.isConnected) applyReadingFromMessage({ prices, candidates });
                else pendingReading = { prices, candidates };
              } else {
                send({ type: 'psc:tool-prices', prices, candidates }).catch(() => {});
              }
            }
            sendResponse({ ok: true, found });
          })
          .catch(() => sendResponse({ ok: false }));
        return true;
      }

      if (message?.type === 'psc:tool-prices' && isTopFrame) {
        if (panel && panel.isConnected) applyReadingFromMessage(message);
        else pendingReading = { prices: message.prices, candidates: message.candidates };
        sendResponse?.({ ok: true });
        return false;
      }

      return false;
    });
  }

  /* ----------------------------------------------------------------- boot */

  if (isTopFrame) {
    // Defer until the body exists so the launcher always has a home.
    const boot = () => renderLauncher();
    if (document.body) boot();
    else document.addEventListener('DOMContentLoaded', boot, { once: true });
  }
})();
