const DEFAULT_ADDRESS = 'http://127.0.0.1:8765';
let polling = false;

async function config() {
  const data = await chrome.storage.local.get('liveAgentLink.bridge');
  return {
    address: String(data['liveAgentLink.bridge']?.address || DEFAULT_ADDRESS).replace(/\/+$/, ''),
    token: String(data['liveAgentLink.bridge']?.token || '').trim(),
  };
}

async function request(path, options = {}) {
  const { address, token } = await config();
  if (!token) throw new Error('请先在扩展设置中填写访问令牌');
  const response = await fetch(`${address}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-live-agent-token': token,
      ...(options.headers || {}),
    },
  });
  if (!response.ok) throw new Error(`桥接返回 ${response.status}`);
  return response;
}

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

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'dy-frame') {
    void forward('frame', message, sender.tab);
  } else if (message.type === 'dy-page') {
    void forward('page', message, sender.tab);
  }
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
      warning: result?.warning || '',
      error: result?.error || '',
    }),
  });
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const response = await request('/v1/commands');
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
