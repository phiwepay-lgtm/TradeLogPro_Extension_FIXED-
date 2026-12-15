# TradeLog Pro + PSC + Trade Alerts (Chrome extensions)

This repository holds **three Manifest V3 Chrome extensions** for day-to-day trading on
Exness / XM / TradingView, each loaded unpacked from its own folder:

| Folder | Extension | What it does |
|---|---|---|
| `/` (this folder) | **TradeLog Pro for Exness** | Floating portrait trade log: screenshot, numbers, journal tags, send to the TradeLog journal. |
| `position-size-calculator/` | **Position Size Calculator (PSC)** | Read Entry/SL/TP from the Long/Short Position tool, size the trade from your balance, push the lot into the broker ticket. |
| `trade-alerts/` | **Trade Alerts Notification** | Turn trend lines / rays / the position tool into alerts: browser-wide notification + 30s beep on any tab until you press Seen, repeating every 3 minutes. |

All three never submit, change, or close an order in Exness. **Nothing is read from the
terminal's internals** — prices are read from the labels the chart itself draws (tool rows,
price tags, legend), which is why a manual paste is always available as a fallback.

## Install (all three)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** three times, selecting:
   - this folder → TradeLog Pro,
   - `position-size-calculator/` → PSC,
   - `trade-alerts/` → Trade Alerts.
3. Open the Exness terminal at `https://my.exness.com/pa/trading/accounts`.

**After any update:** press **Reload** on the extension card, then **refresh the Exness
tab**. Content scripts run once per page load, so a reload alone leaves the old copy
running in already-open tabs.

## Logging a trade

Click **＋ Log trade** (bottom-right) or double-click a control labelled **Long Position**
/ **Short Position**. The panel opens immediately with the screenshot already taken.

**Every panel opens clean.** Nothing is carried over from the previous trade — no
instrument, prices, size, balance, tags, outcome or screenshot. The only values set when
it opens are the direction (Long, or your choice from a double-click) and the current date
and time. The single thing remembered is where you dragged the panel to.

1. **Instrument / direction** — type or pick the instrument; direction comes from the
   double-click when you use it, otherwise Long.
2. **Entry, Stop loss, Take profit, Lot size** — type, or press **Paste** to pull the value
   from the clipboard. Anything you paste is cleaned up: `$1,084.20`, `1.084,2`,
   `1.0842 USD` and `0.10 lots` all become plain numbers.
3. **Screenshot** — captured from the visible viewport when the panel opens.
   - **Retake screenshot** — grabs the current view again, so you can pan the chart and
     re-shoot without closing the panel.
   - **Paste image URL** — uses a link instead of an inline image (handy for large charts).
   - **Remove** — clears it; you then need a retake or a URL before sending.
4. **Outcome** is required, and so is where the trade actually ended:
   **Exit price** and **Closed at**. Type the price you closed at (or paste it) and the
   panel shows the result live — **P&L**, **R** and **duration** — before anything is
   sent. `Open / pending` is the exception: it needs no exit.
5. **Journal tags** (execution, setup, management, session, emotion, entry type) sit in a
   collapsed section, headed with how many of the six are set. They never block a send.
   If *Trade management* is left blank, it is filled from where price exited
   (Full TP / Stop Loss Hit / Moved to BE / Manual Close).
6. **Send to TradeLog** — the panel closes and the trade goes to the journal.

### Why the exit price is required

The journal draws a trade as an **open position** — exit `—`, P&L `+$0.00`, `0R`,
duration `0m`, status `Open` — unless it is told where the position was closed. Earlier
versions of this extension never sent that, so extension-logged trades looked
half-journalled next to broker-imported ones, which do carry an exit. The panel now
sends the exit price, the close time, the result in money, the R multiple, the duration
and a close reason.

### The panel is a portrait phone card with expandable inputs

- **Portrait 3:4 template** — 360 × 480 px on a normal screen (the 150 × 200 ratio),
  shrinking with the viewport but never turning landscape. The chart stays visible around it.
- **Every input area is a toggle** — Screenshot, Setup, Result & exit, Journal tags and
  Lot size calculator each have a `▸` header you click to expand or fold away.
