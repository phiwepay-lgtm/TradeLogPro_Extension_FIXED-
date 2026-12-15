/* Position Size Calculator (PSC) — background.
 *
 * The chart can live in a child frame while the panel lives in the top frame,
 * so every frame scans on request and its findings are relayed to frame 0,
 * the same pattern TradeLog Pro uses for the trade panel.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'psc:tool-prices' && typeof sender.tab?.id === 'number') {
    chrome.tabs.sendMessage(
      sender.tab.id,
      { ...message, fromFrame: sender.frameId ?? 0 },
      { frameId: 0 },
      () => void chrome.runtime.lastError
    );
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === 'psc:request-scan' && typeof sender.tab?.id === 'number') {
    // Ask every frame of the tab to look for the Long/Short Position tool.
    chrome.tabs.sendMessage(sender.tab.id, { type: 'psc:scan' }, () => void chrome.runtime.lastError);
    sendResponse({ ok: true });
    return true;
  }

  return false;
});
