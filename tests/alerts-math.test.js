/* Trade Alerts — pure logic: alert types, level maths, crossing, price picking. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const A = require(path.join(__dirname, '..', 'trade-alerts', 'alerts-math.js'));

/* ---------------------------------------------------------- the menu */

test('all eleven requested alert types exist, in the asked-for order', () => {
  assert.deepEqual(A.ALERT_TYPES.map(type => type.label), [
    '+2R Target Hit',
    'Fib -0.6 Level BE',
    '+5R Target Hit',
    '+7R Target Hit',
    'SL hit',
    'BE Level Hit',
    'm5 Swing High',
    'm5 Swing Low',
    '0.382 Fib Level',
    '45min Time Window',
    '1 Hour Time Window'
  ]);
});

/* ------------------------------------------------------- level maths */

test('R-based levels compute from the position tool and side with direction', () => {
  const long = A.levelFor('r2', { entry: 1.085, sl: 1.083, direction: 'buy' });
  assert.equal(long.level, 1.089, 'entry + 2R');
  assert.equal(long.side, 'above');
  assert.equal(long.basis, 'tool');

  const short = A.levelFor('r7', { entry: 1.1000, sl: 1.1020, direction: 'sell' });
  assert.equal(short.level, 1.086, 'entry − 7R on a short (0.002 stop × 7)');
  assert.equal(short.side, 'below');

  const inferred = A.levelFor('r5', { entry: 1.085, sl: 1.083 });
  assert.equal(inferred.level, 1.095, 'direction inferred: stop below entry = long');
});

test('SL and BE resolve from the tool', () => {
  const sl = A.levelFor('sl', { entry: 1.085, sl: 1.083, direction: 'buy' });
  assert.equal(sl.level, 1.083);
  assert.equal(sl.side, 'below', 'a long stop sits under entry');

  const be = A.levelFor('be', { entry: 1.085, sl: 1.083 });
  assert.equal(be.level, 1.085, 'break even = the entry');
  assert.equal(be.side, 'any');
});

test('swing and fib levels come from the line you drew', () => {
  const high = A.levelFor('swing-high', { linePrice: 1.0925 });
  assert.equal(high.level, 1.0925);
  assert.equal(high.side, 'above');

  const low = A.levelFor('swing-low', { linePrice: 1.0812 });
  assert.equal(low.level, 1.0812);
  assert.equal(low.side, 'below');

  const fib = A.levelFor('fib382', { linePrice: 1.0877 });
  assert.equal(fib.level, 1.0877);
  assert.equal(fib.side, 'any');

  const fibBe = A.levelFor('fib-be', { linePrice: 1.0865 });
  assert.equal(fibBe.level, 1.0865);
});

test('without a line or a tool, a level is requested instead of guessed', () => {
  const resolved = A.levelFor('swing-high', {});
  assert.equal(resolved.level, null);
  assert.equal(resolved.needsLevel, true);
  assert.equal(A.levelFor('r2', {}).level, null, 'R alerts cannot compute without the tool');
});

test('R alerts fall back to the drawn line when the tool is missing', () => {
  const resolved = A.levelFor('r2', { linePrice: 1.09 });
  assert.equal(resolved.level, 1.09, 'still alertable');
  assert.equal(resolved.basis, 'line');
});

test('time windows need no price', () => {
  const w45 = A.levelFor('win45', {});
  assert.equal(w45.kind, 'timer');
  assert.equal(w45.minutes, 45);
  const w60 = A.levelFor('win60', {});
  assert.equal(w60.kind, 'timer');
  assert.equal(w60.minutes, 60);
});

test('describeLevel reads the way the dialog shows it', () => {
  assert.match(A.describeLevel(A.levelFor('r2', { entry: 1.085, sl: 1.083 })), /1\.089.*above.*tool/);
  assert.match(A.describeLevel(A.levelFor('win45', {})), /45 min/);
  assert.match(A.describeLevel(A.levelFor('swing-high', {})), /level needed/);
});

/* ---------------------------------------------------------- crossing */

