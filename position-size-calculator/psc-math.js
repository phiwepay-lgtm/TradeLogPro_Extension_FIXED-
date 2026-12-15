/* Position Size Calculator (PSC) — pure numbers, no chrome, no DOM.
 *
 * Loaded as the first content script; exposes `globalThis.PSCMath` so the
 * panel and the tests share one implementation. Same parsing/sizing rules as
 * TradeLog Pro's lot-math.js, plus the extractor that turns the labels the
 * Long / Short Position tool draws (Open / Stop / Target rows) into prices.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PSCMath = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const NBSP = /[\u00a0\u2007\u2009\u202f]/g;

  /** Parse "1.0842", "$1,084.20", "1,0842", "0.10 lots" → signed number or null. */
  function parseNumber(raw) {
    if (raw === null || raw === undefined) return null;
    const text = String(raw).replace(NBSP, ' ').trim();
    if (!text) return null;

    const negative = /^\s*\(/.test(text) || /[-−–]/.test(text);
    let digits = text.replace(/[^\d.,]/g, '');
    if (!/\d/.test(digits)) return null;

    const dots = (digits.match(/\./g) || []).length;
    const commas = (digits.match(/,/g) || []).length;
    let decimal = '';

    if (dots && commas) {
      decimal = digits.lastIndexOf('.') > digits.lastIndexOf(',') ? '.' : ',';
    } else if (commas) {
      const parts = digits.split(',');
      decimal = parts.length === 2 && parts[1].length !== 3 ? ',' : '';
    } else if (dots > 1) {
      const parts = digits.split('.');
      decimal = parts[parts.length - 1].length === 3 ? '' : '.';
    } else if (dots === 1) {
      decimal = '.';
    }

    if (decimal === '.') digits = digits.replace(/,/g, '');
    else if (decimal === ',') digits = digits.replace(/\./g, '').replace(/,/g, '.');
    else digits = digits.replace(/[.,]/g, '');

    const num = Number(digits);
    if (!Number.isFinite(num)) return null;
    return negative ? -num : num;
  }

  function parsePositive(raw) {
    const num = parseNumber(raw);
    return num !== null && num > 0 ? num : null;
  }

  /* ------------------------------------------------------------- symbols */

  const SYMBOLS = [
    'EUR/USD', 'GBP/USD', 'USD/JPY', 'USD/CHF', 'AUD/USD', 'USD/CAD', 'NZD/USD',
    'EUR/GBP', 'EUR/JPY', 'GBP/JPY', 'AUD/NZD',
    'BTC/USD', 'ETH/USD', 'XRP/USD', 'NAS100', 'SPX', 'US30', 'GER40', 'XAU/USD', 'XAG/USD'
  ];

  const compact = symbol => String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  function normaliseSymbol(symbol) {
    const key = compact(symbol);
    if (!key) return '';
    const hit = SYMBOLS.find(s => compact(s) === key);
    return hit || String(symbol).trim().toUpperCase();
  }

  /** Money per 1.0 price move per standard lot (account currency). */
  function pointValueFor(symbol, price) {
    const key = compact(symbol);
    if (!key) return { value: null, source: 'none', assumed: false, note: '' };

    const usdQuote = ['EURUSD', 'GBPUSD', 'AUDUSD', 'NZDUSD'];
    if (usdQuote.includes(key)) {
      return {
        value: 100000, source: 'standard-lot', assumed: false,
        note: '1 standard lot = 100,000 units quoted in USD, so 1.0 of price = $100,000.'
      };
    }

    const usdBase = ['USDJPY', 'USDCHF', 'USDCAD'];
    if (usdBase.includes(key)) {
      const p = parsePositive(price);
      if (p) {
        return {
          value: 100000 / p, source: 'standard-lot', assumed: false,
          note: `1 standard lot = 100,000 USD, so 1.0 of price = 100,000 / ${p}.`
        };
      }
      return { value: null, source: 'needs-price', assumed: false, note: 'Enter the entry price so the USD value can be derived.' };
    }

    const metals = { XAUUSD: [100, 'oz'], XAGUSD: [5000, 'oz'] };
    if (metals[key]) {
      const [units, unit] = metals[key];
      return {
        value: units, source: 'typical-contract', assumed: true,
        note: `Typical Exness contract is ${units} ${unit} per lot. Confirm against your account's contract specification.`
      };
    }

    return { value: null, source: 'unknown', assumed: false, note: 'No built-in contract size — enter the value per 1.0 move per lot.' };
  }

  /* ------------------------------------------------------------ sizing */

  /**
   * Lot size for a fixed per-trade risk:
   * balance × risk% ÷ (stop distance × value-per-1.0-per-lot), floored to step.
   */
  function recommendLots({ balance, riskPercent, pointValue, entry, sl, step, maxLots }) {
    const fail = reason => ({ ok: false, reason, riskAmount: 0, stopDistance: 0, raw: 0, suggested: 0, riskAtSuggested: 0 });

    const b = Number(balance);
    const rp = Number(riskPercent);
    const pv = Number(pointValue);
    const e = Number(entry);
    const s = Number(sl);
    const inc = Number(step) > 0 ? Number(step) : 0.01;
    const max = Number(maxLots) > 0 ? Number(maxLots) : Infinity;

    if (!(b > 0)) return fail('Enter the account balance.');
    if (!(rp > 0) || rp > 100) return fail('Enter a risk per trade between 0 and 100%.');
    if (!(pv > 0)) return fail('Enter the value per 1.0 price move for one lot.');
    if (!(Number.isFinite(e) && Number.isFinite(s) && e > 0 && s > 0)) return fail('Entry and stop loss are needed to size the trade.');
    if (e === s) return fail('Entry and stop loss are identical, so the stop distance is zero.');

    const stopDistance = Math.abs(e - s);
    const riskAmount = b * rp / 100;
    const raw = riskAmount / (stopDistance * pv);

    if (!Number.isFinite(raw) || raw <= 0) return fail('The stop distance or contract value is too small to size a trade.');

    let suggested = Math.floor(raw / inc + 1e-9) * inc;
    if (suggested > max) suggested = Math.floor(max / inc + 1e-9) * inc;

    return {
      ok: suggested > 0,
      reason: suggested > 0
        ? ''
        : `Risk budget of ${riskAmount.toFixed(2)} only allows ${raw.toFixed(4)} lots, below the ${inc} increment.`,
      riskAmount,
      stopDistance,
      raw,
      suggested: Number(suggested.toFixed(8)),
      riskAtSuggested: suggested * stopDistance * pv
    };
  }

  /** Reward:risk of a setup, or null when incomplete. */
  function rewardRisk({ entry, sl, tp }) {
    const e = Number(entry);
    const s = Number(sl);
    const t = Number(tp);
    if (![e, s, t].every(value => Number.isFinite(value) && value > 0)) return null;
    const risk = Math.abs(e - s);
    if (!(risk > 0)) return null;
    return Math.abs(t - e) / risk;
  }

  /** Take-profit price at `r` multiples of the stop, for the given direction. */
  function targetFromR(entry, sl, r, direction) {
    const e = Number(entry);
    const s = Number(sl);
    const mult = Number(r);
    if (![e, s].every(value => Number.isFinite(value) && value > 0) || !(mult > 0)) return null;
    const stop = Math.abs(e - s);
    if (!(stop > 0)) return null;
    const sign = direction === 'sell' ? -1 : 1;
    return Number((e + sign * stop * mult).toFixed(8));
  }

  /* ------------------------------------- reading the Long/Short Position tool */

  /**
   * Turn the text the position tool draws into entry / stop / target prices.
   *
   * `labels` is an array of strings or { text, x, y } objects scraped from the
   * chart DOM — one entry per short text node ("Open 1.08421", "Stop",
   * "1.08300", "Risk/Reward Ratio 2.00", "Target 1.09100 (+68.0 pips)").
   *
   * Rules:
   *  - a number followed by % / pip / ratio is a change value, never a price;
   *  - a label must carry the role word (Open/Entry, Stop/SL, Target/TP) to
   *    claim a price — bare numbers are left to the line-level reader;
   *  - the most precise, shortest, keyword-first label wins for each role;
   *  - direction comes from an explicit Long/Short label, else from where the
   *    stop sits relative to entry.
   */
  function extractToolPrices(labels) {
    const items = (labels || [])
      .map(label => (typeof label === 'string' ? { text: String(label) } : label))
      .filter(item => item && typeof item.text === 'string' && item.text.trim());

    const out = { entry: null, sl: null, tp: null, direction: '', sawTool: false, labels: [] };

    // Prices inside a label: drop anything carrying a % / pip / ratio unit.
    const priceTokens = text => {
      const found = [];
      const re = /([-+]?\d[\d\u00a0\u2007\u2009\u202f,]*(?:\.\d+)?)(?![\d.])\s*(%|pips?|usd|r\b|rr\b)?/gi;
      let match;
      while ((match = re.exec(text))) {
        const unit = (match[2] || '').toLowerCase();
        if (unit === '%' || unit.startsWith('pip') || unit === 'usd') continue;
        // A bare ratio like "Risk/Reward Ratio 2.00" is caught by the caller.
        const value = parseNumber(match[1]);
        if (value !== null && value > 0) found.push(Math.abs(value));
      }
      return found;
    };

    const decimalsOf = value => {
      const text = String(value);
      const dot = text.indexOf('.');
      return dot === -1 ? 0 : text.length - dot - 1;
    };

    const claim = (role, item, price) => {
      const text = item.text.trim();
      const keywordFirst = new RegExp(`^(?:${role.words.join('|')})\\b`, 'i').test(text);
      const score = (keywordFirst ? 4 : 0) + Math.min(3, decimalsOf(price)) - Math.min(3, text.length / 25);
      if (!out[role.key] || score > out[role.key].score) {
        out[role.key] = { price, score, label: text };
      }
    };

    const ROLES = [
      { key: 'sl', words: ['stop', 'sl'] },
      { key: 'tp', words: ['target', 'tp', 'take\\s*profit'] },
      { key: 'entry', words: ['open', 'entry'] }
    ];

    const isBarePrice = text => /^[-+]?\d[\d\s,'']*(?:\.\d+)?$/.test(text.trim())
      && /\.\d{2,}$/.test(text.trim());

    const orphans = []; // role words whose price sits in a neighbouring label

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const text = item.text.trim();
      if (!text || text.length > 90) continue;

      if (/\brisk\s*\/?\s*reward\b|\bratio\b/i.test(text)) {
        out.sawTool = true; // the tool is on the chart, but 2.00 is not a price
        continue;
      }
      if (/\blong\s+position\b/i.test(text)) { out.direction = 'buy'; out.sawTool = true; continue; }
      if (/\bshort\s+position\b/i.test(text)) { out.direction = 'sell'; out.sawTool = true; continue; }

      for (const role of ROLES) {
        const re = new RegExp(`\\b(?:${role.words.join('|')})\\b`, 'i');
        if (!re.test(text)) continue;
        out.sawTool = true;
        const prices = priceTokens(text);
        if (prices.length) claim(role, item, prices[0]);
        else orphans.push({ role, item, index });
        break; // one role per label — "Stop" never also claims the entry
      }
    }

    // Rows split across spans: pair "Stop" with the bare price beside it.
    const claimedPrices = new Set();
    for (const orphan of orphans) {
      if (out[orphan.role.key]) continue;
      const rowY = Number.isFinite(orphan.item.y) ? orphan.item.y : null;
      const colX = Number.isFinite(orphan.item.x) ? orphan.item.x : null;

      let best = null;
      let bestScore = -Infinity;
      for (let i = 0; i < items.length; i++) {
        if (i === orphan.index) continue;
        const candidate = items[i].text.trim();
        if (!isBarePrice(candidate)) continue;
        if (claimedPrices.has(i)) continue;
        const price = parseNumber(candidate);
        if (!(price > 0)) continue;

        let score;
        if (rowY !== null && Number.isFinite(items[i].y)) {
          // Same row (tiny vertical gap) beats everything; closer is better.
          const dy = Math.abs(items[i].y - rowY);
          const dx = colX !== null && Number.isFinite(items[i].x) ? Math.abs(items[i].x - colX) : 0;
          if (dy > 30) continue;
          score = -dy * 2 - dx / 10;
        } else {
          // No geometry: the price usually follows its label within a few entries.
          const gap = i - orphan.index;
          if (gap < 1 || gap > 4) continue;
          score = -gap;
        }
        if (score > bestScore) { bestScore = score; best = { i, price }; }
      }

      if (best) {
        claimedPrices.add(best.i);
        claim(orphan.role, orphan.item, best.price);
      }
    }

    const entry = out.entry && out.entry.price;
    const sl = out.sl && out.sl.price;
    const tp = out.tp && out.tp.price;

    if (!out.direction && entry && sl) out.direction = sl < entry ? 'buy' : 'sell';

    return {
      entry: entry || null,
      sl: sl || null,
      tp: tp || null,
      direction: out.direction,
      sawTool: out.sawTool || !!(entry && sl),
      labels: items.map(item => item.text.trim())
    };
  }

  return {
    parseNumber,
    parsePositive,
    normaliseSymbol,
    pointValueFor,
    recommendLots,
    rewardRisk,
    targetFromR,
    extractToolPrices,
    SYMBOLS
  };
});