- **Moveable, terminal stays usable** — drag the `⣿` header anywhere; the host passes
  clicks through to the page, so you can trade with the panel open. The `–` button (or a
  double-click on the header) collapses the card to just its title bar; `Esc` closes it.
- **Validation opens the right section** — if a send is blocked by a missing screenshot or
  outcome, the section holding that field expands itself.

The panel is draggable by its header, floats above the chart without blocking it, and
remembers where you left it. `Esc` closes it.

## Lot size calculator (optional)

`Suggested lot` = `balance × risk% ÷ (|entry − stop| × money per 1.0 move per lot)`,
floored to the 0.01 increment. It is a convenience only — it never blocks sending.

"Money per 1.0 price move per lot" comes from what you type, or from the instrument:

- USD-quoted majors (EUR/USD, GBP/USD, AUD/USD, NZD/USD): 100,000 exact.
- USD-base pairs (USD/JPY, USD/CHF, USD/CAD): 100,000 ÷ entry price.
- XAU/USD (100 oz) and XAG/USD (5,000 oz): marked **assumed** — check your account's
  contract specification.
- Indices and crypto: no guess. Enter the value once and it is used as typed.

## Position Size Calculator (PSC) — `position-size-calculator/`

Load the `position-size-calculator` folder as its own unpacked extension. It adds a green
**PSC** button at the bottom-left of the chart.

**The flow:** draw a **Long Position** or **Short Position** tool on the chart → press
**PSC** → the panel opens and scans the tab (any frame) for the tool's `Open / Stop /
Target` rows.

1. **From chart** — Entry, Stop and Target fill themselves from the tool (percent and pip
   change values are never mistaken for prices; rows split across spans are paired by
   row). Direction flips to Long/Short with the tool. If the tool's labels are hidden,
   detected price tags show as tappable **chips** instead. The instrument is read from the
   legend when it is visible, so the contract value is derived automatically.
2. **Account** — Balance, Risk % and **Target R**. Everything recalculates live: if the
   tool gave no TP, it is derived as `entry ± R × stop`.
3. **Position size** — `balance × risk% ÷ (stop × value per 1.0)` floored to 0.01, shown
   big, with the risk amount, stop distance and R:R next to it.
   - **Apply size** types the lots into the broker's lot/volume field when one is visible
     (matched by its label, never submitted); if there is no field on screen it copies the
     number instead and says so.
   - **Apply prices to ticket** fills Entry / SL / TP fields the same best-effort way.
   - **Copy** puts the size on the clipboard.

Balance and risk % are remembered (`chrome.storage`) and can also be set from the toolbar
popup. The panel is draggable, has expand/collapse sections like TradeLog, and `Esc`
closes it.

`psc-math.js` is the pure engine (parsing, contract values, sizing, tool-label reading)
and is unit-tested alongside the TradeLog maths.

## Trade Alerts Notification — `trade-alerts/`

Load the `trade-alerts` folder as its own unpacked extension. It adds a red **🔔 Alerts**
button on the chart (above the PSC button).

**The flow:** draw/select a trend line or horizontal ray (or draw the Long/Short Position
tool) → press **🔔 Alerts** → **📍 Read level from chart** → pick the alert type →
**Set alert**.

The eleven types, exactly as requested:

`+2R Target Hit` · `Fib -0.6 Level BE` · `+5R Target Hit` · `+7R Target Hit` · `SL hit` ·
`BE Level Hit` · `m5 Swing High` · `m5 Swing Low` · `0.382 Fib Level` · `45min Time
Window` · `1 Hour Time Window`

- **R-based and SL/BE alerts compute themselves** from the position tool's entry and
  stop (`entry ± n × stop`, sided by direction) — `+2R` on a long with a 20-pip stop at
  1.0850 arms at 1.0890, crossing up.
- **Swing and fib alerts take the line you clicked** — the drawing's price tags are read
  from the chart and offered as chips (the live price is filtered out so you can't pick it
  by accident). The level field is always editable, and `⌖ now` grabs the current price.
- **Time windows need no price** — they fire 45 or 60 minutes after you set them.

**How the alarm reaches you:**

1. A 1-second poll in every frame watches the live price (the candidate that *moves* wins
   over static drawing tags) and detects a real crossing of the level — no instant fire if
   the price was already beyond it.
2. When it triggers, the background raises a **system notification** with `requireInteraction`
   — it stays on screen until you click it — and injects a pulsing overlay with a big
   **✔ Seen** button into **every open http(s) tab**, which **beeps continuously for 30
   seconds** (Web Audio) no matter which tab you are looking at.
3. If you are away and do not press Seen, the alarm **repeats every 3 minutes** (Chrome
   `alarms`) — notification plus beep again — until you acknowledge from the overlay, the
   notification click (which also focuses the chart tab), the toolbar popup, or the ✕ in
   the menu.
4. The toolbar popup lists every armed/ringing alert with a **Seen — silence all** button.

**Honest limit:** an extension cannot ring when Chrome itself is closed. While Chrome runs
(minimised, other tabs, other windows), you are covered — the system notification is
browser-wide. For alerts while Chrome is closed, set them server-side with the platform's
own alert service as well.

## Permissions

### TradeLog Pro (root folder)

- `storage` — remembers only the panel's drag position, plus the pending trade that is
  waiting for the journal. No trade values are ever stored.
- `activeTab` — used by the toolbar popup's **Test screenshot** button.
- `<all_urls>` — required by `tabs.captureVisibleTab()`. Chrome only allows capture with
  either an `activeTab` grant (which dies when the tab navigates) or a host pattern that is
  literally `<all_urls>`; a narrow pattern like `https://*.exness.com/*` is not enough.
  Content scripts are still injected only on Exness, XM, TradingView, and the TradeLog
  hosts, so no other site is touched.

