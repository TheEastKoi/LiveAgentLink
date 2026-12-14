/**
 * 直播间解析与绑定（共享模块）。
 *
 * 单独成文件的原因：MV3 里 options 弹窗和 background 是两个上下文，之前 options 通过
 * chrome.runtime.sendMessage 让 background 去绑定；一旦扩展被重载，弹窗变成“孤儿页”，
 * 就会报 Could not establish connection. Receiving end does not exist.
 * 这两件事只用到 fetch / chrome.storage / chrome.tabs，弹窗自己也能做，
 * 所以挪到这里，两边直接调用，不再依赖消息通道。
 */

export const DEFAULT_ADDRESS = 'http://127.0.0.1:8765';

export async function config() {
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

export async function request(path, options = {}) {
  const { address, token } = await config();
  if (!token) throw new Error('请先在扩展设置中填写访问令牌');
  const signal =
    options.signal ??
    (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(8000) : undefined);
  const response = await fetch(`${address}${path}`, {
    ...options,
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-live-agent-token': token,
      ...(options.headers || {}),
    },
  });
  if (!response.ok) throw new Error(`桥接返回 ${response.status}`);
  return response;
}

async function resolveViaWebEnter(id) {
  try {
    const apiUrl =
      'https://live.douyin.com/webcast/room/web/enter/?aid=6383&app_name=douyin_web&live_id=1' +
      '&device_platform=web&language=zh-CN&enter_from=web_live&cookie_enabled=true' +
      `&web_rid=${encodeURIComponent(id)}`;
    const response = await fetch(apiUrl, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    const json = await response.json();
    const data = json?.data;
    if (!data) return null;
    const first = Array.isArray(data.data) ? data.data[0] : null;
    const roomId = String(first?.id_str || data.enter_room_id || '');
    if (!/^\d{15,25}$/.test(roomId)) return null;
    const isLive = first?.status === 2 || (first?.status == null && data.room_status === 0);
    return {
      ok: true,
      roomId,
      webRid: id,
      isLive,
      title: String(first?.title || ''),
      source: isLive ? '已通过直播接口解析' : '已解析（当前未开播）',
    };
  } catch {
    return null;
  }
}

/**
 * 根据地址栏里的短号/链接解析真实房间号。
 * 优先走抖音 web/enter 接口（结构化且带开播状态），失败回退直播间 SSR HTML 解析。
 */
export async function resolveRoom(query) {
  try {
    const input = String(query || '').trim();
    const match = input.match(/live\.douyin\.com\/([0-9A-Za-z_-]+)/) || input.match(/^([0-9A-Za-z_-]+)$/);
    const id = match ? match[1] : '';
    if (!id) return { ok: false, error: '请输入直播间地址或房间号' };
    // 输入本身已是 15 位以上的长号：直接采用
    if (/^\d{15,25}$/.test(id)) {
      return { ok: true, roomId: id, webRid: id, source: '输入即为真实房间号' };
    }

    const viaApi = await resolveViaWebEnter(id);
    if (viaApi) return viaApi;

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
    const revPairRe = new RegExp(
      `${B}"web_rid${B}"\\s*:\\s*${B}"(\\d{5,25})${B}"\\s*,\\s*${B}"roomId${B}"\\s*:\\s*${B}"(\\d{15,25})${B}"`,
      'g',
    );
    const pairs = [];
    for (const found of html.matchAll(pairRe)) {
      if (!pairs.some((pair) => pair.roomId === found[1])) {
        pairs.push({ roomId: found[1], webRid: found[2] });
      }
    }
    for (const found of html.matchAll(revPairRe)) {
      if (!pairs.some((pair) => pair.roomId === found[2])) {
        pairs.push({ roomId: found[2], webRid: found[1] });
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
export async function currentLiveTabUrl() {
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

/** 聚焦已打开的直播间标签页（内容脚本失活时自动刷新），否则新开一个标签页。 */
export async function focusOrOpenLiveTab({ roomUrl, webRid = '', roomId = '', query = '' }) {
  try {
    const input = String(query || '').trim();
    const inputMatch = input.match(/live\.douyin\.com\/([0-9A-Za-z_-]+)/) || input.match(/^([0-9A-Za-z_-]+)$/);
    const inputId = inputMatch ? inputMatch[1] : '';
    const tabs = await chrome.tabs.query({ url: 'https://live.douyin.com/*' });
    const existing =
      (roomId && tabs.find((tab) => (tab.url || '').includes(roomId))) ||
      (webRid && tabs.find((tab) => (tab.url || '').includes(`/${webRid}`))) ||
      (inputId && tabs.find((tab) => (tab.url || '').includes(`/${inputId}`))) ||
      tabs.find((tab) => tab.url === roomUrl);
    if (existing?.id) {
      await chrome.tabs.update(existing.id, { active: true });
      try {
        await chrome.tabs.sendMessage(existing.id, { type: 'dy-ping' });
        return '已在浏览器中打开';
      } catch {
        await chrome.tabs.reload(existing.id);
        return '已聚焦并刷新直播间标签页';
      }
    }
    await chrome.tabs.create({ url: roomUrl, active: true });
    return '已新开直播间标签页';
  } catch {
    return '请手动打开直播间页面';
  }
}

/**
 * 一键链接直播间：解析真实房间号 → 发送给软件更新绑定 → 聚焦/打开直播间标签页。
 * query 留空时自动取当前浏览器里的直播间标签页地址。
 */
export async function bindRoom(query, options = {}) {
  // openTab=false 时只绑定、不抢焦点：弹窗里要先让用户看到「链接成功」再开标签页
  const openTab = options.openTab !== false;
  if (!String(query || '').trim()) {
    query = await currentLiveTabUrl();
    if (!query) {
      return { ok: false, error: '请先在浏览器里打开抖音直播间页面，或在输入框粘贴链接' };
    }
  }
  const resolved = await resolveRoom(query);
  if (!resolved.ok) return resolved;
  // 绑定用短号 web_rid（浏览器可打开的地址）；软件保留短号并用 roomId 跟踪当前场次
  const webRid = resolved.webRid || resolved.roomId;
  const roomUrl = `https://live.douyin.com/${webRid}`;
  try {
    await request('/v1/bind', {
      method: 'POST',
      body: JSON.stringify({
        roomUrl,
        roomId: resolved.roomId,
        pageUrl: String(query || ''),
      }),
    });
  } catch (error) {
    return {
      ok: false,
      roomId: resolved.roomId,
      webRid,
      error: `已解析出真实房间号 ${resolved.roomId}，但发送给软件失败：${error.message}`,
    };
  }
  if (!openTab) {
    return {
      ok: true,
      roomId: resolved.roomId,
      webRid,
      roomUrl,
      source: resolved.source,
      tabState: '点开后即可接收弹幕',
    };
  }
  const tabState = await focusOrOpenLiveTab({
    roomUrl,
    webRid,
    roomId: resolved.roomId,
    query,
  });
  return { ok: true, roomId: resolved.roomId, webRid, roomUrl, source: resolved.source, tabState };
}
