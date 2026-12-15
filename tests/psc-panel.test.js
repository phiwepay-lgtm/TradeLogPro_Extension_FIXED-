/* Loads the real PSC content scripts into a DOM with a mocked chrome API and
 * exercises the floating calculator panel. Skipped when jsdom is missing.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let JSDOM = null;
try { ({ JSDOM } = require('jsdom')); } catch { /* optional */ }
const domTest = JSDOM ? test : test.skip;

const root = path.join(__dirname, '..');
const pscDir = path.join(root, 'position-size-calculator');
const read = name => fs.readFileSync(path.join(pscDir, name), 'utf8');

function fakeChrome() {
  const store = {};
  return {
    __store: store,
    runtime: {
      id: 'psc-test',
      lastError: undefined,
      onMessage: { addListener(fn) { store.__listener = fn; } },
      sendMessage: async message => {
        if (message.type === 'psc:request-scan') {
          store.__scans = (store.__scans || 0) + 1;
          return { ok: true };
        }
        if (message.type === 'psc:tool-prices') {
          store.__relayed = message;
          return { ok: true };
        }
        return { ok: true };
      }
    },
    storage: {
      local: {
        get: async key => {
          const keys = Array.isArray(key) ? key : [key];
          const out = {};
          for (const k of keys) if (k in store) out[k] = store[k];
          return out;
        },
        set: async patch => Object.assign(store, patch),
        remove: async () => {}
      }
    }
  };
}

async function mount(html = '<body><div id="chart"></div></body>') {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://my.exness.com/pa/trading/accounts' });
  const { window } = dom;
  // jsdom has no layout: every rect is 0×0, which the content script reads as
  // "hidden". Give elements a plausible box so visibility checks behave like
  // they do in a real browser.
  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 60, height: 20, top: 10, left: 10, right: 70, bottom: 30, x: 10, y: 10, toJSON() {} };
  };
  window.chrome = fakeChrome();
  window.eval(read('psc-math.js'));
  window.eval(read('psc.js'));

  const host = window.document.getElementById('psc-shadow-host');
  assert.ok(host, 'shadow host mounted in the top frame');
  return { window, shadow: host.shadowRoot };
}