If capture fails, open the popup and press **Test screenshot** for the exact error. Also
check `chrome://extensions` → Details → **Site access** is *On all sites*; "On click"
revokes `<all_urls>`.

### PSC (`position-size-calculator/`)

- `storage` — remembers only your balance / risk % / target R and the panel position.
- host access — Exness, XM and TradingView only; content scripts run there and nowhere
  else. Nothing is sent over the network: "Apply" fills inputs locally and falls back to
  the clipboard.

### Trade Alerts (`trade-alerts/`)

- `notifications` — the browser-wide alert (with sound, stays until clicked).
- `alarms` — the 45/60-minute windows and the 3-minute repeat until Seen.
- `storage` — the armed alert list.
- `scripting` + `<all_urls>` — this is what lets the beep overlay be injected into
  **whatever tab you are on**, not just the trading tab. Content scripts themselves are
  still injected only on Exness, XM and TradingView; other tabs only ever receive the
  beep overlay when an alarm you set is ringing.

## The trade payload

```js
{
  externalId, symbol, dir, entry, sl, tp, lots, date,      // the setup
  exec, bias, mgmt, sess, emotion, entryType, outcome,     // journal tags
  screenshot, screenshotUrl,                               // chart
  // the result — what makes a row journal as closed instead of "Open"
  exit, closedAt, status, pnl, r, durationMinutes, management,
  pointValue, riskAmount, riskPercent, rewardRisk          // calculator extras
}
```

`status` is `Full TP`, `Stop Loss`, `Break Even`, `Manual Close` or `Open`;
`pnl` and `r` are derived from `exit − entry`, lots and the contract value.

**The journal has to use them.** `journal-patch/tradelog-import.js` is a drop-in receiver
for the journal page that normalises an incoming trade and answers the handshake the
bridge expects; `docs/JOURNAL-SIDE.md` explains the three lines it takes to wire it up
and how the table should read `exit`/`pnl`/`r`. Until the journal does that, imported
trades will still render as open positions.

## Journal handoff

`Send to TradeLog` stores the trade in `chrome.storage.local`, activates an open journal
tab, and posts it to the page. The trade carries `screenshot` (a data URL) and
`screenshotUrl` (a link, when you used one) — whichever the journal prefers.
`journal-bridge.js` retries while the page boots, clears the stored trade only after the
page acknowledges it, and retries again when the tab becomes visible.

The journal host is `https://indexhtml-olive-delta.vercel.app/`. The two older hosts this
extension used to point at (`trading-journa.vercel.app` and
`indexhtml-glt-main-royak-kings-circle.vercel.app`) are deleted Vercel deployments that
return `DEPLOYMENT_NOT_FOUND`, so sending a trade there opened a 404 and the import never
happened.

