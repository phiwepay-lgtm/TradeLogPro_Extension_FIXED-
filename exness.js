(() => {
  if (window.__tradeLogExnessInstalled) return;
  window.__tradeLogExnessInstalled = true;

  const M = window.TLXMath || null;
  const isTopFrame = (() => { try { return window.top === window; } catch { return false; } })();

  const symbols = (M && M.SYMBOLS) || ['EUR/USD', 'XAU/USD', 'GBP/USD', 'USD/JPY', 'NAS100', 'BTC/USD'];

  const executionTypes = [
    'VHB + Engulf Trigger',
    'VLB + Engulf Trigger',
    'VLB 1:2 (Scalp)',
    'VHB 1:2 (Scalp)'
  ];
  const biases = ['Continuation', 'Reversal', 'Range'];
  const managementTypes = ['Full TP', 'Partial + BE', 'Moved to BE', 'Trailed Stop', 'Manual Close', 'Stop Loss Hit', 'Time Exit'];
  const sessions = [
    { value: 'asian', label: 'Asian' },
    { value: 'london', label: 'London' },
    { value: 'new-york', label: 'New York' },
    { value: 'overlap', label: 'LDN/NY Overlap' }
  ];
  const emotions = ['😎 Confident', '😌 Calm', '😰 Fearful', '🤑 Greedy', '😫 FOMO', '😤 Revenge', '🧘 Patient', '😬 Anxious'];
  const entryTypes = [
    'BT 0.382',
    'FTB 0.382',
    'Open Play VHB or VLB',
    'Open Reversal Play VHB or VLB',
    'Scalp m5 HA VHB or VLB'
  ];

  // Only the panel's drag position is remembered. The form itself always opens
  // clean: no values carried over from a previous trade.
  const POSITION_KEY = 'tlxPanelPosition';

  const $ = (selector, root) => (root || document).querySelector(selector);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  /* ----------------------------------------------------------- messaging */

  const STALE = 'TradeLog Pro was reloaded, so this page lost its connection to the extension. '
    + 'Refresh this tab (F5) and the button will work again.';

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

  function localDateTime(date) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function newId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    } catch { /* fall through */ }
    return 'tlx-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function selectOptions(values, placeholder) {
    return `<option value="">${placeholder}</option>${values.map(item => {
      const value = typeof item === 'string' ? item : item.value;
      const label = typeof item === 'string' ? item : item.label;
      return `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
    }).join('')}`;
  }

  /** Screenshot URL check: http(s) links and data: images only. */
  function normaliseScreenshotUrl(raw) {
    const text = String(raw || '').trim();
    if (!text) return { url: '', error: '' };
    if (/^data:image\//i.test(text)) return { url: text, error: '' };
    try {
      const parsed = new URL(text);
      if (!/^https?:$/.test(parsed.protocol)) return { url: '', error: 'Use an http(s) link or a data: image.' };
      return { url: parsed.href, error: '' };
    } catch {
      return { url: '', error: 'That does not look like a link.' };
    }
  }

  /**
   * Downscale the screenshot to keep the journal payload small.
   * Always settles: if the image never decodes we fall back to the raw capture.
   */
  function compressShot(dataUrl) {
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(dataUrl), 2000);

      let img;
      try { img = new Image(); } catch { return finish(dataUrl); }

      img.onload = () => {
        try {
          const scale = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          finish(canvas.toDataURL('image/jpeg', 0.76));
        } catch {
          finish(dataUrl);
        }
      };
      img.onerror = () => finish(dataUrl);
      img.src = dataUrl;
    });
  }

  /* ------------------------------------------------------------ shadow UI */

  /**
   * A floating card in an open shadow root on the top frame. Shadow DOM keeps
   * the terminal's stylesheet away from the inputs (that is what previously
   * made typing impossible), and `all: initial` on the host stops inheritance.
   * There is no backdrop: the chart underneath stays clickable.
   */
  const STYLE = `
    :host{all:initial}
    .tlx-launch{position:fixed;right:18px;bottom:18px;z-index:2;border:0;border-radius:999px;padding:12px 17px;background:#385bff;color:#fff;font:600 13px/1.2 system-ui,sans-serif;box-shadow:0 5px 24px #0008;cursor:pointer;pointer-events:auto}
    .tlx-launch:hover{background:#4a6bff}

    /* Portrait phone card: the 150×200 template ratio (3:4) — 360×480 on a
     * normal screen, shrinking with the viewport but never leaving portrait. */
    .tlx-panel{position:fixed;z-index:10;width:min(360px,calc(100vw - 24px));height:min(480px,calc(100vh - 24px));display:flex;flex-direction:column;
      background:#131722;border:1px solid #39445d;border-radius:14px;box-shadow:0 20px 60px #000c;
      font:13px/1.45 system-ui,sans-serif;color:#eef2ff;pointer-events:auto;overflow:hidden}
    .tlx-panel *{box-sizing:border-box}
    /* Collapsed to the header: the chart underneath is fully interactive. */
    .tlx-panel.tlx-collapsed{height:auto}
    .tlx-panel.tlx-collapsed .tlx-body,.tlx-panel.tlx-collapsed .tlx-foot{display:none}

    .tlx-head{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#182034;border-bottom:1px solid #2b3550;cursor:grab;user-select:none;touch-action:none}
    .tlx-head.dragging{cursor:grabbing}
    .tlx-title{font:600 13px/1.2 system-ui,sans-serif;color:#fff;flex:1}
    .tlx-grip{color:#6f7f9c;font-size:11px;letter-spacing:1px}
    .tlx-close{border:0;background:#243049;color:#c9d7f2;border-radius:7px;width:24px;height:24px;cursor:pointer;font:600 14px/1 system-ui;padding:0}
    .tlx-close:hover{background:#33405c}
    .tlx-collapse{border:0;background:#243049;color:#c9d7f2;border-radius:7px;width:24px;height:24px;cursor:pointer;font:600 13px/1 system-ui;padding:0}
    .tlx-collapse:hover{background:#33405c}

    .tlx-body{padding:12px;overflow:auto;flex:1;min-height:0}

    /* Every input area sits behind its own toggle: click to expand the layout. */
    .tlx-sec{border-top:1px solid #232c42;margin-top:8px;padding-top:6px}
    .tlx-sec:first-child{border-top:0;margin-top:0;padding-top:0}
    .tlx-sec-toggle{display:flex;align-items:center;gap:7px;width:100%;border:0;background:transparent;color:#9db8ff;
      font:600 11px/1.4 system-ui,sans-serif;padding:4px 2px;cursor:pointer;text-align:left}
    .tlx-sec-toggle:hover{color:#c3d4ff}
    .tlx-sec-toggle::before{content:'▸';color:#6f7f9c;font-size:10px}
    .tlx-sec.open>.tlx-sec-toggle::before{content:'▾'}
    .tlx-sec-hint{margin-left:auto;color:#7f8ea8;font-weight:400;font-size:10px}
    .tlx-sec-body{padding-top:5px}
    .tlx-panel label{display:block;color:#aeb8cc;font-size:10px;margin:0 0 3px}
    .tlx-row{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px}
    .tlx-row-3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px 10px}
    .tlx-field{margin-bottom:8px;min-width:0}
    .tlx-input-wrap{display:flex;gap:4px}
    .tlx-panel input,.tlx-panel select{display:block;width:100%;min-width:0;padding:8px;border:1px solid #343b4c;border-radius:7px;
      background:#1c2230;color:#fff;font:12px/1.4 system-ui,sans-serif;pointer-events:auto;user-select:text}
    .tlx-panel input:focus,.tlx-panel select:focus{outline:2px solid #4d7cff;outline-offset:1px;border-color:#4d7cff}
    .tlx-panel input[readonly]{color:#93a1bb}
    .tlx-paste{flex:0 0 auto;border:1px solid #3a4763;background:#233149;color:#c9d7f2;border-radius:7px;padding:0 8px;cursor:pointer;font:600 11px/1 system-ui}
    .tlx-paste:hover{background:#2c3d5b}

    .tlx-shot{border:1px solid #2b3550;border-radius:10px;padding:8px;margin-bottom:10px;background:#0f1725}
    .tlx-shot img{width:100%;max-height:150px;object-fit:contain;border-radius:7px;background:#080b12;display:block}
    .tlx-shot-empty{color:#8798b5;font-size:11px;padding:14px 8px;text-align:center;line-height:1.5}
    .tlx-shot-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
    .tlx-url-row{display:flex;gap:4px;margin-top:8px}

    .tlx-btn{border:0;border-radius:8px;padding:8px 11px;font:600 11.5px/1.2 system-ui,sans-serif;cursor:pointer;color:#e7edff;background:#243551;border:1px solid #3d4d6b}
    .tlx-btn:hover{background:#2c3f5f}
    .tlx-btn[disabled]{opacity:.5;cursor:default}

    .tlx-tags{margin-top:6px;border-top:1px solid #232c42;padding-top:8px}
    .tlx-tags summary{cursor:pointer;color:#9db8ff;font:600 11px/1.4 system-ui;padding:3px 0;list-style:none}
    .tlx-tags summary::-webkit-details-marker{display:none}
    .tlx-tags summary::before{content:'▸ ';color:#6f7f9c}
    .tlx-tags[open] summary::before{content:'▾ '}

    .tlx-risk{margin-top:8px;padding:10px;background:#101a2a;border:1px solid #2d3d57;border-radius:10px}
    .tlx-risk h3{font-size:11.5px;margin:0 0 7px;color:#9db8ff;font-weight:600}
    .tlx-risk .tlx-row-3{margin-bottom:6px}
    .tlx-out{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;color:#c5cee0;font-size:11px;margin:6px 0}
    .tlx-out b{color:#a4f0c7}
    .tlx-badge{display:inline-block;padding:1px 6px;border-radius:999px;font-size:9px;margin-left:4px;background:#3a2f12;color:#ffcb76;border:1px solid #6b5520}

    .tlx-foot{padding:10px 12px;border-top:1px solid #232c42;background:#101724}
    .tlx-error{color:#ff7d8e;font-size:11px;min-height:14px;margin-bottom:6px}
    .tlx-hint{color:#7f8ea8;font-size:10px;margin-bottom:7px}
    .tlx-actions{display:flex;gap:8px}
    .tlx-send{flex:1;background:linear-gradient(90deg,#3264ff,#754cff);color:#fff;border:0;border-radius:8px;padding:10px;font:600 12.5px/1.2 system-ui;cursor:pointer}
    .tlx-send:hover{filter:brightness(1.08)}
    .tlx-cancel{background:#252c3b;color:#ddd;border:0;border-radius:8px;padding:10px 14px;font:600 12px/1.2 system-ui;cursor:pointer}

    .tlx-toast{position:fixed;right:18px;bottom:74px;max-width:320px;background:#18243a;color:#fff;border:1px solid #445779;border-radius:9px;padding:11px 14px;font:12.5px/1.45 system-ui;box-shadow:0 6px 24px #0008;pointer-events:auto}
    @media(max-width:420px){.tlx-row,.tlx-row-3{grid-template-columns:1fr 1fr}}
  `;

  let ui = null;
  let panel = null;
  // Collapsed-to-header state lasts for the page load: reopening the panel
  // starts expanded (a clean, predictable layout) but the choice sticks while
  // you work, so one click can clear the chart and leave it clear.
  let panelCollapsed = false;

  function ensureUi() {
    if (!isTopFrame) return null;
    if (ui && ui.host.isConnected) return ui;

    const host = document.createElement('div');
    host.id = 'tlx-shadow-host';
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    (document.body || document.documentElement).append(host);

    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLE;
    root.append(style);

    ui = { host, root };
    return ui;
  }

  function renderLauncher() {
    const context = ensureUi();
    if (!context) return;
    if ($('.tlx-launch', context.root)) return;

    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'tlx-launch';
    launcher.textContent = '＋ Log trade';
    launcher.title = 'Open the TradeLog Pro panel (drag it anywhere)';
    launcher.addEventListener('click', () => openPanel(''));
    context.root.append(launcher);
  }

  function showToast(text) {
    const context = ensureUi();
    if (!context) return;
    const toast = document.createElement('div');
    toast.className = 'tlx-toast';
    toast.textContent = text;
    context.root.append(toast);
    setTimeout(() => toast.remove(), 6000);
  }

  /* ---------------------------------------------------------- clipboard */

  /**
   * Clipboard reads are only allowed with a user gesture and, on some pages,
   * an explicit permission. Always resolve: the caller shows the fallback hint
   * ("press Ctrl+V") when this returns null.
   */
  async function readClipboard() {
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const text = await navigator.clipboard.readText();
        if (text) return text;
      }
    } catch { /* denied */ }
    return null;
  }

  /* --------------------------------------------------------------- panel */

  async function openPanel(direction) {
    if (!isTopFrame) {
      await send({ type: 'open-trade-panel', direction: direction || '' });
      return;
    }

    const context = ensureUi();
    if (!context) return;
    if (panel && panel.isConnected) return;

    const stored = await chrome.storage.local.get(POSITION_KEY).catch(() => ({}));
    const savedPosition = stored?.[POSITION_KEY] || null;

    const now = new Date();
    let screenshot = '';
    let screenshotUrl = '';

    const capture = await send({ type: 'capture-visible-tab' });
    if (capture?.screenshot) screenshot = await compressShot(capture.screenshot);
    const captureError = capture?.error || '';

    const element = document.createElement('section');
    element.className = 'tlx-panel';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-label', 'Log a trade');
    element.innerHTML = `
      <header class="tlx-head" id="tlx-head">
        <span class="tlx-grip">⣿</span>
        <span class="tlx-title">Log trade</span>
        <button class="tlx-collapse" type="button" id="tlx-collapse" title="Collapse — keep the chart clear" aria-label="Collapse panel">–</button>
        <button class="tlx-close" type="button" title="Close" aria-label="Close">×</button>
      </header>

      <div class="tlx-body">
        <section class="tlx-sec" id="sec-shot">
          <button class="tlx-sec-toggle" type="button" aria-expanded="false">Screenshot<span class="tlx-sec-hint" id="sec-shot-hint">none</span></button>
          <div class="tlx-sec-body" hidden>
        <div class="tlx-shot">
          <div id="tlx-shot-slot"></div>
          <div class="tlx-shot-actions">
            <button class="tlx-btn" type="button" id="tlx-retake">Retake screenshot</button>
            <button class="tlx-btn" type="button" id="tlx-use-url">Paste image URL</button>
            <button class="tlx-btn" type="button" id="tlx-clear-shot">Remove</button>
          </div>
          <div class="tlx-url-row" id="tlx-url-row" hidden>
            <input id="tlx-url" type="url" placeholder="https://…/chart.png" spellcheck="false">
            <button class="tlx-btn" type="button" id="tlx-url-apply">Use</button>
          </div>
        </div>
          </div>
        </section>

        <section class="tlx-sec open" id="sec-setup">
          <button class="tlx-sec-toggle" type="button" aria-expanded="true">Setup<span class="tlx-sec-hint">entry · stop · target</span></button>
          <div class="tlx-sec-body">
        <div class="tlx-row">
          <div class="tlx-field">
            <label for="tlx-symbol">Instrument</label>
            <input id="tlx-symbol" list="tlx-symbols" placeholder="EUR/USD" spellcheck="false">
            <datalist id="tlx-symbols">${symbols.map(item => `<option value="${item}"></option>`).join('')}</datalist>
          </div>
          <div class="tlx-field">
            <label for="tlx-dir">Direction</label>
            <select id="tlx-dir"><option value="buy">Long</option><option value="sell">Short</option></select>
          </div>
        </div>

        <div class="tlx-row">
          <div class="tlx-field">
            <label for="tlx-entry">Entry price</label>
            <div class="tlx-input-wrap">
              <input id="tlx-entry" inputmode="decimal" placeholder="Type or paste" spellcheck="false">
              <button class="tlx-paste" type="button" data-target="tlx-entry" title="Paste from clipboard">Paste</button>
            </div>
          </div>
          <div class="tlx-field">
            <label for="tlx-sl">Stop loss</label>
            <div class="tlx-input-wrap">
              <input id="tlx-sl" inputmode="decimal" placeholder="Type or paste" spellcheck="false">
              <button class="tlx-paste" type="button" data-target="tlx-sl" title="Paste from clipboard">Paste</button>
            </div>
          </div>
        </div>

        <div class="tlx-row">
          <div class="tlx-field">
            <label for="tlx-tp">Take profit</label>
            <div class="tlx-input-wrap">
              <input id="tlx-tp" inputmode="decimal" placeholder="Type or paste" spellcheck="false">
              <button class="tlx-paste" type="button" data-target="tlx-tp" title="Paste from clipboard">Paste</button>
            </div>
          </div>
          <div class="tlx-field">
            <label for="tlx-lots">Lot size</label>
            <div class="tlx-input-wrap">
              <input id="tlx-lots" inputmode="decimal" placeholder="Type or paste" spellcheck="false">
              <button class="tlx-paste" type="button" data-target="tlx-lots" title="Paste from clipboard">Paste</button>
            </div>
          </div>
        </div>

        <div class="tlx-row">
          <div class="tlx-field">
            <label for="tlx-date">Trade date &amp; time</label>
            <input id="tlx-date" type="datetime-local">
          </div>
        </div>
          </div>
        </section>

        <section class="tlx-sec open" id="sec-result">
          <button class="tlx-sec-toggle" type="button" aria-expanded="true">Result &amp; exit<span class="tlx-sec-hint">outcome required</span></button>
          <div class="tlx-sec-body">
        <div class="tlx-field" style="margin-bottom:8px">
          <label for="tlx-outcome">Outcome</label>
          <select id="tlx-outcome">${selectOptions([{ value: 'win', label: 'Win' }, { value: 'loss', label: 'Loss' }, { value: 'be', label: 'Break even' }, { value: 'pending', label: 'Open / pending' }], 'Select outcome…')}</select>
        </div>

        <div class="tlx-row">
          <div class="tlx-field">
            <label for="tlx-exit">Exit price</label>
            <div class="tlx-input-wrap">
              <input id="tlx-exit" inputmode="decimal" placeholder="Where you closed" spellcheck="false">
              <button class="tlx-paste" type="button" data-target="tlx-exit" title="Paste from clipboard">Paste</button>
            </div>
          </div>
          <div class="tlx-field">
            <label for="tlx-closed">Closed at</label>
            <input id="tlx-closed" type="datetime-local">
          </div>
        </div>

        <div class="tlx-out" id="tlx-result-out">
          <span>P&amp;L <b id="tlx-result-pnl">—</b></span>
          <span>R <b id="tlx-result-r">—</b></span>
          <span>Duration <b id="tlx-result-duration">—</b></span>
        </div>
        <div class="tlx-hint" id="tlx-result-note"></div>
          </div>
        </section>

        <details class="tlx-tags" id="tlx-tags">
          <summary>Journal tags (optional) <span id="tlx-tag-count" style="color:#7f8ea8;font-weight:400">0/6 set</span></summary>
          <div class="tlx-row">
            <div class="tlx-field">
              <label for="tlx-exec">Execution type</label>
              <select id="tlx-exec">${selectOptions(executionTypes, '—')}</select>
            </div>
            <div class="tlx-field">
              <label for="tlx-bias">Setup</label>
              <select id="tlx-bias">${selectOptions(biases, '—')}</select>
            </div>
          </div>
          <div class="tlx-row">
            <div class="tlx-field">
              <label for="tlx-mgmt">Trade management</label>
              <select id="tlx-mgmt">${selectOptions(managementTypes, '—')}</select>
            </div>
            <div class="tlx-field">
              <label for="tlx-session">Session</label>
              <select id="tlx-session">${selectOptions(sessions, '—')}</select>
            </div>
          </div>
          <div class="tlx-row">
            <div class="tlx-field">
              <label for="tlx-emotion">Emotion</label>
              <select id="tlx-emotion">${selectOptions(emotions, '—')}</select>
            </div>
            <div class="tlx-field">
              <label for="tlx-type">Entry type</label>
              <select id="tlx-type">${selectOptions(entryTypes, '—')}</select>
            </div>
          </div>
        </details>

        <section class="tlx-sec" id="sec-calc">
          <button class="tlx-sec-toggle" type="button" aria-expanded="false">Lot size calculator<span class="tlx-sec-hint" id="sec-calc-hint">balance · risk</span></button>
          <div class="tlx-sec-body" hidden>
        <section class="tlx-risk" aria-label="Lot size calculator">
          <h3>Suggested size <span style="color:#7f8ea8;font-weight:400">(optional)</span></h3>
          <div class="tlx-row-3">
            <div class="tlx-field">
              <label for="tlx-balance">Balance</label>
              <input id="tlx-balance" inputmode="decimal" placeholder="Account">
            </div>
            <div class="tlx-field">
              <label for="tlx-risk-pct">Risk %</label>
              <input id="tlx-risk-pct" inputmode="decimal" placeholder="1">
            </div>
            <div class="tlx-field">
              <label for="tlx-point-value">Per 1.0 / lot <span id="tlx-pv-badge"></span></label>
              <input id="tlx-point-value" inputmode="decimal" placeholder="Auto">
            </div>
          </div>
          <div class="tlx-out">
            <span>Risk budget <b id="tlx-risk-budget">—</b></span>
            <span>Suggested lot <b id="tlx-recommended-lot">—</b></span>
          </div>
          <div class="tlx-actions">
            <button class="tlx-btn" type="button" id="tlx-apply-lot">Use suggested lot</button>
          </div>
          <div class="tlx-hint" id="tlx-risk-note"></div>
        </section>
          </div>
        </section>
      </div>

      <footer class="tlx-foot">
        <div class="tlx-error" id="tlx-error" aria-live="polite"></div>
        <div class="tlx-hint" id="tlx-hint"></div>
        <div class="tlx-actions">
          <button class="tlx-send" type="button" id="tlx-send">Send to TradeLog</button>
          <button class="tlx-cancel" type="button" id="tlx-cancel">Cancel</button>
        </div>
      </footer>
    `;

    context.root.append(element);
    panel = element;

    const field = id => $('#' + id, element);
    const errorBox = field('tlx-error');
    const hint = field('tlx-hint');

    const close = () => {
      element.remove();
      panel = null;
    };

    /* ------------------------------------------------------- expand/toggle */

    /** Expand a section (the wrapper around an input area). */
    const openSection = section => {
      if (!section) return;
      section.classList.add('open');
      const body = section.querySelector('.tlx-sec-body');
      if (body) body.hidden = false;
      const toggle = section.querySelector('.tlx-sec-toggle');
      if (toggle) toggle.setAttribute('aria-expanded', 'true');
    };

    /** Report a validation error and expand whichever section holds the field. */
    const fail = (message, ...ids) => {
      errorBox.textContent = message;
      ids.forEach(id => {
        const el = field(id);
        if (el) openSection(el.closest('.tlx-sec'));
      });
    };

    // Each section's header toggles its own body open/closed.
    element.querySelectorAll('.tlx-sec').forEach(section => {
      const toggle = section.querySelector('.tlx-sec-toggle');
      const body = section.querySelector('.tlx-sec-body');
      if (!toggle || !body) return;
      toggle.addEventListener('click', () => {
        const willOpen = body.hidden;
        body.hidden = !willOpen;
        section.classList.toggle('open', willOpen);
        toggle.setAttribute('aria-expanded', String(willOpen));
      });
    });

    /* ------------------------------------------------- collapse the panel */

    const collapseButton = field('tlx-collapse');
    const applyCollapsed = () => {
      element.classList.toggle('tlx-collapsed', panelCollapsed);
      collapseButton.textContent = panelCollapsed ? '▴' : '–';
      collapseButton.title = panelCollapsed ? 'Expand the panel' : 'Collapse — keep the chart clear';
    };
    collapseButton.addEventListener('click', () => {
      panelCollapsed = !panelCollapsed;
      applyCollapsed();
    });
    applyCollapsed();

    /* ------------------------------------------------------------ position */

    const place = position => {
      const width = 360;
      const maxLeft = Math.max(8, window.innerWidth - width - 12);
      const maxTop = Math.max(8, window.innerHeight - 180);
      let left = position && Number.isFinite(position.left) ? position.left : window.innerWidth - width - 24;
      let top = position && Number.isFinite(position.top) ? position.top : 80;
      left = Math.min(Math.max(8, left), maxLeft);
      top = Math.min(Math.max(8, top), maxTop);
      element.style.left = left + 'px';
      element.style.top = top + 'px';
    };

    place(savedPosition);

    const head = field('tlx-head');
    let dragStart = null;
    let pendingPosition = null;

    head.addEventListener('pointerdown', event => {
      if (event.target.closest('.tlx-close, .tlx-collapse')) return;
      const rect = element.getBoundingClientRect();
      dragStart = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
      head.classList.add('dragging');
      try { head.setPointerCapture(event.pointerId); } catch { /* older engines */ }
      event.preventDefault();
    });

    head.addEventListener('pointermove', event => {
      if (!dragStart) return;
      const left = dragStart.left + (event.clientX - dragStart.x);
      const top = dragStart.top + (event.clientY - dragStart.y);
      place({ left, top });
      // Read back what place() actually applied (clamped to the viewport) rather
      // than offsetLeft, which depends on layout.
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

    // Double-click the header to collapse/expand — one gesture to hand the
    // whole chart back to the terminal.
    head.addEventListener('dblclick', event => {
      if (event.target.closest('.tlx-close, .tlx-collapse')) return;
      panelCollapsed = !panelCollapsed;
      applyCollapsed();
    });

    /* ----------------------------------------------------------- screenshot */

    const shotSlot = field('tlx-shot-slot');
    const urlRow = field('tlx-url-row');
    const urlInput = field('tlx-url');

    const renderShot = () => {
      const source = screenshot || screenshotUrl;
      if (source) {
        shotSlot.innerHTML = `<img src="${escapeHtml(source)}" alt="Trade screenshot">`;
      } else {
        shotSlot.innerHTML = '<div class="tlx-shot-empty">No screenshot yet.<br>Retake it, or paste an image link.</div>';
      }
      field('tlx-clear-shot').disabled = !source;
      const hint = field('sec-shot-hint');
      if (hint) hint.textContent = source ? 'attached' : 'none';
    };

    const retake = async () => {
      const button = field('tlx-retake');
      button.disabled = true;
      button.textContent = 'Capturing…';
      const fresh = await send({ type: 'capture-visible-tab' });
      button.disabled = false;
      button.textContent = 'Retake screenshot';

      if (fresh?.screenshot) {
        screenshot = await compressShot(fresh.screenshot);
        screenshotUrl = '';
        renderShot();
        errorBox.textContent = '';
      } else {
        errorBox.textContent = `Could not capture: ${fresh?.error || 'Chrome returned no image.'}`;
        openSection($('#sec-shot', element));
      }
    };

    field('tlx-retake').addEventListener('click', retake);

    field('tlx-use-url').addEventListener('click', async () => {
      urlRow.hidden = !urlRow.hidden;
      if (urlRow.hidden) return;
      urlInput.focus();
      // Offer the clipboard if it holds a link, rather than making them paste twice.
      const text = await readClipboard();
      if (text && !urlInput.value) {
        const parsed = normaliseScreenshotUrl(text);
        if (parsed.url) urlInput.value = parsed.url;
      }
    });

    field('tlx-url-apply').addEventListener('click', () => {
      const parsed = normaliseScreenshotUrl(urlInput.value);
      if (parsed.error) {
        errorBox.textContent = parsed.error;
        return;
      }
      errorBox.textContent = '';
      if (parsed.url) {
        screenshotUrl = parsed.url;
        screenshot = '';
        renderShot();
        urlRow.hidden = true;
      }
    });

    field('tlx-clear-shot').addEventListener('click', () => {
      screenshot = '';
      screenshotUrl = '';
      urlInput.value = '';
      renderShot();
    });

    renderShot();
    if (captureError && !screenshot) {
      errorBox.textContent = `Screenshot unavailable: ${captureError}`;
      openSection($('#sec-shot', element));
    }

    /* --------------------------------------------------------------- start */

    // A clean panel. Only things that describe *this* moment are set: the
    // direction (from the double-click, else Long) and the current date/time.
    // No trade values, sizes, prices, tags or screenshots are carried over.
    field('tlx-dir').value = direction === 'sell' ? 'sell' : 'buy';
    field('tlx-date').value = localDateTime(now);
    field('tlx-closed').value = localDateTime(now);

    /* ----------------------------------------------------------- numbers */

    /**
     * Pasted broker values arrive as "1.0842", "$1,084.20" or "0.10 lots".
     * Clean them as they arrive rather than rejecting the paste.
     */
    const cleanField = input => {
      if (!M) return;
      const raw = input.value;
      if (!raw) return;
      const parsed = M.parseNumber(raw);
      if (parsed === null || parsed === 0) return;
      // Keep sign only where a sign is meaningful (none of these fields are negative).
      const cleaned = Math.abs(parsed);
      input.value = String(cleaned);
      updateAll();
    };

    ['tlx-entry', 'tlx-sl', 'tlx-tp', 'tlx-exit', 'tlx-lots', 'tlx-balance', 'tlx-risk-pct', 'tlx-point-value'].forEach(id => {
      const input = field(id);
      input.addEventListener('paste', () => setTimeout(() => cleanField(input), 0));
      input.addEventListener('change', () => cleanField(input));
      input.addEventListener('blur', () => cleanField(input));
    });

    element.querySelectorAll('.tlx-paste').forEach(button => {
      button.addEventListener('click', async () => {
        const target = field(button.dataset.target);
        if (!target) return;
        const text = await readClipboard();
        if (text === null) {
          target.focus();
          target.select();
          hint.textContent = 'Clipboard is blocked on this site — press Ctrl+V (⌘V on Mac) in the focused field.';
          return;
        }
        target.value = text;
        cleanField(target);
        target.focus();
        hint.textContent = '';
      });
    });

    /* -------------------------------------------------------- calculator */

    let pointAssumed = false;

    const recalculate = () => {
      const entry = Number(field('tlx-entry').value);
      const sl = Number(field('tlx-sl').value);
      const balance = Number(field('tlx-balance').value);
      const riskPercent = Number(field('tlx-risk-pct').value);

      // Contract value: whatever is typed, else the instrument's model.
      let pv = Number(field('tlx-point-value').value);
      if (!(pv > 0) && M) {
        const model = M.pointValueFor(field('tlx-symbol').value, entry);
        if (model.value) {
          pv = model.value;
          field('tlx-point-value').value = Number(model.value.toFixed(6));
          pointAssumed = !!model.assumed;
          field('tlx-risk-note').textContent = model.note || '';
        }
      }
      field('tlx-pv-badge').innerHTML = pointAssumed ? '<span class="tlx-badge">assumed</span>' : '';

      if (!M) return { ok: false, reason: '', riskAmount: 0, stopDistance: 0, raw: 0, suggested: 0 };

      const result = M.recommendLots({
        balance, riskPercent, pointValue: pv, entry, sl,
        step: 0.01
      });

      field('tlx-risk-budget').textContent = result.riskAmount > 0 ? result.riskAmount.toFixed(2) : '—';
      field('tlx-recommended-lot').textContent = result.suggested > 0 ? String(Number(result.suggested.toFixed(4))) : '—';
      field('tlx-apply-lot').disabled = !result.suggested;
      const calcHint = field('sec-calc-hint');
      if (calcHint) calcHint.textContent = result.suggested > 0 ? `${result.suggested} lots` : 'balance · risk';

      if (!pointAssumed && field('tlx-risk-note').textContent === '' && result.reason) {
        field('tlx-risk-note').textContent = result.reason;
      }

      return result;
    };

    ['tlx-entry', 'tlx-sl', 'tlx-tp', 'tlx-exit', 'tlx-lots', 'tlx-balance', 'tlx-risk-pct', 'tlx-point-value'].forEach(id => {
      field(id).addEventListener('input', updateAll);
    });

    field('tlx-symbol').addEventListener('change', () => {
      // Re-derive the contract value for the new instrument.
      field('tlx-point-value').value = '';
      field('tlx-risk-note').textContent = '';
      updateAll();
    });

    field('tlx-apply-lot').addEventListener('click', () => {
      const result = recalculate();
      if (!result.suggested) {
        fail(result.reason || 'Fill the balance, risk % and stop distance first.', 'tlx-balance');
        return;
      }
      errorBox.textContent = '';
      field('tlx-lots').value = String(result.suggested);
    });

    recalculate();

    /* ------------------------------------------------------------- result */

    /**
     * The journal paints a trade as open (exit "—", P&L $0.00, 0R, "Open")
     * unless it is told where the position was closed. Everything here is
     * derived from what is typed, and shown live so a typo is visible before
     * the trade is sent.
     */
    const resultOf = () => {
      const num = id => {
        const raw = field(id).value;
        if (!raw) return null;
        const parsed = M ? M.parseNumber(raw) : Number(raw);
        return parsed === null || Number.isNaN(parsed) ? null : Math.abs(parsed);
      };

      const dir = field('tlx-dir').value;
      const outcome = field('tlx-outcome').value;
      const entry = num('tlx-entry');
      const sl = num('tlx-sl');
      const tp = num('tlx-tp');
      const exit = num('tlx-exit');
      const lots = num('tlx-lots');
      const pv = num('tlx-point-value');
      const opened = field('tlx-date').value ? new Date(field('tlx-date').value) : now;
      const closed = field('tlx-closed').value ? new Date(field('tlx-closed').value) : null;

      // An exit only counts once it is not an open trade; the preview shows the
      // arithmetic as soon as a price is typed, whatever the outcome says.
      const usableExit = outcome === 'pending' ? null : exit;

      const sign = dir === 'sell' ? -1 : 1;
      const riskAmount = entry !== null && sl !== null && lots !== null && pv !== null
        ? Math.abs(entry - sl) * pv * lots
        : null;

      let pnl = null;
      let r = null;
      if (usableExit !== null && entry !== null && lots !== null && pv !== null) {
        pnl = (usableExit - entry) * sign * lots * pv;
        if (riskAmount) r = pnl / riskAmount;
      }

      let durationMinutes = null;
      if (closed && opened && !Number.isNaN(opened.getTime()) && !Number.isNaN(closed.getTime())) {
        durationMinutes = Math.max(0, Math.round((closed - opened) / 60000));
      }

      // Close reason, derived the way the journal labels broker-imported rows.
      let status = 'Open';
      if (usableExit !== null && entry !== null && sl !== null) {
        const stopDistance = Math.abs(entry - sl);
        const tolerance = stopDistance > 0 ? stopDistance * 0.15 : 0;
        const near = (a, b) => tolerance > 0 && Math.abs(a - b) <= tolerance;
        if (near(usableExit, entry)) status = 'Break Even';
        else if (near(usableExit, sl)) status = 'Stop Loss';
        else if (tp !== null && near(usableExit, tp)) status = 'Full TP';
        else status = 'Manual Close';
      }

      const managementFor = {
        'Break Even': 'Moved to BE',
        'Stop Loss': 'Stop Loss Hit',
        'Full TP': 'Full TP',
        'Manual Close': 'Manual Close'
      };

      return { dir, outcome, entry, sl, tp, exit: usableExit, lots, pv, opened, closed,
        riskAmount, pnl, r, durationMinutes, status, management: managementFor[status] || '' };
    };

    const money = value => (value < 0 ? '-' : '+') + '$' + Math.abs(value).toFixed(2);

    const formatDuration = minutes => {
      if (minutes === null) return '—';
      if (minutes < 60) return `${minutes}m`;
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return rest ? `${hours}h ${rest}m` : `${hours}h`;
    };

    const renderResult = () => {
      const result = resultOf();

      field('tlx-result-pnl').textContent = result.pnl === null ? '—' : money(result.pnl);
      field('tlx-result-r').textContent = result.r === null ? '—' : `${result.r.toFixed(2)}R`;
      field('tlx-result-duration').textContent = formatDuration(result.durationMinutes);

      // Auto-fill the management tag when it was left empty, so the journal's
      // management column is populated instead of showing "—".
      const blankMgmt = !field('tlx-mgmt').value;
      field('tlx-result-note').textContent = blankMgmt && result.management
        ? `Trade management will be recorded as "${result.management}".`
        : '';

      return result;
    };

    // The lot calculator and the result preview share inputs, so refresh both.
    function updateAll() {
      recalculate();
      renderResult();
    }

    ['tlx-dir', 'tlx-outcome', 'tlx-date', 'tlx-closed'].forEach(id => {
      field(id).addEventListener('input', renderResult);
      field(id).addEventListener('change', renderResult);
    });

    /* ------------------------------------------------------- tags counter */

    const TAG_FIELDS = ['tlx-exec', 'tlx-bias', 'tlx-mgmt', 'tlx-session', 'tlx-emotion', 'tlx-type'];
    const updateTagCount = () => {
      const set = TAG_FIELDS.filter(id => field(id).value).length;
      field('tlx-tag-count').textContent = `${set}/${TAG_FIELDS.length} set`;
    };
    TAG_FIELDS.forEach(id => {
      field(id).addEventListener('change', updateTagCount);
      field(id).addEventListener('input', updateTagCount);
    });
    updateTagCount();

    renderResult();

    /* ---------------------------------------------------------------- send */

    field('tlx-cancel').addEventListener('click', close);
    element.querySelector('.tlx-close').addEventListener('click', close);

    // The terminal binds global hotkeys; keep typing inside the panel. Escape
    // is handled in the same capture listener so nothing can swallow it first.
    ['keydown', 'keyup', 'keypress'].forEach(type => {
      element.addEventListener(type, event => {
        if (type === 'keydown' && event.key === 'Escape') {
          close();
          return;
        }
        event.stopPropagation();
      }, true);
    });

    field('tlx-send').addEventListener('click', async () => {
      errorBox.textContent = '';
      hint.textContent = '';

      const number = id => {
        const parsed = M ? M.parseNumber(field(id).value) : Number(field(id).value);
        return parsed === null || Number.isNaN(parsed) ? 0 : Math.abs(parsed);
      };

      const directionValue = field('tlx-dir').value;
      const trade = {
        externalId: newId(),
        symbol: (M ? M.normaliseSymbol(field('tlx-symbol').value) : field('tlx-symbol').value.trim()),
        dir: directionValue,
        entry: number('tlx-entry'),
        sl: number('tlx-sl'),
        tp: number('tlx-tp'),
        lots: number('tlx-lots'),
        date: field('tlx-date').value ? new Date(field('tlx-date').value).toISOString() : now.toISOString(),
        exec: field('tlx-exec').value,
        bias: field('tlx-bias').value,
        mgmt: field('tlx-mgmt').value,
        sess: field('tlx-session').value,
        emotion: field('tlx-emotion').value,
        outcome: field('tlx-outcome').value,
        entryType: field('tlx-type').value,
        screenshot,
        screenshotUrl
      };

      if (!trade.symbol) {
        fail('Enter the instrument.', 'tlx-symbol');
        return;
      }
      if (!trade.entry || !trade.sl || !trade.tp) {
        fail('Entry, stop loss and take profit are required.', 'tlx-entry');
        return;
      }
      if (!trade.lots) {
        fail('Enter the lot size (or use the calculator above).', 'tlx-lots', 'sec-calc');
        return;
      }

      const wrongSide = directionValue === 'buy'
        ? !(trade.sl < trade.entry && trade.tp > trade.entry)
        : !(trade.sl > trade.entry && trade.tp < trade.entry);
      if (wrongSide) {
        fail(`For a ${directionValue === 'buy' ? 'long' : 'short'}, the stop must be `
          + `${directionValue === 'buy' ? 'below' : 'above'} entry and the target `
          + `${directionValue === 'buy' ? 'above' : 'below'} it. Check the direction.`,
        'tlx-entry');
        return;
      }

      if (!trade.screenshot && !trade.screenshotUrl) {
        fail('Add a screenshot: press Retake, or paste an image URL.');
        openSection($('#sec-shot', element));
        return;
      }
      if (!trade.outcome) {
        fail('Choose the trade outcome.', 'tlx-outcome');
        return;
      }

      // Calculator numbers travel with the trade when they exist, but never block it.
      const pv = Number(field('tlx-point-value').value) || 0;
      const rr = M ? M.rewardRisk(trade) : null;
      trade.rewardRisk = rr === null ? null : Number(rr.toFixed(3));
      trade.pointValue = pv;
      trade.riskAmount = M ? (M.riskFor({ lots: trade.lots, entry: trade.entry, sl: trade.sl, pointValue: pv }) || 0) : 0;
      const balance = Number(field('tlx-balance').value) || 0;
      trade.riskPercent = balance > 0 ? trade.riskAmount / balance * 100 : 0;
      trade.riskTargetPercent = Number(field('tlx-risk-pct').value) || 0;
      trade.riskBudget = balance > 0 ? balance * trade.riskTargetPercent / 100 : 0;

      /* ------------------------------------------------------- the result */

      // The journal has no way to know a trade finished unless it is told where
      // it closed: without an exit it draws the row as an open position — exit
      // "—", P&L $0.00, R 0R, duration 0m and status "Open". Old broker-imported
      // rows carry that exit, which is why they show a real P&L and R.
      const typedExit = number('tlx-exit');
      const closedAt = field('tlx-closed').value ? new Date(field('tlx-closed').value) : null;
      const openedAt = field('tlx-date').value ? new Date(field('tlx-date').value) : now;

      const openTrade = trade.outcome === 'pending';
      if (!openTrade) {
        if (!typedExit) {
          fail('Enter the exit price — or choose "Open / pending" if the trade is still running.', 'tlx-exit');
          return;
        }
        if (closedAt && !Number.isNaN(closedAt.getTime()) && closedAt < openedAt) {
          fail('The close time is before the trade date. Check both times.', 'tlx-closed');
          return;
        }

        // A result has to agree with where price actually left the trade.
        const beyondEntry = (typedExit - trade.entry) * (directionValue === 'buy' ? 1 : -1);
        const stopDistance = Math.abs(trade.entry - trade.sl);
        if (trade.outcome === 'win' && !(beyondEntry > 0)) {
          fail('Marked a win, but the exit price is not beyond entry in the trade\'s direction. Check the exit.', 'tlx-exit');
          return;
        }
        if (trade.outcome === 'loss' && !(beyondEntry < 0)) {
          fail('Marked a loss, but the exit price is on the winning side of entry. Check the exit.', 'tlx-exit');
          return;
        }
        if (trade.outcome === 'be' && stopDistance > 0 && Math.abs(beyondEntry) > stopDistance * 0.25) {
          fail('Marked break even, but the exit is more than a quarter of the stop distance away from entry.', 'tlx-exit');
          return;
        }
      }

      const measured = resultOf();
      Object.assign(trade, {
        exit: openTrade ? 0 : typedExit,
        closedAt: openTrade || !closedAt || Number.isNaN(closedAt.getTime()) ? '' : closedAt.toISOString(),
        status: openTrade ? 'Open' : measured.status,
        pnl: openTrade || measured.pnl === null ? 0 : Number(measured.pnl.toFixed(2)),
        r: openTrade || measured.r === null ? 0 : Number(measured.r.toFixed(3)),
        durationMinutes: openTrade || measured.durationMinutes === null ? 0 : measured.durationMinutes,
        management: openTrade ? '' : measured.management
      });

      // Where the trade actually ended up also fills the management tag, so the
      // journal's management column is not left blank.
      if (!trade.mgmt && trade.management) trade.mgmt = trade.management;

      const result = await send({ type: 'save-trade-to-journal', trade });
      if (result?.stale) {
        errorBox.textContent = result.error;
        return;
      }
      if (result?.error) {
        errorBox.textContent = `Could not send trade: ${result.error}`;
        return;
      }

      element.remove();
      panel = null;
      if (result?.opened) showToast('Trade sent. TradeLog Pro opened in a new tab.');
      else if (result?.delivered === false) showToast(result.reason || 'Trade saved; the journal tab will pick it up on reload.');
      else showToast('Trade sent to TradeLog Pro.');
    });
  }

  /* ----------------------------------------------------------------- boot */

  if (isTopFrame) renderLauncher();

  // Double-click on a Long/Short Position label still opens the panel — now as a
  // shortcut only, with the direction preselected. Nothing is read from the page.
  const directionFromTarget = target => {
    let node = target;
    for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
      const ownText = node.innerText !== undefined ? node.innerText : node.textContent;
      const label = [ownText, node.getAttribute?.('aria-label'), node.getAttribute?.('title'), node.getAttribute?.('data-tooltip')]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .replace(/\s+/g, ' ');
      if (/\b(long|short)\s+position\b/.test(label)) {
        return /\blong\s+position\b/.test(label) ? 'buy' : 'sell';
      }
    }
    return '';
  };

  document.addEventListener('dblclick', event => {
    const direction = directionFromTarget(event.target);
    if (direction) openPanel(direction);
  }, true);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== 'open-trade-panel' || !isTopFrame) return false;
    openPanel(message.direction || '');
    sendResponse?.({ ok: true });
    return false;
  });
})();
