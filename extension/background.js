import { request, resolveRoom, bindRoom, focusOrOpenLiveTab } from './binding.js';

/** 长轮询去重与状态防重入 */
let polling = false;
let pollLoopRunning = false;
let diagCache = { lastForwardOkAt: 0, lastForwardError: '', lastPollError: '', updatedAt: 0 };
let lastDiagPersistAt = 0;

function recordDiag(patch) {
  const prevErr = diagCache.lastForwardError;
  const prevPollErr = diagCache.lastPollError;
  diagCache = { ...diagCache, ...patch, updatedAt: Date.now() };
  const statusChanged =
    (patch.lastForwardError !== undefined && patch.lastForwardError !== prevErr) ||
    (patch.lastPollError !== undefined && patch.lastPollError !== prevPollErr);
  if (statusChanged || Date.now() - lastDiagPersistAt >= 15000) {
    lastDiagPersistAt = Date.now();
    void chrome.storage.local.set({ 'liveAgentLink.diag': diagCache }).catch(() => {});
  }
}

async function postForward(kind, payload, tab) {
  await request(kind === 'frame' ? '/v1/frames' : '/v1/page', {
    method: 'POST',
    body: JSON.stringify({
      ...payload,
      tabId: tab.id,
      pageUrl: payload.pageUrl || tab.url || '',
      title: payload.title || tab.title || '',
    }),
  });
}

async function forward(kind, payload, tab) {
  if (!tab?.id) return false;
  try {
    await postForward(kind, payload, tab);
    recordDiag({ lastForwardOkAt: Date.now(), lastForwardError: '' });
    return true;
  } catch (error) {
    const msg = String(error?.message || error);
    // 瞬时超时/连接波动且非 401 鉴权失败时，对弹幕帧重试一次
    if (kind === 'frame' && !msg.includes('401')) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await postForward(kind, payload, tab);
        recordDiag({ lastForwardOkAt: Date.now(), lastForwardError: '' });
        return true;
      } catch (retryError) {
        const retryMsg = String(retryError?.message || retryError);
        recordDiag({ lastForwardError: retryMsg });
        console.warn('[LiveAgentLink] 转发失败(重试后)', retryError);
        return false;
      }
    }
    recordDiag({ lastForwardError: msg });
    console.warn('[LiveAgentLink] 转发失败', error);
    return false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  ensurePollLoop();
  if (!message || typeof message !== 'object') return false;
  if (message.type === 'dy-frame') {
    forward('frame', message, sender.tab).then(
      (ok) => sendResponse({ ok }),
      () => sendResponse({ ok: false }),
    );
    return true;
  } else if (message.type === 'dy-page') {
    forward('page', message, sender.tab).then(
      (ok) => sendResponse({ ok }),
      () => sendResponse({ ok: false }),
    );
    return true;
  } else if (message.type === 'lal-platform-event') {
    request('/v1/platform-event', {
      method: 'POST',
      body: JSON.stringify({
        platform: message.platform || null,
        raw: message.raw || null,
        tabId: sender.tab?.id || 0,
        pageUrl: sender.tab?.url || '',
      }),
    }).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false }),
    );
    return true;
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
  } else if (message.type === 'lal-focus-tab') {
    const delayMs = Number(message.delayMs) || 0;
    const run = async () => {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return focusOrOpenLiveTab(message);
    };
    run().then(
      (tabState) => sendResponse({ ok: true, tabState }),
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
    recordDiag({ lastPollError: '' });
    if (command) await deliver(command);
  } catch (error) {
    recordDiag({ lastPollError: String(error?.message || error) });
    await new Promise((resolve) => setTimeout(resolve, 2000));
  } finally {
    polling = false;
  }
}

async function pollLoop() {
  if (pollLoopRunning) return;
  pollLoopRunning = true;
  try {
    while (true) {
      await poll();
    }
  } finally {
    pollLoopRunning = false;
  }
}

function ensurePollLoop() {
  if (!pollLoopRunning) void pollLoop();
}

ensurePollLoop();
