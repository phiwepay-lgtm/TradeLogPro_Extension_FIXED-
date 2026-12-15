/* Wiring checks for the three extension folders.
 *
 * Each extension is loaded unpacked from its own folder, so a manifest that
 * points at a missing file, or that lacks the permission its code depends on,
 * fails only when the user hits the button — which is exactly when it matters.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

const loadManifest = folder => JSON.parse(fs.readFileSync(path.join(root, folder, 'manifest.json'), 'utf8'));

const extensionFolders = [
  { folder: '.', name: 'TradeLog Pro' },
  { folder: 'position-size-calculator', name: 'Position Size Calculator' },
  { folder: 'trade-alerts', name: 'Trade Alerts' }
];

for (const { folder, name } of extensionFolders) {
  const dir = path.join(root, folder);

  test(`${name}: the manifest parses and every referenced file exists`, () => {
    const manifest = loadManifest(folder);
    assert.equal(manifest.manifest_version, 3, 'Manifest V3');

    const files = [];
    for (const script of manifest.content_scripts || []) files.push(...script.js);
    if (manifest.background?.service_worker) files.push(manifest.background.service_worker);
    if (manifest.action?.default_popup) files.push(manifest.action.default_popup);

    for (const file of files) {
      assert.ok(fs.existsSync(path.join(dir, file)), `${file} is referenced but missing`);
    }
  });

  test(`${name}: panel scripts load their math module first`, () => {
    const manifest = loadManifest(folder);
    for (const script of manifest.content_scripts || []) {
      const panelScript = script.js.find(file => /^(exness|psc|alerts)\.js$/.test(file));
      if (!panelScript) continue; // standalone bridges need no math
      const first = script.js[0];
      assert.match(first, /-math\.js$|lot-math\.js$/, 'pure logic loads before DOM code');
      assert.ok(fs.existsSync(path.join(dir, first)));
      assert.ok(script.js.indexOf(first) < script.js.indexOf(panelScript), `${panelScript} comes after ${first}`);
    }
  });
}

test('Trade Alerts: notification plumbing is all present', () => {
  const manifest = loadManifest('trade-alerts');
  for (const permission of ['notifications', 'alarms', 'storage', 'scripting']) {
    assert.ok(manifest.permissions.includes(permission), `${permission} permission`);
  }
  // The beep overlay must reach ANY tab, so scripting needs broad host access.
  assert.ok(manifest.host_permissions.includes('<all_urls>'), 'host access for any-tab injection');
  assert.ok(fs.existsSync(path.join(root, 'trade-alerts', 'icon.png')), 'notifications need an icon');
  assert.ok(fs.existsSync(path.join(root, 'trade-alerts', 'beep.js')), 'the injected overlay exists');

  // The worker must reference the overlay file it injects.
  const background = fs.readFileSync(path.join(root, 'trade-alerts', 'background.js'), 'utf8');
  assert.match(background, /files:\s*\['beep\.js'\]/, 'beep.js is what gets injected');
  assert.match(background, /periodInMinutes:\s*3/, 'the 3-minute repeat');
  assert.match(background, /requireInteraction:\s*true/, 'the notification stays until clicked');
});

test('Trade Alerts: the background only fires what content scripts can answer', () => {
  const background = fs.readFileSync(path.join(root, 'trade-alerts', 'background.js'), 'utf8');
  const alertsJs = fs.readFileSync(path.join(root, 'trade-alerts', 'alerts.js'), 'utf8');

  for (const type of ['alerts:hello', 'alerts:list', 'alerts:set', 'alerts:fire', 'alerts:ack']) {
    assert.match(background, new RegExp(type.replace(':', '\\:')), `background handles ${type}`);
    assert.match(alertsJs, new RegExp(type.replace(':', '\\:')), `content sends ${type}`);
  }
});

test('Position Size Calculator: the frame relay is consistent', () => {
  const background = fs.readFileSync(path.join(root, 'position-size-calculator', 'background.js'), 'utf8');
  const psc = fs.readFileSync(path.join(root, 'position-size-calculator', 'psc.js'), 'utf8');

  for (const type of ['psc:request-scan', 'psc:scan', 'psc:tool-prices']) {
    assert.match(background, new RegExp(type.replace(':', '\\:')), `background relays ${type}`);
    assert.match(psc, new RegExp(type.replace(':', '\\:')), `content speaks ${type}`);
  }
});

test('every extension injects only on trading hosts (plus any-tab alert beeps)', () => {
  const allowed = /exness\.com|xm\.com|tradingview\.com|<all_urls>|indexhtml-olive-delta/;
  for (const { folder, name } of extensionFolders) {
    const manifest = loadManifest(folder);
    const patterns = [
      ...(manifest.host_permissions || []),
      ...(manifest.content_scripts || []).flatMap(script => script.matches)
    ];
    assert.ok(patterns.length > 0, `${name} has host patterns`);
    for (const pattern of patterns) {
      assert.match(pattern, allowed, `${name}: unexpected host pattern ${pattern}`);
    }
  }
});