**Changing hosts?** Three places must agree, or the failure is silent:

1. `JOURNAL_URLS` in `background.js`
2. `host_permissions` in `manifest.json`
3. the `journal-bridge.js` entry in `content_scripts[].matches`

`tests/config.test.js` fails if they drift apart, so run `npm test` after editing any of
them. The journal's own `index.html` must also contain the import receiver.

## Panel preview without Exness

`demo/index.html` mocks the `chrome` API and loads the real `lot-math.js` + `exness.js`,
so the panel can be opened in an ordinary browser tab:

```bash
python3 -m http.server 8099     # from the extension folder
# then open http://localhost:8099/demo/
```

Nothing is sent anywhere; a submitted trade is printed to the console instead.

## Tests

```bash
npm install     # jsdom, for the DOM tests
npm test
```

`tests/journal-patch.test.js` covers the journal-side receiver: a winning short journals
with its money and R, a stop-out is −1R, an exit at entry is break even, no exit stays
open whatever the outcome says, a broker P&L is never overwritten, and the handshake
acknowledges exactly once (including a retry that lands mid-save) and stays silent when
the save fails.

`tests/config.test.js` guards the journal wiring: every `JOURNAL_URLS` entry must appear in
both `host_permissions` and the content-script matches, no dead hosts may linger, and the
trade payload still carries the keys the journal expects. `tests/lot-math.test.js` covers
pasted-number parsing, instrument contract values and lot
sizing. `tests/panel.test.js` loads the real content scripts into a DOM with a mocked
`chrome` API and checks the panel floats in a shadow root as a **portrait card with
toggle sections** (expanding itself when validation points at a collapsed field),
opens with **no values from the previous trade** (both after closing and after sending),
cleans pasted values, retakes the screenshot, accepts an image URL, drags and remembers
only its position, and validates before sending.

The two newer extensions have their own suites:

- `tests/psc-math.test.js` + `tests/psc-panel.test.js` — the position-size arithmetic and
  the real PSC panel: tool prices arriving from any frame fill the panel (findings that
  arrive *before* the panel opens are not lost), TP derives from Target R, the instrument
  is read from the legend, **Apply size** writes into a broker lot field or reports that
  there is none, settings persist, sections toggle.
- `tests/alerts-math.test.js` + `tests/alerts-panel.test.js` — the eleven alert types in
  order, R/SL/BE levels computed from the tool, line levels from the drawn line, crossing
  semantics (no instant fire when already beyond), live-price picking (the moving
  candidate beats the static drawing tag), the real alert menu reading tool labels,
  arming a tapped level, timer alerts, and the poller firing `alerts:fire` when price
  crosses an armed level.
- `tests/extensions-config.test.js` — all three manifests parse, every referenced file
  exists, panel scripts load their maths module first, the alerts worker injects
  `beep.js` with the 3-minute repeat and `requireInteraction`, the PSC frame relay is
  consistent, and only trading hosts (plus the alerts `<all_urls>` for beep injection)
  appear anywhere.

Without `jsdom` the DOM tests are skipped rather than failing.

## Notes and limits

- The screenshot is the visible viewport, compressed to JPEG.
- P&L and R come from the exit price you type, times the contract value in the
  calculator (borrowed from the instrument model when you have not entered one). They are
  the panel's arithmetic, not a broker statement — paste the broker's exact exit price and
  check the preview before sending.
- Because the log panel reads nothing from the terminal, a typo in a pasted price is yours
  to catch — the panel only checks that entry, stop and target sit on the correct sides of
  each other. PSC and Trade Alerts *do* read the chart's own drawn labels (tool rows,
  price tags, legend); they never submit anything and always let you edit the value they
  read, so a chart label you can see is a label you can verify.
- Chart label text changes when the platform updates its markup; the readers are
  deliberately conservative (a wrong price is worse than a missed read) — when a read
  comes back empty, use the chips, the `⌖ now` button or type the value by hand.
- Trade Alerts cannot ring while Chrome is fully closed; while Chrome runs, the system
  notification is browser-wide and the beep reaches every open tab.
