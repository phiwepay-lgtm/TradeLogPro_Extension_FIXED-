/* Trade Alerts — pure logic: alert types, level maths, crossing detection,
 * live-price picking. No chrome, no DOM — unit tested with `node --test`.
 *
 * Loaded before alerts.js; exposes `globalThis.TLAlertsMath`.
 * The tool-label reader is shared with the PSC extension (copied, because
 * each extension is a separate loadable folder).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TLAlertsMath = api;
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

  /** A price read off the chart: first plausible number in a label. */
  function parsePrice(raw) {
    const text = String(raw || '').trim();
    if (!text || text.length > 40) return null;

    const stripped = text
      .replace(/\b(bid|ask|last|close|price|open|high|low|volume|size|lots?|stop|sl|tp|entry|target|profit)\b/gi, ' ')
      .replace(/\b[A-Z]{3}[\/\s-]?[A-Z]{3}\b/g, ' ') // EUR/USD, XAUUSD
      .replace(/\b[A-Z]{2,5}\d{2,5}\b/g, ' ')         // NAS100, US30
      .trim();
    if (/[a-df-z]/i.test(stripped)) return null; // leftover words → not a price tag

    const match = stripped.match(/([-+]?\d[\d\s,'']*(?:\.\d+)?)\s*(%|pips?|usd)?/i);
    if (!match) return null;
    if (match[2]) return null; // the first number is a change value, not a price

    const value = parseNumber(match[1]);
    if (value === null) return null;
    const magnitude = Math.abs(value);
    if (!(magnitude >= 0.5) || magnitude > 10_000_000) return null;
    if (!/\./.test(match[1]) && magnitude < 100) return null; // bare small integers are lot sizes
    return magnitude;
  }

  /* --------------------------------------------------------- alert types */

  const ALERT_TYPES = [
    { id: 'r2', label: '+2R Target Hit', kind: 'r', r: 2, side: 'directional' },
    { id: 'fib-be', label: 'Fib -0.6 Level BE', kind: 'line', side: 'any', fallbackEntry: true },
    { id: 'r5', label: '+5R Target Hit', kind: 'r', r: 5, side: 'directional' },
    { id: 'r7', label: '+7R Target Hit', kind: 'r', r: 7, side: 'directional' },
    { id: 'sl', label: 'SL hit', kind: 'sl', side: 'directional' },
    { id: 'be', label: 'BE Level Hit', kind: 'be', side: 'any' },
    { id: 'swing-high', label: 'm5 Swing High', kind: 'line', side: 'above' },
    { id: 'swing-low', label: 'm5 Swing Low', kind: 'line', side: 'below' },
    { id: 'fib382', label: '0.382 Fib Level', kind: 'line', side: 'any' },
    { id: 'win45', label: '45min Time Window', kind: 'timer', minutes: 45 },
    { id: 'win60', label: '1 Hour Time Window', kind: 'timer', minutes: 60 }
  ];

  const findType = idOrLabel => ALERT_TYPES.find(type => type.id === idOrLabel || type.label === idOrLabel) || null;

  const directionOf = ctx => {
    if (ctx.direction === 'buy' || ctx.direction === 'sell') return ctx.direction;
    if (Number.isFinite(ctx.entry) && Number.isFinite(ctx.sl) && ctx.entry !== ctx.sl) {
      return ctx.sl < ctx.entry ? 'buy' : 'sell';
    }
    return '';
  };

  /**
   * The level an alert type resolves to, given what is known:
   *   ctx = { linePrice, entry, sl, direction }
   *
   * R-based types compute from the position tool (entry + n×stop, sided by
   * direction); swing/fib types take the line you drew; BE uses entry. When
   * the tool is missing, everything falls back to the drawn line's price —
   * and the result says so, so the dialog can ask for confirmation.
   */
  function levelFor(typeOrId, ctx = {}) {
    const def = typeof typeOrId === 'string' ? findType(typeOrId) : typeOrId;
    if (!def) {
      return { kind: 'price', level: null, side: 'any', basis: 'none', needsLevel: true, label: String(typeOrId || ''), minutes: 0 };
    }

    if (def.kind === 'timer') {
      return { kind: 'timer', level: null, side: 'any', basis: 'timer', needsLevel: false, label: def.label, minutes: def.minutes };
    }

    const entry = Number.isFinite(ctx.entry) && ctx.entry > 0 ? ctx.entry : null;
    const sl = Number.isFinite(ctx.sl) && ctx.sl > 0 ? ctx.sl : null;
    const hasTool = entry !== null && sl !== null && entry !== sl;
    const linePrice = Number.isFinite(ctx.linePrice) && ctx.linePrice > 0 ? ctx.linePrice : null;
    const dir = directionOf(ctx);

    if (def.kind === 'r' && hasTool) {
      const stop = Math.abs(entry - sl);
      const sign = dir === 'sell' ? -1 : 1;
      const level = Number((entry + sign * stop * def.r).toFixed(8));
      return { kind: 'price', level, side: sign > 0 ? 'above' : 'below', basis: 'tool', needsLevel: false, label: def.label };
    }

    if (def.kind === 'sl' && hasTool) {
      return { kind: 'price', level: sl, side: dir === 'sell' ? 'above' : 'below', basis: 'tool', needsLevel: false, label: def.label };
    }

    if (def.kind === 'be') {
      if (hasTool) return { kind: 'price', level: entry, side: 'any', basis: 'tool', needsLevel: false, label: def.label };
      if (linePrice) return { kind: 'price', level: linePrice, side: 'any', basis: 'line', needsLevel: false, label: def.label };
      return { kind: 'price', level: null, side: 'any', basis: 'none', needsLevel: true, label: def.label };
    }

    // Line-based types (fib, swing) — the line you clicked is the level.
    if (linePrice) {
      return {
        kind: 'price', level: linePrice, side: def.side === 'directional' ? 'any' : def.side,
        basis: 'line', needsLevel: false, label: def.label
      };
    }
    if (def.fallbackEntry && hasTool) {
      return { kind: 'price', level: entry, side: 'any', basis: 'tool', needsLevel: false, label: def.label };
    }
    if (def.kind === 'r' && hasTool) {
      // Unreachable today (handled above) — kept so a future r-type never
      // silently resolves to nothing.
      return { kind: 'price', level: null, side: 'any', basis: 'none', needsLevel: true, label: def.label };
    }

    return {
      kind: 'price', level: null, side: def.side === 'directional' ? 'any' : def.side,
      basis: 'none', needsLevel: true, label: def.label
    };
  }

  /** Human line for the dialog: "1.09100 · above" or "in 45 min". */
  function describeLevel(resolved) {
    if (!resolved) return '';
    if (resolved.kind === 'timer') return `in ${resolved.minutes} min`;
    if (resolved.level === null) return 'level needed';
    const side = resolved.side === 'above' ? '↑ above' : resolved.side === 'below' ? '↓ below' : '↔ touch';
    const basis = resolved.basis === 'tool' ? 'from tool' : resolved.basis === 'line' ? 'from line' : '';
    return `${resolved.level} · ${side}${basis ? ` · ${basis}` : ''}`;
  }

  /* ---------------------------------------------------------- crossing */

  /**
   * Did price cross the level between two ticks?
   * 'above' fires on the way up, 'below' on the way down, 'either' both ways.
   * A level already beyond the first tick never fires on tick one — the alert
   * waits for a real crossing, so arming it mid-move cannot false-trigger.
   */
  function crossed(prev, curr, level, side = 'any') {
    if (prev === null || curr === null || level === null) return false;
    const p = Number(prev);
    const c = Number(curr);
    const l = Number(level);
    if (![p, c, l].every(Number.isFinite)) return false;
    if (p === c) return false;

    if (side === 'above') return p < l && c >= l;
    if (side === 'below') return p > l && c <= l;
    return (p < l && c >= l) || (p > l && c <= l);
  }

  /* ------------------------------------------------------ live price */

  /** Selector priority: "last-value"/"current-price" style keys beat others. */
  function pricePriority(key) {
    const text = String(key || '').toLowerCase();
    if (/\blast\b|current[-_]?price|js[-_]?last|bid|ask/.test(text)) return 3;
    if (/price|value|quote|close/.test(text)) return 2;
    if (/legend|ticker|symbol/.test(text)) return 1;
    return 0;
  }

  /**
   * The live price is the candidate that MOVES: drawing tags sit still, the
   * current price updates every tick. `samples` = [{ key, value, changes }]
   * where changes counts how often that candidate's value differed from the
   * previous tick. Ties break on selector priority.
   */
  function pickLivePrice(samples) {
    if (!Array.isArray(samples) || !samples.length) return null;
    let best = null;
    let bestScore = -Infinity;
    for (const sample of samples) {
      if (!Number.isFinite(Number(sample.value))) continue;
      const priority = Number.isFinite(sample.priority) ? sample.priority : pricePriority(sample.key);
      const score = (Number(sample.changes) || 0) * 10 + priority;
      if (score > bestScore || (score === bestScore && best !== null && priority > pricePriority(best.key))) {
        bestScore = score;
        best = sample;
      }
    }
    return best ? Number(best.value) : null;
  }

  /* ------------------------------------- the Long/Short Position tool reader */

  /**
   * Turn the text the position tool draws into entry / stop / target prices.
   * See position-size-calculator/psc-math.js — kept in sync by tests.
   */
  function extractToolPrices(labels) {
    const items = (labels || [])
      .map(label => (typeof label === 'string' ? { text: String(label) } : label))
      .filter(item => item && typeof item.text === 'string' && item.text.trim());

    const out = { entry: null, sl: null, tp: null, direction: '', sawTool: false, labels: [] };

    const priceTokens = text => {
      const found = [];
      const re = /([-+]?\d[\d\u00a0\u2007\u2009\u202f,]*(?:\.\d+)?)(?![\d.])\s*(%|pips?|usd|r\b|rr\b)?/gi;
      let match;
      while ((match = re.exec(text))) {
        const unit = (match[2] || '').toLowerCase();
        if (unit === '%' || unit.startsWith('pip') || unit === 'usd') continue;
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

    const orphans = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const text = item.text.trim();
      if (!text || text.length > 90) continue;

      if (/\brisk\s*\/?\s*reward\b|\bratio\b/i.test(text)) { out.sawTool = true; continue; }
      if (/\blong\s+position\b/i.test(text)) { out.direction = 'buy'; out.sawTool = true; continue; }
      if (/\bshort\s+position\b/i.test(text)) { out.direction = 'sell'; out.sawTool = true; continue; }

      for (const role of ROLES) {
        const re = new RegExp(`\\b(?:${role.words.join('|')})\\b`, 'i');
        if (!re.test(text)) continue;
        out.sawTool = true;
        const prices = priceTokens(text);
        if (prices.length) claim(role, item, prices[0]);
        else orphans.push({ role, item, index });
        break;
      }
    }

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
        if (!isBarePrice(candidate) || claimedPrices.has(i)) continue;
        const price = parseNumber(candidate);
        if (!(price > 0)) continue;

        let score;
        if (rowY !== null && Number.isFinite(items[i].y)) {
          const dy = Math.abs(items[i].y - rowY);
          const dx = colX !== null && Number.isFinite(items[i].x) ? Math.abs(items[i].x - colX) : 0;
          if (dy > 30) continue;
          score = -dy * 2 - dx / 10;
        } else {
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
    parsePrice,
    ALERT_TYPES,
    findType,
    levelFor,
    describeLevel,
    crossed,
    pricePriority,
    pickLivePrice,
    extractToolPrices
  };
});
