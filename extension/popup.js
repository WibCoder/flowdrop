'use strict';

const BUILTIN_HOSTS = [
  'www.flowmusic.app',
  'flowmusic.app',
  'flowmusic.google',
  'flow.google.com',
  'labs.google'
];

let activeTab = null;
let currentOriginPattern = null;

const elTabUrl = document.getElementById('tabUrl');
const elTabStatus = document.getElementById('tabStatus');
const btnToggle = document.getElementById('btnToggle');
const btnAddOrigin = document.getElementById('btnAddOrigin');
const btnInjectOnce = document.getElementById('btnInjectOnce');
const elCustomList = document.getElementById('customOriginsList');
const btnClearHistory = document.getElementById('btnClearHistory');
const elMsg = document.getElementById('msg');

function setMsg(text, isError = false) {
  elMsg.textContent = text;
  elMsg.style.color = isError ? '#f87171' : '#38bdf8';
}

async function queryTabStatus(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'GET_PAGE_STATUS' });
    return res && res.ok ? res : null;
  } catch (_) {
    return null;
  }
}

async function renderCustomOrigins() {
  const res = await chrome.runtime.sendMessage({ type: 'LIST_CUSTOM_ORIGINS' });
  const origins = (res && res.ok && res.origins) ? res.origins : [];
  elCustomList.innerHTML = '';

  if (!origins.length) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.textContent = '暂无（当前仅使用内置官方域名）';
    elCustomList.appendChild(empty);
    return;
  }

  for (const pattern of origins) {
    const row = document.createElement('div');
    row.className = 'origin-item';

    const span = document.createElement('span');
    span.textContent = pattern;

    const del = document.createElement('button');
    del.className = 'del-btn';
    del.textContent = '移除';
    del.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'UNREGISTER_CUSTOM_ORIGIN', originPattern: pattern });
      setMsg(`已移除 ${pattern}`);
      renderCustomOrigins();
    });

    row.appendChild(span);
    row.appendChild(del);
    elCustomList.appendChild(row);
  }
}

async function init() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tabs[0] || null;

  if (!activeTab || !activeTab.url || !/^https?:\/\//i.test(activeTab.url)) {
    elTabUrl.textContent = (activeTab && activeTab.url) || '不可用页面';
    elTabStatus.textContent = '当前不是普通网页，无法注入';
    elTabStatus.className = 'status warn';
    btnToggle.disabled = true;
    btnAddOrigin.disabled = true;
    btnInjectOnce.disabled = true;
    renderCustomOrigins();
    return;
  }

  const u = new URL(activeTab.url);
  elTabUrl.textContent = `${u.origin}${u.pathname}`;
  currentOriginPattern = u.protocol === 'https:' ? `${u.origin}/*` : null;

  const isBuiltin = BUILTIN_HOSTS.includes(u.hostname.toLowerCase());
  const status = await queryTabStatus(activeTab.id);

  if (status) {
    const label =
      status.site === 'flow-music' ? 'Flow Music' :
      status.site === 'google-flow' ? 'Google Flow' : '通用模式';
    elTabStatus.textContent = `已就绪 · ${label}（已识别 ${status.count} 项）`;
    elTabStatus.className = 'status';
    btnToggle.disabled = false;
  } else if (isBuiltin) {
    elTabStatus.textContent = '内置域名已匹配（若页面刚打开，请稍候或点下方手动启动）';
    elTabStatus.className = 'status warn';
  } else {
    elTabStatus.textContent = '未在默认域名列表（可一键在当前域名启用）';
    elTabStatus.className = 'status warn';
  }

  if (!currentOriginPattern) {
    btnAddOrigin.disabled = true;
  } else if (isBuiltin) {
    btnAddOrigin.textContent = '当前已是内置支持域名';
    btnAddOrigin.disabled = true;
  }

  await renderCustomOrigins();
}

btnToggle.addEventListener('click', async () => {
  if (!activeTab) return;
  try {
    await chrome.tabs.sendMessage(activeTab.id, { type: 'TOGGLE_PANEL' });
    window.close();
  } catch (_) {
    // Content script wasn't injected yet: inject now via activeTab
    const res = await chrome.runtime.sendMessage({ type: 'INJECT_INTO_TAB', tabId: activeTab.id });
    if (res && res.ok) {
      setTimeout(() => {
        chrome.tabs.sendMessage(activeTab.id, { type: 'TOGGLE_PANEL' }).catch(() => {});
        window.close();
      }, 300);
    } else {
      setMsg('注入失败：' + ((res && res.error) || '请刷新页面后重试'), true);
    }
  }
});

btnAddOrigin.addEventListener('click', async () => {
  if (!activeTab || !currentOriginPattern) return;
  try {
    const granted = await chrome.permissions.request({
      origins: [currentOriginPattern]
    });
    if (!granted) {
      setMsg('未授予该域名权限，已取消', true);
      return;
    }
    const res = await chrome.runtime.sendMessage({
      type: 'REGISTER_CUSTOM_ORIGIN',
      originPattern: currentOriginPattern,
      tabId: activeTab.id
    });
    if (res && res.ok) {
      setMsg(`已永久启用：${currentOriginPattern}`);
      await renderCustomOrigins();
      setTimeout(async () => {
        await chrome.tabs.sendMessage(activeTab.id, { type: 'TOGGLE_PANEL' }).catch(() => {});
      }, 300);
    } else {
      setMsg('注册失败：' + ((res && res.error) || '未知错误'), true);
    }
  } catch (err) {
    setMsg('权限申请出错：' + String(err && err.message ? err.message : err), true);
  }
});

btnInjectOnce.addEventListener('click', async () => {
  if (!activeTab) return;
  const res = await chrome.runtime.sendMessage({ type: 'INJECT_INTO_TAB', tabId: activeTab.id });
  if (res && res.ok) {
    setMsg('已临时启动浮窗面板');
    setTimeout(() => {
      chrome.tabs.sendMessage(activeTab.id, { type: 'TOGGLE_PANEL' }).catch(() => {});
      window.close();
    }, 250);
  } else {
    setMsg('启动失败：' + ((res && res.error) || '未知错误'), true);
  }
});

btnClearHistory.addEventListener('click', async () => {
  await chrome.storage.local.remove(['fbd_downloaded_ids_v1', 'fbd_content_hashes_v1']);
  setMsg('已清除下载标记与内容去重指纹，点击面板「扫描」即可重置');
});

init();
