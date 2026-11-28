import { request, resolveRoom, bindRoom } from './binding.js';

/** 长轮询去重：上一轮还没返回就不要叠第二轮。 */
let polling = false;

async function forward(kind, payload, tab) {
  if (!tab?.id) return;
  try {
    await request(kind === 'frame' ? '/v1/frames' : '/v1/page', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        tabId: tab.id,
        pageUrl: payload.pageUrl || tab.url || '',
        title: payload.title || tab.title || '',
      }),
    });
  } catch (error) {
    console.warn('[LiveAgentLink] 转发失败', error);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;
  if (message.type === 'dy-frame') {
    void forward('frame', message, sender.tab);
    return false;
  } else if (message.type === 'dy-page') {
    void forward('page', message, sender.tab);
    return false;
  } else if (message.type === 'lal-resolve-room') {
    resolveRoom(message.query).then(
      (res) => sendResponse(res),
      (err) => sendResponse({ ok: false, error: String(err?.message || err) }),
    );
    return true;
  } else if (message.type === 'lal-bind-room') {
    bindRoom(message.query).then(
      (res) => sendResponse(res),
      (err) => sendResponse({ ok: false, error: String(err?.message || err) }),
    );
    return true;
  }
  return false;
});

async function deliver(command) {
  let result;
  try {
    result = await chrome.tabs.sendMessage(command.tabId, {
      type: 'dy-reply',
      text: command.text,
      dryRun: false,
    });
  } catch (error) {
    result = { ok: false, error: String(error?.message || error) };
  }
  await request('/v1/results', {
    method: 'POST',
    body: JSON.stringify({
      id: command.id,
      ok: Boolean(result?.ok),
      method: result?.method || '',
      warning: result?.warning || null,
      error: result?.error || null,
    }),
  });
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const options =
      typeof AbortSignal?.timeout === 'function' ? { signal: AbortSignal.timeout(25000) } : undefined;
    const response = await request('/v1/commands', options);
    const command = await response.json();
    if (command) await deliver(command);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 2000));
  } finally {
    polling = false;
  }
}

async function pollLoop() {
  while (true) {
    await poll();
  }
}

void pollLoop();
