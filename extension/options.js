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

void load();