test('crossing fires only on a real touch of the level', () => {
  assert.equal(A.crossed(1.084, 1.086, 1.085, 'above'), true, 'up through the level');
  assert.equal(A.crossed(1.086, 1.084, 1.085, 'above'), false, 'down is the wrong way');
  assert.equal(A.crossed(1.086, 1.084, 1.085, 'below'), true, 'down through the level');
  assert.equal(A.crossed(1.084, 1.086, 1.085, 'any'), true, 'either direction');
  assert.equal(A.crossed(1.086, 1.084, 1.085, 'any'), true);
  assert.equal(A.crossed(1.084, 1.084, 1.085, 'any'), false, 'no movement, no fire');
  assert.equal(A.crossed(1.086, 1.088, 1.085, 'above'), false, 'already beyond — waits for a fresh cross');
  assert.equal(A.crossed(1.084, 1.086, null, 'any'), false, 'no level, no fire');
});

/* ------------------------------------------------------- price parsing */

test('parsePrice separates real prices from change values and lot sizes', () => {
  assert.equal(A.parsePrice('1.08421'), 1.08421);
  assert.equal(A.parsePrice('Bid 1.08421'), 1.08421);
  assert.equal(A.parsePrice('1.08421 +0.12%'), 1.08421, 'the price before the change');
  assert.equal(A.parsePrice('Stop 1.08300 (-0.11%)'), 1.083);
  assert.equal(A.parsePrice('EUR/USD 1.08421'), 1.08421);
  assert.equal(A.parsePrice('XAUUSD 2650.30'), 2650.3);
  assert.equal(A.parsePrice('+0.12%'), null, 'a change is not a price');
  assert.equal(A.parsePrice('Volume 0.10'), null, 'a lot size is not a price');
  assert.equal(A.parsePrice('Risk/Reward Ratio 2.00'), null, 'a ratio is not a price');
  assert.equal(A.parsePrice('68.0 pips'), null);
  assert.equal(A.parsePrice('abc'), null);
});

/* ------------------------------------------------------- live price */

test('the live price is the candidate that moves, not the drawing tag', () => {
  const winner = A.pickLivePrice([
    { key: 'drawing-tag', value: 1.09, changes: 0 },
    { key: 'price-last-value', value: 1.0842, changes: 7 }
  ]);
  assert.equal(winner, 1.0842);

  const tie = A.pickLivePrice([
    { key: 'some-class', value: 1.09, changes: 0 },
    { key: 'legend-last-value', value: 1.0842, changes: 0 }
  ]);
  assert.equal(tie, 1.0842, 'priority breaks a tie before anything moves');

  assert.equal(A.pickLivePrice([]), null);
});

test('pricePriority favours last-value style selectors', () => {
  assert.ok(A.pricePriority('legend-last-value') > A.pricePriority('drawing-label'));
  assert.ok(A.pricePriority('price-wrapper') > A.pricePriority('random-div'));
});

/* ------------------------------------- tool reader parity with the PSC */

test('the tool reader matches the PSC extension exactly', () => {
  const PSC = require(path.join(__dirname, '..', 'position-size-calculator', 'psc-math.js'));
  const sample = [
    'Long Position', 'Open 1.08421', 'Stop 1.08300', 'Target 1.09100', 'Risk/Reward Ratio 2.00',
    { text: 'Open', x: 10, y: 10 }, { text: '1.08421', x: 90, y: 10 }
  ];
  const fromAlerts = A.extractToolPrices(sample);
  const fromPsc = PSC.extractToolPrices(sample);
  assert.deepEqual(fromAlerts, fromPsc, 'the two copies have drifted apart');
});

test('extractToolPrices feeds the R levels end to end', () => {
  const tool = A.extractToolPrices(['Open 1.08500', 'Stop 1.08300', 'Target 1.09100']);
  const resolved = A.levelFor('r2', { entry: tool.entry, sl: tool.sl, direction: tool.direction });
  assert.equal(resolved.level, 1.089);
  assert.equal(resolved.side, 'above');
});
