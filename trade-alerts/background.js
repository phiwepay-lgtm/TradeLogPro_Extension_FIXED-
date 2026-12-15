/* Trade Alerts — background service worker.
 *
 * Owns the alert store, fires system notifications (browser-wide, any tab),
 * injects the beeping overlay into every open http(s) tab, and re-fires every
 * 3 minutes until the alert is acknowledged — from the overlay's Seen button
 * or by clicking the notification itself.
 */
const STORE_KEY = 'tradeAlerts';

async function getAlerts() {
  const { [STORE_KEY]: alerts } = await chrome.storage.local.get(STORE_KEY).catch(() => ({}));
  return Array.isArray(alerts) ? alerts : [];
}

async function saveAlerts(alerts) {
  await chrome.storage.local.set({ [STORE_KEY]: alerts }).catch(() => {});
}

const notificationId = alert => `ta-${alert.id}`;

async function updateBadge() {
  const alerts = await getAlerts();
  const firing = alerts.filter(alert => alert.status === 'firing').length;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
    await chrome.action.setBadgeText({ text: firing > 0 ? String(firing) : '' });
  } catch { /* action may be unavailable in tests */ }
}

/**
 * Beep overlay in every open tab: the system notification is browser-wide,
 * the overlay makes the alert impossible to miss on whichever tab you ARE
 * looking at — and it keeps ringing until Seen.
 */
async function injectOverlay(alert, message) {
  const tabs = await chrome.tabs.query({}).catch(() => []);
  const payload = { id: alert.id, label: alert.label, message, level: alert.level ?? null };

  await Promise.allSettled(tabs
    .filter(tab => typeof tab.id === 'number' && /^https?:/.test(tab.url || ''))
    .flatMap(tab => [
      chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['beep.js'] }),
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: a => { if (window.__tradeAlertShow) window.__tradeAlertShow(a); },
        args: [payload]
      })
    ]));
}

async function fireAlert(alert, detail = {}) {
  const alerts = await getAlerts();
  const stored = alerts.find(item => item.id === alert.id);
  if (!stored) return { ok: false, reason: 'gone' };
  if (stored.status === 'acknowledged') return { ok: false, reason: 'acknowledged' };

  stored.status = 'firing';
  stored.firedAt = Date.now();
  if (detail.price) stored.lastPrice = detail.price;
  await saveAlerts(alerts);

  const message = detail.price
    ? `${alert.label} — price ${detail.price}`
    : `${alert.label} — time window elapsed`;

  chrome.notifications.create(notificationId(stored), {
    type: 'basic',
    iconUrl: 'icon.png',
    title: '🔔 Trade Alert',
    message,
    priority: 2,
    requireInteraction: true
  }, () => void chrome.runtime.lastError);

  await injectOverlay(stored, message);
  await updateBadge();

  // Until Seen: re-notify and re-beep every 3 minutes.
  chrome.alarms.create(`ta-repeat-${stored.id}`, { delayInMinutes: 3, periodInMinutes: 3 });
  return { ok: true };
}

async function acknowledge(id) {
  const alerts = await getAlerts();
  const kept = alerts.filter(alert => alert.id !== id);
  const removed = alerts.find(alert => alert.id === id);
  await saveAlerts(kept);

  chrome.alarms.clear(`ta-repeat-${id}`);
  chrome.alarms.clear(`ta-timer-${id}`);
  chrome.notifications.clear(notificationId({ id }));

  // Tell every tab to stop the sound and drop the overlay.
  const tabs = await chrome.tabs.query({}).catch(() => []);
  await Promise.allSettled(tabs
    .filter(tab => typeof tab.id === 'number' && /^https?:/.test(tab.url || ''))
    .map(tab => chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: alertId => { if (window.__tradeAlertDismiss) window.__tradeAlertDismiss(alertId); },
      args: [id]
    }).catch(() => {})));

  await updateBadge();
  return { ok: true, removed: !!removed, alerts: kept };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const respond = promise => {
    promise.then(sendResponse).catch(error => sendResponse({ error: String(error?.message || error) }));
    return true;
  };

  if (message?.type === 'alerts:hello') {
    sendResponse({ tabId: sender.tab?.id ?? null, frameId: sender.frameId ?? 0 });
    return false;
  }

  if (message?.type === 'alerts:list') {
    respond(getAlerts().then(alerts => ({ alerts })));
    return true;
  }

  if (message?.type === 'alerts:set') {
    respond((async () => {
      const alerts = await getAlerts();
      const alert = {
        ...message.alert,
        id: message.alert.id || `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        tabId: sender.tab?.id ?? null,
        createdAt: Date.now(),
        status: 'armed'
      };
      // One alert of each type per tab — replace rather than stack.
      const kept = alerts.filter(item => !(item.tabId === alert.tabId && item.typeId === alert.typeId));
      kept.push(alert);
      await saveAlerts(kept);

      if (alert.kind === 'timer') {
        chrome.alarms.create(`ta-timer-${alert.id}`, {
          when: Date.now() + alert.minutes * 60000
        });
      }
      await updateBadge();
      return { ok: true, alert, alerts: kept };
    })());
    return true;
  }

  if (message?.type === 'alerts:fire') {
    respond((async () => {
      const alerts = await getAlerts();
      const alert = alerts.find(item => item.id === message.id);
      if (!alert) return { ok: false, reason: 'gone' };
      if (alert.status !== 'armed') return { ok: false, reason: 'already fired' };
      return fireAlert(alert, { price: message.price });
    })());
    return true;
  }

  if (message?.type === 'alerts:ack') {
    if (message.id) {
      respond(acknowledge(message.id));
      return true;
    }
    respond((async () => {
      const alerts = await getAlerts();
      await Promise.all(alerts.map(alert => acknowledge(alert.id)));
      return { ok: true, alerts: [] };
    })());
    return true;
  }

  return false;
});

chrome.alarms.onAlarm.addListener(alarm => {
  (async () => {
    const alerts = await getAlerts();

    if (alarm.name.startsWith('ta-repeat-')) {
      const id = alarm.name.slice('ta-repeat-'.length);
      const alert = alerts.find(item => item.id === id);
      if (!alert || alert.status === 'acknowledged') {
        chrome.alarms.clear(alarm.name);
        return;
      }
      await fireAlert(alert, { repeat: true, price: alert.lastPrice });
      return;
    }

    if (alarm.name.startsWith('ta-timer-')) {
      const id = alarm.name.slice('ta-timer-'.length);
      const alert = alerts.find(item => item.id === id);
      if (!alert || alert.status !== 'armed') {
        chrome.alarms.clear(alarm.name);
        return;
      }
      await fireAlert(alert, {});
    }
  })().catch(() => {});
});

// Clicking the notification = "I saw it": acknowledge and jump to the chart.
chrome.notifications.onClicked.addListener(notificationIdValue => {
  (async () => {
    const id = notificationIdValue.replace(/^ta-/, '');
    const alerts = await getAlerts();
    const alert = alerts.find(item => item.id === id);
    await acknowledge(id);
    if (alert && typeof alert.tabId === 'number') {
      try {
        await chrome.tabs.update(alert.tabId, { active: true });
        const tab = await chrome.tabs.get(alert.tabId);
        if (typeof tab.windowId === 'number') await chrome.windows.update(tab.windowId, { focused: true });
      } catch { /* the chart tab may be gone */ }
    }
  })().catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => updateBadge().catch(() => {}));
