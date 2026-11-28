import { bindRoom, resolveRoom } from './binding.js';

const address = document.querySelector('#address');
const token = document.querySelector('#token');
const status = document.querySelector('#status');

async function load() {
  const data = await chrome.storage.local.get('liveAgentLink.bridge');
  const value = data['liveAgentLink.bridge'] || {};
  address.value = value.address || 'http://127.0.0.1:8765';
  token.value = value.token || '';
}

/** 从任意粘贴内容中提取桥接地址和令牌：支持「地址：xxx 令牌：yyy」整段粘贴进任一栏 */
function extractBridge(addressText, tokenText) {
  const addr = (addressText || '').trim();
  const tok = (tokenText || '').trim();
  const combined = `${addr}\n${tok}`;
  // 地址：优先取地址栏里已有的 URL；否则从整段内容里抓第一个 http(s) 链接
  const urlMatch = addr.match(/https?:\/\/[^\s，,；;]+/) || combined.match(/https?:\/\/[^\s，,；;]+/);
  const address = (urlMatch ? urlMatch[0] : addr).replace(/\/+$/, '');
  // 令牌：抓第一段连续的 32~64 位十六进制（整段文字里也能准确定位令牌本体）
  const tokenMatch = combined.match(/[0-9a-fA-F]{32,64}/);
  const token = tokenMatch ? tokenMatch[0] : tok.replace(/[^0-9a-fA-F]/g, '');
  return { address, token };
}

document.querySelector('#save').addEventListener('click', async () => {
  const parsed = extractBridge(address.value, token.value);
  await chrome.storage.local.set({ 'liveAgentLink.bridge': parsed });
  address.value = parsed.address;
  token.value = parsed.token;
  status.textContent = parsed.token.length >= 32
    ? '已保存。请刷新已打开的抖音直播间。'
    : '已保存，但没识别出 32 位以上的令牌，请检查令牌是否粘贴完整。';
});

document.querySelector('#test').addEventListener('click', async () => {
  status.textContent = '正在测试…';
  try {
    const headers = {};
    const tok = (token.value || '').trim();
    if (tok) headers['x-live-agent-token'] = tok;
    const response = await fetch(`${address.value.trim().replace(/\/+$/, '')}/v1/health`, { headers });
    const data = await response.json();
    status.textContent = response.ok ? `连接成功：${data.name} ${data.version}` : '连接失败';
  } catch (error) {
    status.textContent = `连接失败：${error.message}`;
  }
});

const roomQuery = document.querySelector('#roomQuery');
const roomResult = document.querySelector('#roomResult');

/** 扩展被重载后，旧弹窗与后台的消息通道会断掉，这些是典型报错。 */
function orphanHint(error) {
  const text = String(error?.message || error || '');
  if (/Receiving end does not exist|Could not establish connection|message port closed|Extension context invalidated/i.test(text)) {
    return '扩展刚刚被重新加载，请到 chrome://extensions 里点一次「刷新」，再重新打开这个弹窗';
  }
  return text;
}

/** 解析直播间：直接在本页执行（只用到 fetch），失败再退回后台消息。 */
async function resolveRoomHere(query) {
  try {
    return await resolveRoom(query);
  } catch (error) {
    try {
      return await chrome.runtime.sendMessage({ type: 'lal-resolve-room', query });
    } catch {
      return { ok: false, error: orphanHint(error) };
    }
  }
}

/** 一键绑定：同样直接在本页执行（fetch + chrome.tabs），不再依赖后台在线。 */
async function bindRoomHere(query) {
  try {
    return await bindRoom(query, { openTab: false });
  } catch (error) {
    try {
      return await chrome.runtime.sendMessage({ type: 'lal-bind-room', query });
    } catch {
      return { ok: false, error: orphanHint(error) };
    }
  }
}

// 打开弹窗时自动带出浏览器里正在看的直播间标签页地址
chrome.tabs.query({ url: 'https://live.douyin.com/*' }).then((tabs) => {
  if (!tabs.length || roomQuery.value.trim()) return;
  const tab = tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  if (tab?.url) roomQuery.value = tab.url;
});

document.querySelector('#bind').addEventListener('click', async () => {
  const query = roomQuery.value.trim();
  roomResult.onclick = null;
  roomResult.style.display = 'block';
  roomResult.textContent = query ? '正在解析直播间并发送给软件…' : '正在取当前直播间标签页…';
  try {
    const result = await bindRoomHere(query);
    if (!result?.ok) {
      roomResult.textContent = `链接失败：${result?.error || '未知错误'}`;
      return;
    }
    const realNote =
      result.webRid && result.webRid !== result.roomId ? `真实房间号 ${result.roomId}，` : '';
    roomResult.innerHTML =
      `<span style="color:#1a9e63">链接成功：软件绑定已更新为</span><br>` +
      `<span class="rid">${result.webRid || result.roomId}</span><br>` +
      `<span style="color:#8993a8;font-size:11px">${realNote}${result.tabState || ''}，弹幕即将流入软件</span>`;
    // 先检查是否已存在该直播间标签页，存在则聚焦而不重复打开新页签
    window.setTimeout(async () => {
      try {
        const existing = await chrome.tabs.query({ url: 'https://live.douyin.com/*' });
        const targetId = result.webRid || result.roomId;
        const match = existing.find((tab) => tab.url && (tab.url === result.roomUrl || (targetId && tab.url.includes(targetId))));
        if (match?.id) {
          await chrome.tabs.update(match.id, { active: true });
          return;
        }
      } catch {
        // 查询标签页失败时回落打开新标签页
      }
      void chrome.tabs.create({ url: result.roomUrl, active: true });
    }, 1600);
  } catch (error) {
    roomResult.textContent = `链接失败：${orphanHint(error)}`;
  }
});

document.querySelector('#resolve').addEventListener('click', async () => {
  roomResult.onclick = null;
  const query = roomQuery.value.trim();
  if (!query) {
    roomResult.style.display = 'block';
    roomResult.innerHTML = '请先输入直播间地址或房间号';
    return;
  }
  roomResult.style.display = 'block';
  roomResult.textContent = '正在查询…';
  try {
    const result = await resolveRoomHere(query);
    if (!result?.ok) {
      roomResult.textContent = `获取失败：${result?.error || '未知错误'}`;
      return;
    }
    roomResult.innerHTML =
      `真实房间号：<span class="rid">${result.roomId}</span><br>` +
      `<span style="color:#8993a8;font-size:11px">${result.source || ''}，点我复制</span>`;
    roomResult.onclick = async () => {
      try {
        await navigator.clipboard.writeText(result.roomId);
        roomResult.querySelector('span[style]').textContent = '已复制，去应用里绑定吧';
      } catch {
        window.prompt('复制真实房间号：', result.roomId);
      }
    };
  } catch (error) {
    roomResult.textContent = `获取失败：${error.message}`;
  }
});

void load();
