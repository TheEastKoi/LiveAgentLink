import { bindRoom, resolveRoom, focusOrOpenLiveTab } from './binding.js';

const address = document.querySelector('#address');
const token = document.querySelector('#token');
const status = document.querySelector('#status');
const bridgeConfig = document.querySelector('#bridgeConfig');

async function testHealth(parsed) {
  const headers = {};
  if (parsed.token) headers['x-live-agent-token'] = parsed.token;
  try {
    const response = await fetch(`${parsed.address}/v1/health`, {
      headers,
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(3000) : undefined,
    });
    const data = await response.json();
    if (!response.ok) {
      status.style.color = '#d9534f';
      status.style.background = '#fef2f2';
      status.textContent = '❌ 连接失败，请检查软件是否已启动';
      if (bridgeConfig) bridgeConfig.open = true;
      return false;
    }
    if (data.authorized === false) {
      status.style.color = '#b45309';
      status.style.background = '#fffbeb';
      status.textContent = parsed.token
        ? '⚠️ 访问令牌不匹配，请从软件点击「复制地址与令牌」后粘贴到下方'
        : '⚠️ 尚未填写访问令牌，请从软件「复制地址与令牌」后直接粘贴到下方';
      if (bridgeConfig) bridgeConfig.open = true;
      return false;
    }
    status.style.color = '#15803d';
    status.style.background = '#f0fdf4';
    const boundNote = data.boundRoom ? `（已绑 ${data.boundRoom}）` : '';
    status.textContent = `✅ 已连接 ${data.name} ${data.version}${boundNote}`;
    if (bridgeConfig) bridgeConfig.open = false;
    return true;
  } catch (error) {
    status.style.color = '#d9534f';
    status.style.background = '#fef2f2';
    status.textContent = `❌ 未连接到 LiveAgentLink，请先启动桌面端软件（${error.message}）`;
    if (bridgeConfig) bridgeConfig.open = true;
    return false;
  }
}

async function load() {
  const data = await chrome.storage.local.get(['liveAgentLink.bridge', 'liveAgentLink.diag']);
  const value = data['liveAgentLink.bridge'] || {};
  address.value = value.address || 'http://127.0.0.1:8765';
  token.value = value.token || '';
  const ok = await testHealth({
    address: address.value.replace(/\/+$/, ''),
    token: token.value.trim(),
  });
  const diag = data['liveAgentLink.diag'];
  if (ok && diag?.lastForwardOkAt && Date.now() - diag.lastForwardOkAt < 120000) {
    const t = new Date(diag.lastForwardOkAt).toLocaleTimeString('zh-CN', { hour12: false });
    status.textContent += ` · 最近已正常同步弹幕 (${t})`;
  } else if (ok && diag?.lastForwardError) {
    status.textContent += ` · 最近转发提示：${diag.lastForwardError}`;
  }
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

async function saveAndVerify(reloadHint = false) {
  const parsed = extractBridge(address.value, token.value);
  await chrome.storage.local.set({ 'liveAgentLink.bridge': parsed });
  address.value = parsed.address;
  token.value = parsed.token;
  if (parsed.token.length < 32) {
    status.style.color = '#b45309';
    status.style.background = '#fffbeb';
    status.textContent = '⚠️ 未识别出 32 位以上令牌，请确认粘贴完整';
    return;
  }
  const ok = await testHealth(parsed);
  if (ok && reloadHint) {
    status.textContent += '（设置已自动保存）';
  }
}

for (const inputEl of [address, token]) {
  inputEl.addEventListener('paste', () => {
    setTimeout(() => {
      void saveAndVerify(true);
    }, 30);
  });
  inputEl.addEventListener('change', () => {
    void saveAndVerify(true);
  });
}

document.querySelector('#save').addEventListener('click', () => {
  void saveAndVerify(true);
});

document.querySelector('#test').addEventListener('click', async () => {
  status.style.color = '#73809a';
  status.style.background = '#eef2ff';
  status.textContent = '正在测试…';
  const parsed = extractBridge(address.value, token.value);
  await testHealth(parsed);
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
    // 交给 background 执行切页/唤醒，即使弹窗立刻关闭也不会丢失定时器
    chrome.runtime
      .sendMessage({
        type: 'lal-focus-tab',
        roomUrl: result.roomUrl,
        webRid: result.webRid,
        roomId: result.roomId,
        query,
        delayMs: 1200,
      })
      .catch(() => focusOrOpenLiveTab({
        roomUrl: result.roomUrl,
        webRid: result.webRid,
        roomId: result.roomId,
        query,
      }));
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
