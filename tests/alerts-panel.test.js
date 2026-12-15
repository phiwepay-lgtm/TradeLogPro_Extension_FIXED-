/* Loads the real Trade Alerts content scripts into a DOM with a mocked chrome
 * API: the menu, level reading, setting an alert, and the crossing poller.
 * Skipped when jsdom is missing.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let JSDOM = null;
try { ({ JSDOM } = require('jsdom')); } catch { /* optional */ }
const domTest = JSDOM ? test : test.skip;

const { after } = require('node:test');
const root = path.join(__dirname, '..');
const alertsDir = path.join(root, 'trade-alerts');
const read = name => fs.readFileSync(path.join(alertsDir, name), 'utf8');

const openWindows = [];
after(() => { for (const window of openWindows) { try { window.close(); } catch { /* already closed */ } } });

function fakeChrome() {
  const store = { tradeAlerts: [], __sent: [], __fired: [] };
  const listeners = [];
  return {
    __store: store,
    __sent: [],
    runtime: {
      id: 'alerts-test',
      onMessage: { addListener() {} },
      sendMessage: async message => {
        store.__lastMessage = message;
        if (message.type === 'alerts:hello') return { tabId: 7, frameId: 0 };
        if (message.type === 'alerts:list') return { alerts: store.tradeAlerts };
        if (message.type === 'alerts:set') {
          store.__sent.push(message);
          const alert = { ...message.alert, id: `a-${store.tradeAlerts.length + 1}`, tabId: 7, status: 'armed', createdAt: Date.now() };
          store.tradeAlerts = [...store.tradeAlerts.filter(a => !(a.tabId === 7 && a.typeId === alert.typeId)), alert];
          return { ok: true, alert, alerts: store.tradeAlerts };
        }
        if (message.type === 'alerts:ack') {
          store.__sent.push(message);
          store.tradeAlerts = message.id
            ? store.tradeAlerts.filter(a => a.id !== message.id)
            : [];
          return { ok: true, alerts: store.tradeAlerts };
        }
        if (message.type === 'alerts:fire') {
          store.__fired = (store.__fired || []).concat([message]);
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
      },
      onChanged: { addListener(fn) { listeners.push(fn); store.__changeListeners = listeners; } }
    }
  };
}

async function mount(html) {
  const dom = new JSDOM(html || '<body><div id="chart"></div></body>', {
    runScripts: 'outside-only',
    url: 'https://my.exness.com/pa/trading/accounts'
  });
  const { window } = dom;
  openWindows.push(window);
  // jsdom has no layout: give elements a box so visibility checks pass.
  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 60, height: 20, top: 10, left: 10, right: 70, bottom: 30, x: 10, y: 10, toJSON() {} };
  };
  window.chrome = fakeChrome();
  window.eval(read('alerts-math.js'));
  window.eval(read('alerts.js'));

  const host = window.document.getElementById('trade-alerts-host');
  assert.ok(host, 'shadow host mounted in the top frame');
  return { window, shadow: host.shadowRoot };
}