async function openPanel(options = {}) {
  const mounted = await mount(options.html);
  mounted.shadow.querySelector('.psc-launch').click();
  const deadline = Date.now() + 3000;
  while (!mounted.shadow.querySelector('.psc-panel') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const panel = mounted.shadow.querySelector('.psc-panel');
  assert.ok(panel, 'panel opened');
  return { ...mounted, panel };
}

const field = (panel, id) => panel.querySelector('#' + id);

function setValue(window, input, value) {
  input.value = value;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/* ---------------------------------------------------------------- the UI */

domTest('the PSC launcher opens the calculator in a shadow root', async () => {
  const { window, shadow, panel } = await openPanel();

  assert.equal(window.document.querySelector('.psc-panel'), null, 'not in the page DOM');
  assert.equal(panel.getRootNode().host.id, 'psc-shadow-host');
  assert.equal(shadow.querySelector('.psc-launch').textContent, 'PSC');
  assert.ok(panel.style.left && panel.style.top, 'positioned so it floats');
  assert.ok(window.chrome.__store.__scans >= 1, 'opening scans the chart for the tool');
});

domTest('balance and risk size the position automatically', async () => {
  const { window, panel } = await openPanel();

  setValue(window, field(panel, 'psc-symbol'), 'EUR/USD');
  setValue(window, field(panel, 'psc-entry'), '1.0850');
  setValue(window, field(panel, 'psc-sl'), '1.0830');
  setValue(window, field(panel, 'psc-balance'), '10000');
  setValue(window, field(panel, 'psc-risk'), '1');

  assert.equal(field(panel, 'psc-lots').textContent, '0.5', '0.5 lots for a 20-pip stop at 1%');
  assert.equal(field(panel, 'psc-risk-amt').textContent, '100.00');
  assert.equal(field(panel, 'psc-apply').disabled, false, 'Apply size becomes available');
  assert.equal(Number(field(panel, 'psc-pv').value), 100000, 'contract value derived for EUR/USD');
});

domTest('tool prices arriving from any frame fill the panel', async () => {
  const { window, panel } = await openPanel();

  const listener = window.chrome.__store.__listener;
  assert.ok(typeof listener === 'function', 'message listener registered');

  listener(
    { type: 'psc:tool-prices', prices: { entry: 1.08421, sl: 1.083, tp: 1.091, direction: 'buy' }, candidates: [] },
    {},
    () => {}
  );
  await wait(30);

  assert.equal(field(panel, 'psc-entry').value, '1.08421');
  assert.equal(field(panel, 'psc-sl').value, '1.083');
  assert.equal(field(panel, 'psc-tp').value, '1.091');
  assert.equal(field(panel, 'psc-direction').value, 'buy');
  assert.match(field(panel, 'psc-tool-hint').textContent, /3\/3/);

  setValue(window, field(panel, 'psc-symbol'), 'EUR/USD');
  setValue(window, field(panel, 'psc-balance'), '10000');
  setValue(window, field(panel, 'psc-risk'), '1');
  assert.equal(field(panel, 'psc-lots').textContent, '0.82', 'sized from the tool stop');
});

domTest('findings that arrive before the panel opens are not lost', async () => {
  const mounted = await mount();
  const listener = mounted.window.chrome.__store.__listener;

  listener(
    { type: 'psc:tool-prices', prices: { entry: 1.08421, sl: 1.083, tp: null, direction: 'buy' }, candidates: [] },
    {},
    () => {}
  );
  await wait(20);

  mounted.shadow.querySelector('.psc-launch').click();
  const deadline = Date.now() + 2000;
  while (!mounted.shadow.querySelector('.psc-panel') && Date.now() < deadline) await wait(20);
  const panel = mounted.shadow.querySelector('.psc-panel');

  assert.equal(field(panel, 'psc-entry').value, '1.08421', 'applied on open');
  assert.equal(field(panel, 'psc-sl').value, '1.083');
});

domTest('a missing TP is derived from the Target R', async () => {
  const { window, panel } = await openPanel();

  setValue(window, field(panel, 'psc-symbol'), 'EUR/USD');
  setValue(window, field(panel, 'psc-entry'), '1.0850');
  setValue(window, field(panel, 'psc-sl'), '1.0830');
  setValue(window, field(panel, 'psc-target-r'), '2');
  setValue(window, field(panel, 'psc-balance'), '10000');
  setValue(window, field(panel, 'psc-risk'), '1');

  assert.equal(field(panel, 'psc-tp').value, '1.089', 'TP = entry + 2R');
  assert.equal(field(panel, 'psc-rr').textContent, '2:1');
});

domTest('detected bare prices show as chips that fill the first empty field', async () => {
  const { window, panel } = await openPanel();
  const listener = window.chrome.__store.__listener;

  listener(
    { type: 'psc:tool-prices', prices: null, candidates: [{ price: 1.08421, text: '1.08421', x: 900, y: 100 }] },
    {},
    () => {}
  );
  await wait(30);

  const chips = panel.querySelectorAll('.psc-chip');
  assert.equal(chips.length, 1, 'one candidate rendered');
  chips[0].click();
  assert.equal(field(panel, 'psc-entry').value, '1.08421', 'fills entry first');
});

domTest('Apply size fills a visible broker lot field, or says it could not', async () => {
  const { window, panel, shadow } = await openPanel();

  setValue(window, field(panel, 'psc-entry'), '1.0850');
  setValue(window, field(panel, 'psc-sl'), '1.0830');
  setValue(window, field(panel, 'psc-balance'), '10000');
  setValue(window, field(panel, 'psc-risk'), '1');

  // A mock broker ticket on the page.
  setValue(window, field(panel, 'psc-symbol'), 'EUR/USD');
  const ticket = window.document.createElement('div');
  ticket.innerHTML = '<label>Volume</label><input id="ticket-volume" aria-label="Volume">';
  window.document.body.append(ticket);
  const volume = window.document.getElementById('ticket-volume');

  field(panel, 'psc-apply').click();
  await wait(30);

  assert.equal(volume.value, '0.5', 'the broker field received the size');
  assert.match(shadow.querySelector('.psc-toast').textContent, /0\.5 lots entered/i);
});

domTest('Apply size with no ticket on screen reports it instead of failing silently', async () => {
  const { window, panel, shadow } = await openPanel();

  setValue(window, field(panel, 'psc-symbol'), 'EUR/USD');
  setValue(window, field(panel, 'psc-entry'), '1.0850');
  setValue(window, field(panel, 'psc-sl'), '1.0830');
  setValue(window, field(panel, 'psc-balance'), '10000');
  setValue(window, field(panel, 'psc-risk'), '1');

  field(panel, 'psc-apply').click();
  await wait(30);

  assert.match(shadow.querySelector('.psc-toast').textContent, /No lot field found/i);
});

domTest('sections toggle and the header collapses the card', async () => {
  const { panel } = await openPanel();

  const accountBody = panel.querySelector('#pscsec-account .psc-sec-body');
  panel.querySelector('#pscsec-account .psc-sec-toggle').click();
  assert.equal(accountBody.hidden, true, 'collapsed');
  panel.querySelector('#pscsec-account .psc-sec-toggle').click();
  assert.equal(accountBody.hidden, false, 'expanded');

  panel.querySelector('#psc-collapse').click();
  assert.equal(panel.classList.contains('psc-collapsed'), true);
  panel.querySelector('#psc-collapse').click();
  assert.equal(panel.classList.contains('psc-collapsed'), false);
});

domTest('settings typed into the panel are remembered', async () => {
  const { window, panel } = await openPanel();
  setValue(window, field(panel, 'psc-balance'), '2500');
  setValue(window, field(panel, 'psc-risk'), '1.5');
  await wait(30);

  const settings = window.chrome.__store.pscSettings;
  assert.ok(settings, 'written to storage');
  assert.equal(settings.balance, '2500');
  assert.equal(settings.riskPercent, '1.5');
});

domTest('Escape closes the panel', async () => {
  const { window, panel } = await openPanel();
  panel.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(20);
  assert.equal(panel.isConnected, false);
});

domTest('the instrument is read from the page legend when it is visible', async () => {
  const mounted = await mount('<body><div class="legend">XAU/USD · 2650.30</div></body>');
  mounted.shadow.querySelector('.psc-launch').click();
  const deadline = Date.now() + 2000;
  while (!mounted.shadow.querySelector('.psc-panel') && Date.now() < deadline) await wait(20);
  const panel = mounted.shadow.querySelector('.psc-panel');

  assert.equal(field(panel, 'psc-symbol').value, 'XAU/USD', 'symbol detected from the legend');
  setValue(mounted.window, field(panel, 'psc-entry'), '2650');
  setValue(mounted.window, field(panel, 'psc-sl'), '2645');
  setValue(mounted.window, field(panel, 'psc-balance'), '10000');
  setValue(mounted.window, field(panel, 'psc-risk'), '1');
  assert.equal(Number(field(panel, 'psc-pv').value), 100, 'gold contract value applied');
});
