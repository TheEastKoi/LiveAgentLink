const address = document.querySelector('#address');
const token = document.querySelector('#token');
const status = document.querySelector('#status');

async function load() {
  const data = await chrome.storage.local.get('liveAgentLink.bridge');
  const value = data['liveAgentLink.bridge'] || {};
  address.value = value.address || 'http://127.0.0.1:8765';
  token.value = value.token || '';
}

document.querySelector('#save').addEventListener('click', async () => {
  await chrome.storage.local.set({
    'liveAgentLink.bridge': { address: address.value.trim().replace(/\/+$/, ''), token: token.value.trim() },
  });
  status.textContent = '已保存。请刷新已打开的抖音直播间。';
});

document.querySelector('#test').addEventListener('click', async () => {
  status.textContent = '正在测试…';
  try {
    const response = await fetch(`${address.value.trim().replace(/\/+$/, '')}/v1/health`);
    const data = await response.json();
    status.textContent = response.ok ? `连接成功：${data.name} ${data.version}` : '连接失败';
  } catch (error) {
    status.textContent = `连接失败：${error.message}`;
  }
});

const roomQuery = document.querySelector('#roomQuery');
const roomResult = document.querySelector('#roomResult');

// 打开弹窗时自动带出浏览器里正在看的直播间标签页地址
chrome.tabs.query({ url: 'https://live.douyin.com/*' }).then((tabs) => {
  if (!tabs.length || roomQuery.value.trim()) return;
  const tab = tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  if (tab?.url) roomQuery.value = tab.url;
});

document.querySelector('#bind').addEventListener('click', async () => {
  const query = roomQuery.value.trim();
  roomResult.style.display = 'block';
  roomResult.textContent = query ? '正在解析直播间并发送给软件…' : '正在取当前直播间标签页…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'lal-bind-room', query });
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
  } catch (error) {
    roomResult.textContent = `链接失败：${error.message}`;
  }
});

document.querySelector('#resolve').addEventListener('click', async () => {
  const query = roomQuery.value.trim();
  if (!query) {
    roomResult.style.display = 'block';
    roomResult.innerHTML = '请先输入直播间地址或房间号';
    return;
  }
  roomResult.style.display = 'block';
  roomResult.textContent = '正在查询…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'lal-resolve-room', query });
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
