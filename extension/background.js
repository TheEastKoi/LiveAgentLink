const DEFAULT_ADDRESS = 'http://127.0.0.1:8765';
let polling = false;

async function config() {
  const data = await chrome.storage.local.get('liveAgentLink.bridge');
  const rawToken = String(data['liveAgentLink.bridge']?.token || '').trim();
  // 容错：用户可能把「地址：xxx 令牌：yyy」整段粘进令牌栏，这里提取第一段 32~64 位十六进制，
  // 而不是简单删掉非十六进制字符（那会把地址里的数字拼进令牌，越改越错）
  const tokenMatch = rawToken.match(/[0-9a-fA-F]{32,64}/);
  return {
    address: String(data['liveAgentLink.bridge']?.address || DEFAULT_ADDRESS).replace(/\/+$/, ''),
    token: tokenMatch ? tokenMatch[0] : rawToken.replace(/[^0-9a-fA-F]/g, ''),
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
  } else if (message.type === 'lal-resolve-room') {
    return resolveRoom(message.query);
  } else if (message.type === 'lal-bind-room') {
    return bindRoom(message.query);
  }
});

/**
 * 根据地址栏里的短号/链接解析真实房间号。
 * 直播间 SSR 数据（双重转义 JSON）里有 "roomId":"<19位长号>","web_rid":"<地址栏短号>"
 * 的成对字段；用输入的短号匹配 web_rid，成对取出真实 roomId，天然防推荐位串号。
 *
 * 注意：真实长号不能直接当 URL 打开（抖音只认 web_rid，长号 URL 返回空白页），
 * 所以 15 位以上的长号输入无法也无需二次校验，直接采用。
 */
async function resolveRoom(query) {
  try {
    const input = String(query || '').trim();
    const match = input.match(/live\.douyin\.com\/([0-9A-Za-z_-]+)/) || input.match(/^([0-9A-Za-z_-]+)$/);
    const id = match ? match[1] : '';
    if (!id) return { ok: false, error: '请输入直播间地址或房间号' };
    // 输入本身已是 15 位以上的长号：直接采用
    if (/^\d{15,25}$/.test(id)) {
      return { ok: true, roomId: id, webRid: id, source: '输入即为真实房间号' };
    }

    const response = await fetch(`https://live.douyin.com/${encodeURIComponent(id)}`, {
      credentials: 'include',
      redirect: 'follow',
    });
    const html = await response.text();
    // SSR JSON 是双重转义的，引号前可能有 0~2 个反斜杠
    const B = '[\\\\]{0,2}';
    const pairRe = new RegExp(
      `${B}"roomId${B}"\\s*:\\s*${B}"(\\d{15,25})${B}"\\s*,\\s*${B}"web_rid${B}"\\s*:\\s*${B}"(\\d{5,25})${B}"`,
      'g',
    );
    const pairs = [];
    for (const found of html.matchAll(pairRe)) {
      if (!pairs.some((pair) => pair.roomId === found[1])) {
        pairs.push({ roomId: found[1], webRid: found[2] });
      }
    }
    const hit = pairs.find((pair) => pair.webRid === id);
    if (hit) {
      return {
        ok: true,
        roomId: hit.roomId,
        webRid: hit.webRid,
        source: pairs.length > 1 ? '已解析并校验' : '已解析直播间页面',
      };
    }
    if (pairs.length) {
      return {
        ok: false,
        error: `页面解析出的直播间（${pairs[0].webRid}）和输入的 ${id} 对不上，地址可能已失效`,
      };
    }
    if (new RegExp(`${B}"web_rid${B}"\\s*:\\s*${B}"${id}${B}"`).test(html)) {
      return { ok: false, error: `链接 ${id} 对应的房间已下播或尚未开播` };
    }
    return {
      ok: false,
      error: '页面里没有找到房间信息（可能需要先在浏览器里登录抖音，或页面返回了风控验证）',
    };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

/** 取当前浏览器里正在看的抖音直播间标签页地址（优先当前活动标签，其次最近访问）。 */
async function currentLiveTabUrl() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://live.douyin.com/*' });
    if (!tabs.length) return '';
    const active = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeLive = active.find((tab) => (tab.url || '').includes('live.douyin.com'));
    const tab =
      activeLive || tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
    return tab.url || '';
  } catch {
    return '';
  }
}

/**
 * 一键链接直播间：解析真实房间号 → 发送给软件更新绑定 → 聚焦/打开直播间标签页。
 * query 留空时自动取当前浏览器里的直播间标签页地址。
 */
async function bindRoom(query) {
  if (!String(query || '').trim()) {
    query = await currentLiveTabUrl();
    if (!query) {
      return { ok: false, error: '请先在浏览器里打开抖音直播间页面，或在输入框粘贴链接' };
    }
  }
  const resolved = await resolveRoom(query);
  if (!resolved.ok) return resolved;
  // 绑定用短号 web_rid（浏览器可打开的地址）；软件收到帧后会自动升级成真实长号
  const webRid = resolved.webRid || resolved.roomId;
  const roomUrl = `https://live.douyin.com/${webRid}`;
  try {
    await request('/v1/bind', {
      method: 'POST',
      body: JSON.stringify({ roomUrl: roomUrl, pageUrl: String(query || '') }),
    });
  } catch (error) {
    return {
      ok: false,
      roomId: resolved.roomId,
      webRid,
      error: `已解析出真实房间号 ${resolved.roomId}，但发送给软件失败：${error.message}`,
    };
  }
  // 已经在浏览器里开着该直播间就聚焦过去，否则新开一个标签页
  let tabState = '已在浏览器中打开';
  try {
    const input = String(query || '').trim();
    const inputMatch = input.match(/live\.douyin\.com\/([0-9A-Za-z_-]+)/) || input.match(/^([0-9A-Za-z_-]+)$/);
    const inputId = inputMatch ? inputMatch[1] : '';
    const tabs = await chrome.tabs.query({ url: 'https://live.douyin.com/*' });
    const existing =
      tabs.find((tab) => (tab.url || '').includes(resolved.roomId)) ||
      (inputId && tabs.find((tab) => (tab.url || '').includes(`/${inputId}`)));
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
    } else {
      await chrome.tabs.create({ url: roomUrl, active: true });
      tabState = '已新开直播间标签页';
    }
  } catch {
    tabState = '请手动打开直播间页面';
  }
  return { ok: true, roomId: resolved.roomId, webRid, roomUrl, source: resolved.source, tabState };
}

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
