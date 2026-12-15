/* Position Size Calculator — pure math: parsing, sizing, tool-label reading. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const M = require(path.join(__dirname, '..', 'position-size-calculator', 'psc-math.js'));

/* ------------------------------------------------------------- parsing */

test('pasted broker numbers are cleaned', () => {
  assert.equal(M.parseNumber('1.08421'), 1.08421);
  assert.equal(M.parseNumber('$1,084.20'), 1084.2);
  assert.equal(M.parseNumber('1.084,2'), 1084.2, 'European thousands separator');
  assert.equal(M.parseNumber('1,0842'), 1.0842, 'European decimal separator');
  assert.equal(M.parseNumber('0.10 lots'), 0.1);
  assert.equal(M.parseNumber(''), null);
  assert.equal(M.parseNumber('abc'), null);
});

test('instrument contract values follow the TradeLog rules', () => {
  assert.equal(M.pointValueFor('EUR/USD', 1.08).value, 100000);
  assert.equal(M.pointValueFor('USD/JPY', 150).value, 100000 / 150);
  assert.equal(M.pointValueFor('XAU/USD', 2000).value, 100);
  assert.equal(M.pointValueFor('XAU/USD', 2000).assumed, true);
  assert.equal(M.pointValueFor('SOMETHING', 1).value, null);
});

/* --------------------------------------------------------------- sizing */

test('position size = balance × risk% ÷ (stop × value per 1.0)', () => {
  const result = M.recommendLots({
    balance: 10000, riskPercent: 1, pointValue: 100000, entry: 1.0850, sl: 1.0830, step: 0.01
  });
  assert.equal(result.riskAmount, 100);
  assert.equal(result.suggested, 0.5, '100 risk ÷ (0.002 × 100k) = 0.5 lots');
});

test('sizing refuses incomplete input with a readable reason', () => {
  assert.match(M.recommendLots({ balance: 0, riskPercent: 1, pointValue: 100000, entry: 1, sl: 2 }).reason, /balance/i);
  assert.match(M.recommendLots({ balance: 100, riskPercent: 1, pointValue: 100000, entry: 1, sl: 1 }).reason, /identical/i);
});

test('target from R sits n stops away, on the right side', () => {
  assert.equal(M.targetFromR(1.0850, 1.0830, 2, 'buy'), 1.089);
  assert.equal(M.targetFromR(1.1000, 1.1020, 3, 'sell'), 1.094);
  assert.equal(M.targetFromR(1.0850, 1.0850, 2, 'buy'), null, 'zero stop is not a setup');
});

test('reward:risk of the reviewed setup', () => {
  assert.equal(M.rewardRisk({ entry: 1.085, sl: 1.083, tp: 1.091 }), 3);
  assert.equal(M.rewardRisk({ entry: 1.085, sl: 1.085, tp: 1.091 }), null);
});

/* ------------------------------------------- reading the position tool */

test('combined labels ("Open 1.08421") are read straight off the tool', () => {
  const result = M.extractToolPrices([
    'Long Position', 'Open 1.08421', 'Stop 1.08300', 'Target 1.09100', 'Risk/Reward Ratio 2.00'
  ]);
  assert.equal(result.entry, 1.08421);
  assert.equal(result.sl, 1.083);
  assert.equal(result.tp, 1.091);
  assert.equal(result.direction, 'buy');
  assert.equal(result.sawTool, true);
});

test('rows split across spans are paired by row, then by order', () => {
  const withGeometry = M.extractToolPrices([
    { text: 'Open', x: 100, y: 200 }, { text: '1.08421', x: 260, y: 200 },
    { text: 'Stop', x: 100, y: 230 }, { text: '1.08300', x: 260, y: 230 },
    { text: 'Target', x: 100, y: 260 }, { text: '1.09100', x: 260, y: 260 },
    { text: 'Risk/Reward Ratio', x: 100, y: 290 }, { text: '6.50', x: 260, y: 290 }
  ]);
  assert.equal(withGeometry.entry, 1.08421);
  assert.equal(withGeometry.sl, 1.083);
  assert.equal(withGeometry.tp, 1.091);

  const byOrder = M.extractToolPrices(['Open', '1.08421', 'Stop', '1.08300', 'Target', '1.09100']);
  assert.equal(byOrder.entry, 1.08421);
  assert.equal(byOrder.sl, 1.083);
  assert.equal(byOrder.tp, 1.091);
});

test('a short tool derives a short direction from its stop', () => {
  const result = M.extractToolPrices(['Short Position', 'Open 1.10000', 'Stop 1.10200', 'Target 1.09400']);
  assert.equal(result.direction, 'sell');
  assert.equal(result.entry, 1.1);
  assert.equal(result.sl, 1.102);
  assert.equal(result.tp, 1.094);
});

test('percentages and pips are change values, never prices', () => {
  const result = M.extractToolPrices([
    'Open 1.08421', 'Stop 1.08300 (-0.11%)', 'Target 1.09100 (+68.0 pips)'
  ]);
  assert.equal(result.sl, 1.083, 'the price before the % survives');
  assert.equal(result.tp, 1.091, 'the price before the pips survives');
});

test('a page without the tool reports no prices instead of guessing', () => {
  const result = M.extractToolPrices(['EUR/USD 1.08421', 'Volume 0.10', 'Balance $10,000.00']);
  assert.equal(result.entry, null);
  assert.equal(result.sl, null);
  assert.equal(result.tp, null);
  assert.equal(result.sawTool, false);
});