async function openPanel(html) {
  const mounted = await mount(html);
  mounted.shadow.querySelector('.ta-launch').click();
  const deadline = Date.now() + 3000;
  while (!mounted.shadow.querySelector('.ta-panel') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const panel = mounted.shadow.querySelector('.ta-panel');
  assert.ok(panel, 'panel opened');
  return { ...mounted, panel };
}

const field = (panel, id) => panel.querySelector('#' + id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function setValue(window, input, value) {
  input.value = value;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}

/* ---------------------------------------------------------------- the menu */

domTest('the launcher opens the alert menu with all eleven types', async () => {
  const { shadow, panel } = await openPanel();
  assert.equal(shadow.querySelector('.ta-launch').textContent.includes('Alerts'), true);

  const options = [...field(panel, 'ta-type').querySelectorAll('option')].map(o => o.textContent);
  assert.equal(options.length, 11);
  assert.equal(options[0], '+2R Target Hit');
  assert.equal(options[options.length - 1], '1 Hour Time Window');
});

domTest('Read pulls the position tool prices and computes the level', async () => {
  const html = `<body>
    <div class="drawing">
      <span>Open 1.08500</span><span>Stop 1.08300</span><span>Target 1.09100</span>
      <span>Risk/Reward Ratio 3.00</span>
    </div>
  </body>`;
  const { panel } = await openPanel(html);

  field(panel, 'ta-read').click();
  await wait(40);

  assert.match(field(panel, 'ta-tool').textContent, /1\.085.*1\.083.*1\.091/, 'tool line shown');
  assert.equal(field(panel, 'ta-direction').value, 'buy', 'direction read from the tool');
  assert.equal(field(panel, 'ta-level').value, '1.089', '+2R computed from entry and stop');
  assert.match(field(panel, 'ta-preview').textContent, /1\.089/);
});

domTest('a level tapped from the chart arms the alert', async () => {
  const html = `<body><div class="price-tag">1.09250</div><div class="price-last">1.08421</div></body>`;
  const { window, panel } = await openPanel(html);

  field(panel, 'ta-read').click();
  await wait(40);

  // The live price must not be offered as a level; the drawing tag must be.
  const chips = [...panel.querySelectorAll('.ta-chip')].map(chip => chip.textContent);
  assert.ok(chips.includes('1.09250'), 'drawing tag offered');
  assert.equal(chips.includes('1.08421'), false, 'live price filtered out');

  panel.querySelector('.ta-chip').click();
  assert.equal(field(panel, 'ta-level').value, '1.0925');

  field(panel, 'ta-set').click();
  await wait(40);

  const saved = window.chrome.__store.tradeAlerts;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].level, 1.0925);
  assert.equal(saved[0].kind, 'price');
  assert.equal(saved[0].status, 'armed');
  assert.match(field(panel, 'ta-items').textContent, /\+2R Target Hit/);
});

domTest('a time-window alert needs no level', async () => {
  const { window, panel } = await openPanel();
  field(panel, 'ta-type').value = 'win45';
  field(panel, 'ta-type').dispatchEvent(new window.Event('change', { bubbles: true }));

  field(panel, 'ta-set').click();
  await wait(40);

  const saved = window.chrome.__store.tradeAlerts;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].kind, 'timer');
  assert.equal(saved[0].minutes, 45);
  assert.equal(saved[0].level, undefined);
});

domTest('setting an R alert without a level or tool is refused with a reason', async () => {
  const { window, panel } = await openPanel();
  field(panel, 'ta-set').click();
  await wait(40);

  assert.match(field(panel, 'ta-error').textContent, /level/i);
  assert.equal(window.chrome.__store.tradeAlerts.length, 0, 'nothing armed');
});

/* ------------------------------------------------------- the crossing poll */

domTest('price crossing an armed level fires the alert', async () => {
  const html = `<body><div class="price-last">1.08400</div></body>`;
  const { window, panel } = await openPanel(html);

  // Arm an alert at 1.0850 via the mocked store (tab 7 = this tab).
  window.chrome.__store.tradeAlerts = [{
    id: 'x1', typeId: 'r2', label: '+2R Target Hit', kind: 'price',
    level: 1.085, side: 'above', tabId: 7, status: 'armed'
  }];
  field(panel, 'ta-set').click(); // no-op for storage, refreshes the list only
  await wait(60);

  const price = window.document.querySelector('.price-last');
  price.textContent = '1.08450'; // baseline tick
  await wait(1150);
  price.textContent = '1.08610'; // crosses 1.0850 upward
  await wait(1400);

  const fired = window.chrome.__store.__fired || [];
  assert.equal(fired.length, 1, 'exactly one fire message');
  assert.equal(fired[0].id, 'x1');
  assert.equal(fired[0].price, 1.0861);
});

/* ------------------------------------------------------------- behaving well */

domTest('removing an alert from the list sends an ack', async () => {
  const { window, panel } = await openPanel();
  field(panel, 'ta-type').value = 'win60';
  field(panel, 'ta-type').dispatchEvent(new window.Event('change', { bubbles: true }));
  field(panel, 'ta-set').click();
  await wait(40);
  assert.equal(window.chrome.__store.tradeAlerts.length, 1);

  panel.querySelector('.ta-clear').click();
  await wait(40);
  assert.equal(window.chrome.__store.tradeAlerts.length, 0, 'removed');
  assert.match(field(panel, 'ta-items').textContent, /None yet/);
});

domTest('Escape closes the menu', async () => {
  const { window, panel } = await openPanel();
  panel.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(20);
  assert.equal(panel.isConnected, false);
});
