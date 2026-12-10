(() => {
  'use strict';

  if (window.__FLOW_BATCH_DL_LOADED__) {
    // Re-injected manually from popup: make sure panel is visible and rescanned
    window.dispatchEvent(new CustomEvent('__fbd_show_panel__'));
    return;
  }
  window.__FLOW_BATCH_DL_LOADED__ = true;

  const STORAGE_HISTORY_KEY = 'fbd_downloaded_ids_v1';
  const STORAGE_HASHES_KEY = 'fbd_content_hashes_v1';
  const STORAGE_PROJECT_MAP_KEY = 'fbd_project_bindings_v1';
  const STORAGE_LAST_PROJECT_KEY = 'fbd_last_project_v1';
  const IDB_NAME = 'flowdrop_fs_handles_v1';
  const IDB_STORE = 'handles';
  const EXT_VERSION = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '2.0.0';

  const state = {
    site: 'unknown', // 'flow-music' | 'google-flow' | 'generic'
    open: false,
    dockSide: 'right', // 'right' | 'left'
    tempDodgeSide: null, // temporarily opposite side while downloading an occluded card
    items: [], // { id, key, title, subtitle, songId?, el?, status, error?, checked }
    running: false,
    stopRequested: false,
    filterText: '',
    projectFolder: '', // custom project folder bound to current page/session/project
    lastProjectFolder: '',
    projectBindings: {}, // pageKey -> projectFolder
    customDirHandle: null, // FileSystemDirectoryHandle for direct disk writes
    lastDirHandle: null, // Most recently picked handle on this origin
    hookReady: false,
    settings: {
      useSubfolder: true,
      flowMusicSubfolder: 'FlowMusic',
      googleFlowSubfolder: 'GoogleFlow',
      flowMusicFormat: 'wav',
      googleFlowQuality: '720p',
      googleFlowAudioMode: 'mp4_and_wav', // 'mp4_and_wav' | 'wav_only' | 'mp4_only'
      trimSilence: false,
      skipDuplicates: true,
      delayMs: 1800
    },
    downloadedKeys: new Set(),
    contentHashes: {}, // sha256Hex -> { filename, size, site, savedAt }
    lastUrl: location.href,
    logText: '就绪：点击「扫描」或直接勾选后一键下载',
    pendingDownloadWaiter: null,
    pendingBlobCapture: null,
    pendingMainFetches: new Map(),
    activeItem: null,
    contextInvalidated: false,
    batch: { total: 0, completed: 0, ok: 0, skipped: 0, fail: 0 }
  };

  let uidCounter = 1;
  const elUidMap = new WeakMap();
  function getElUid(el) {
    if (!el) return 0;
    let id = elUidMap.get(el);
    if (!id) {
      id = uidCounter++;
      elUidMap.set(el, id);
    }
    return id;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function sanitizeFilename(name, fallback = 'item') {
    const cleaned = String(name || '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '');
    return (cleaned || fallback).slice(0, 100);
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  let lastHoveredChain = [];

  function dispatchPointerHover(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = rect.left + Math.max(4, rect.width / 2);
    const y = rect.top + Math.max(4, rect.height / 2);
    const base = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
    const pBase = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    try { el.dispatchEvent(new PointerEvent('pointerenter', { ...pBase, bubbles: false })); } catch (_) {}
    try { el.dispatchEvent(new PointerEvent('pointerover', pBase)); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mouseenter', { ...base, bubbles: false })); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mouseover', base)); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mousemove', base)); } catch (_) {}
    try { el.dispatchEvent(new PointerEvent('pointermove', pBase)); } catch (_) {}
  }

  function clearPreviousHover() {
    if (!lastHoveredChain.length) return;
    for (const el of lastHoveredChain) {
      if (!el || !el.isConnected) continue;
      const base = { bubbles: false, cancelable: false, view: window, clientX: 0, clientY: 0 };
      const pBase = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
      try { el.dispatchEvent(new PointerEvent('pointerout', { ...pBase, bubbles: true })); } catch (_) {}
      try { el.dispatchEvent(new MouseEvent('mouseout', { ...base, bubbles: true })); } catch (_) {}
      try { el.dispatchEvent(new PointerEvent('pointerleave', pBase)); } catch (_) {}
      try { el.dispatchEvent(new MouseEvent('mouseleave', base)); } catch (_) {}
    }
    lastHoveredChain = [];
  }

  function getHitElementIgnoringPanel(x, y) {
    if (typeof document.elementsFromPoint === 'function') {
      const stack = document.elementsFromPoint(x, y) || [];
      for (const node of stack) {
        if (node && node.nodeType === 1 && !node.closest('#flow-batch-dl-root')) {
          return node;
        }
      }
    }
    const single = document.elementFromPoint(x, y);
    if (single && !single.closest('#flow-batch-dl-root')) return single;
    return null;
  }

  function applyPanelDockSide() {
    const host = document.getElementById('flow-batch-dl-root');
    if (!host) return;
    const side = state.tempDodgeSide || state.dockSide || 'right';
    if (side === 'left') {
      host.style.left = '18px';
      host.style.right = 'auto';
    } else {
      host.style.right = '18px';
      host.style.left = 'auto';
    }
  }

  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  async function dodgePanelIfOccluding(card) {
    const host = document.getElementById('flow-batch-dl-root');
    if (!host || !card || !card.isConnected) return;
    const pRect = host.getBoundingClientRect();
    const cRect = card.getBoundingClientRect();
    if (pRect.width > 0 && cRect.width > 0 && rectsOverlap(pRect, cRect)) {
      const curSide = state.tempDodgeSide || state.dockSide || 'right';
      state.tempDodgeSide = curSide === 'right' ? 'left' : 'right';
      applyPanelDockSide();
      await sleep(160);
    }
  }

  // Emulate real Chromium HitTest hover: fires non-bubbling pointerenter/mouseenter
  // across the full elementFromPoint -> target -> parent ancestor chain (up to 4 levels)
  // AND key inner elements so Angular/React listeners on wrappers always fire.
  function deepHover(el, ancestorLevels = 3) {
    if (!el || !el.isConnected) return;
    const rect = el.getBoundingClientRect();
    const x = rect.left + Math.max(4, rect.width / 2);
    const y = rect.top + Math.max(4, rect.height / 2);
    const base = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
    const pBase = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };

    const hitEl = getHitElementIgnoringPanel(x, y);
    const innerVisual = el.querySelector('img, video, [aria-label*="缩略图"], [aria-label*="视频"], [aria-label*="thumbnail" i]');
    const deepest = (hitEl && (el.contains(hitEl) || hitEl.contains(el))) ? hitEl : (innerVisual || el);

    const chain = [];
    const seen = new Set();
    const pushUnique = (node) => {
      if (node && node.nodeType === 1 && !seen.has(node) && !node.closest('#flow-batch-dl-root')) {
        seen.add(node);
        chain.push(node);
      }
    };

    // Walk up from deepest hit element through el and up to `ancestorLevels` above el
    let cur = deepest;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      pushUnique(cur);
      if (cur === el) break;
      cur = cur.parentElement;
    }
    pushUnique(el);
    let anc = el.parentElement;
    for (let i = 0; i < ancestorLevels && anc && anc !== document.body; i++) {
      pushUnique(anc);
      anc = anc.parentElement;
    }
    // Also include immediate visual children (img/video/wrappers)
    const innerNodes = Array.from(el.querySelectorAll('img, video, div, span, a, button')).slice(0, 12);
    for (const child of innerNodes) pushUnique(child);

    // Fire bubbling over/move on deepest hit target
    try { deepest.dispatchEvent(new PointerEvent('pointerover', pBase)); } catch (_) {}
    try { deepest.dispatchEvent(new MouseEvent('mouseover', base)); } catch (_) {}
    try { deepest.dispatchEvent(new PointerEvent('pointermove', pBase)); } catch (_) {}
    try { deepest.dispatchEvent(new MouseEvent('mousemove', base)); } catch (_) {}

    // Fire non-bubbling enter on every node in the chain
    for (const node of chain) {
      try { node.dispatchEvent(new PointerEvent('pointerenter', { ...pBase, bubbles: false })); } catch (_) {}
      try { node.dispatchEvent(new MouseEvent('mouseenter', { ...base, bubbles: false })); } catch (_) {}
    }

    lastHoveredChain = chain;
  }

  function findMoreOptionsNearCard(card) {
    if (!card || !card.isConnected) return null;
    const isMoreBtn = (b) =>
      /更多选项|More options|more_vert/i.test(
        (b.getAttribute('aria-label') || '') + ' ' + (b.innerText || b.textContent || '')
      );
    const searchRoots = [card];
    // Only include parentElement if it does NOT contain sibling [role="group"] cards (avoid stealing #1's button for #2!)
    if (card.parentElement && card.parentElement.querySelectorAll('[role="group"]').length <= 1) {
      searchRoots.push(card.parentElement);
    }
    for (const root of searchRoots) {
      const btns = Array.from(root.querySelectorAll('button')).filter((b) => !b.closest('#flow-batch-dl-root'));
      const exact = btns.find(isMoreBtn);
      if (exact) return exact;
      const popupBtn = btns.find((b) => b.getAttribute('aria-haspopup') === 'menu');
      if (popupBtn) return popupBtn;
    }
    return null;
  }

  async function openMenuByContextMenu(card) {
    if (!card || !card.isConnected) return [];
    const rect = card.getBoundingClientRect();
    const x = rect.left + Math.max(8, rect.width / 2);
    const y = rect.top + Math.max(8, rect.height / 2);
    const hit = getHitElementIgnoringPanel(x, y) || card;
    const target = card.contains(hit) ? hit : (card.querySelector('img, video') || card);
    const ev = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, view: window,
      button: 2, buttons: 2, clientX: x, clientY: y
    });
    try { target.dispatchEvent(ev); } catch (_) {}
    const items = await waitFor(() => {
      const list = getVisibleMenuItems();
      return list.length > 0 ? list : null;
    }, 800, 80);
    return items || [];
  }

  function dispatchRealClick(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = rect.left + Math.max(2, rect.width / 2);
    const y = rect.top + Math.max(2, rect.height / 2);
    const base = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: 1 };
    const pBase = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    try { el.dispatchEvent(new PointerEvent('pointerover', pBase)); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mouseover', base)); } catch (_) {}
    try { el.dispatchEvent(new PointerEvent('pointerdown', pBase)); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mousedown', base)); } catch (_) {}
    try { el.focus && el.focus({ preventScroll: true }); } catch (_) {}
    try { el.dispatchEvent(new PointerEvent('pointerup', { ...pBase, buttons: 0 })); } catch (_) {}
    try { el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 })); } catch (_) {}
    try { el.click(); } catch (_) {
      try { el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 })); } catch (_) {}
    }
  }

  function getVisibleMenuItems() {
    const raw = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="menu"] button, [role="menu"] [role="option"]');
    const seen = new Set();
    const out = [];
    for (const el of raw) {
      if (el.closest('#flow-batch-dl-root')) continue;
      if (seen.has(el)) continue;
      if (!isVisible(el)) continue;
      seen.add(el);
      out.push(el);
    }
    return out;
  }

  function getMenuItemLabel(el) {
    if (!el) return '';
    const inner = (el.innerText || '').replace(/\s+/g, ' ').trim();
    const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return inner || aria || text;
  }

  function matchesDownloadMenuItem(el) {
    const inner = (el.innerText || '').replace(/\s+/g, ' ').trim();
    const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (/^(下载|Download)$/i.test(inner) || /^(下载|Download)$/i.test(aria)) return true;
    // Handle Material Symbols ligature text inside menuitem (e.g. "download 下载 chevron_right")
    if (/(下载|Download)/i.test(inner) && inner.length <= 24) return true;
    if (/(下载|Download)/i.test(text) && text.length <= 40 && !/YouTube|举报|回收站|report|trash/i.test(text)) return true;
    return false;
  }

  async function openMenuFromButton(btn) {
    if (!btn || !btn.isConnected) return [];
    const rect = btn.getBoundingClientRect();
    const x = rect.left + Math.max(2, rect.width / 2);
    const y = rect.top + Math.max(2, rect.height / 2);
    const pBase = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };

    // Strategy 1: Clean single click() (avoids Radix pointerdown + click double-toggle!)
    try { btn.click(); } catch (_) {}
    let items = await waitFor(() => {
      const list = getVisibleMenuItems();
      return list.length > 0 ? list : null;
    }, 650, 80);
    if (items) return items;

    // Strategy 2: Radix-compliant pointerdown only (do NOT follow with .click())
    try { btn.dispatchEvent(new PointerEvent('pointerdown', pBase)); } catch (_) {}
    try { btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: 1 })); } catch (_) {}
    try { btn.dispatchEvent(new PointerEvent('pointerup', { ...pBase, buttons: 0 })); } catch (_) {}
    try { btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: 0 })); } catch (_) {}
    items = await waitFor(() => {
      const list = getVisibleMenuItems();
      return list.length > 0 ? list : null;
    }, 650, 80);
    if (items) return items;

    // Strategy 3: Keyboard focus + Enter / Space (works reliably across Angular Material & Radix)
    try { btn.focus({ preventScroll: true }); } catch (_) {}
    pressKey(btn, 'Enter');
    items = await waitFor(() => {
      const list = getVisibleMenuItems();
      return list.length > 0 ? list : null;
    }, 600, 80);
    if (items) return items;

    pressKey(btn, ' ');
    items = await waitFor(() => {
      const list = getVisibleMenuItems();
      return list.length > 0 ? list : null;
    }, 600, 80);
    return items || [];
  }

  async function closeOpenMenus() {
    if (getVisibleMenuItems().length === 0) return;
    pressKey(document.activeElement || document.body, 'Escape');
    await sleep(180);
    if (getVisibleMenuItems().length > 0) {
      try {
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 2, clientY: 2, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 2, clientY: 2, button: 0 }));
        document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 2, clientY: 2, button: 0 }));
      } catch (_) {}
      await sleep(150);
    }
  }

  function pressKey(target, key) {
    const el = target || document.activeElement || document.body;
    const opts = { key, code: key, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
  }

  async function waitFor(fn, timeoutMs = 4000, intervalMs = 120) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = fn();
      if (res) return res;
      await sleep(intervalMs);
    }
    return null;
  }

  // ---- Persistence ----
  async function loadPersisted() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      if (res && res.ok && res.settings) {
        state.settings = Object.assign({}, state.settings, res.settings);
      }
    } catch (_) {}
    try {
      const data = await chrome.storage.local.get([
        STORAGE_HISTORY_KEY,
        STORAGE_HASHES_KEY,
        STORAGE_PROJECT_MAP_KEY,
        STORAGE_LAST_PROJECT_KEY
      ]);
      const arr = data[STORAGE_HISTORY_KEY];
      if (Array.isArray(arr)) {
        state.downloadedKeys = new Set(arr);
      }
      if (data[STORAGE_HASHES_KEY] && typeof data[STORAGE_HASHES_KEY] === 'object') {
        state.contentHashes = data[STORAGE_HASHES_KEY];
      }
      if (data[STORAGE_PROJECT_MAP_KEY] && typeof data[STORAGE_PROJECT_MAP_KEY] === 'object') {
        state.projectBindings = data[STORAGE_PROJECT_MAP_KEY];
      }
      if (typeof data[STORAGE_LAST_PROJECT_KEY] === 'string') {
        state.lastProjectFolder = data[STORAGE_LAST_PROJECT_KEY];
      }
    } catch (_) {}
  }

  function getPageBindingKey() {
    const p = location.pathname;
    const fmSession = p.match(/\/session\/([0-9a-f-]+)/i);
    if (fmSession) return `fm:session:${fmSession[1]}`;
    const fmSong = p.match(/\/song\/([0-9a-f-]+)/i);
    if (fmSong) return `fm:song:${fmSong[1]}`;
    const gfProj = p.match(/\/project\/([0-9a-f-]+)/i);
    if (gfProj) return `gf:project:${gfProj[1]}`;
    return `url:${location.origin}${p}`;
  }

  function syncProjectFolderForCurrentPage() {
    const key = getPageBindingKey();
    state.projectFolder = state.projectBindings[key] || '';
  }

  async function setProjectFolderForCurrentPage(val) {
    const cleaned = String(val || '').trim();
    state.projectFolder = cleaned;
    const key = getPageBindingKey();
    if (cleaned) {
      state.projectBindings[key] = cleaned;
      state.lastProjectFolder = cleaned;
    } else {
      delete state.projectBindings[key];
    }
    try {
      await chrome.storage.local.set({
        [STORAGE_PROJECT_MAP_KEY]: state.projectBindings,
        [STORAGE_LAST_PROJECT_KEY]: state.lastProjectFolder
      });
    } catch (_) {}
  }

  function getFlowMusicSessionName() {
    const banner = document.querySelector('main header, main [role="banner"]');
    if (banner) {
      for (const child of Array.from(banner.children)) {
        if (child.tagName === 'BUTTON' || child.querySelector('button')) continue;
        const txt = (child.textContent || '').trim();
        if (txt && txt.length <= 80) return sanitizeFilename(txt, '');
      }
    }
    const h = document.querySelector('main h1, main h2');
    if (h && h.textContent.trim()) {
      const txt = h.textContent.trim();
      if (!/^welcome to the studio$/i.test(txt)) return sanitizeFilename(txt, '');
    }
    const fmSession = location.pathname.match(/\/session\/([0-9a-f-]{8})/i);
    if (fmSession) return `session_${fmSession[1]}`;
    if (/\/library\/my-songs/i.test(location.pathname)) return 'my-songs';
    return '';
  }

  function resolveTargetSubfolder(siteOverride) {
    if (!state.settings.useSubfolder) return '';
    const site = siteOverride || state.site;
    const customProj = sanitizeFilename(state.projectFolder, '');

    if (site === 'flow-music') {
      if (customProj) return `${customProj}/${state.settings.flowMusicSubfolder}`;
      const autoName = getFlowMusicSessionName();
      return autoName ? `${state.settings.flowMusicSubfolder}/${autoName}` : state.settings.flowMusicSubfolder;
    }

    if (site === 'google-flow') {
      if (customProj) return `${customProj}/${state.settings.googleFlowSubfolder}`;
      const autoProj = getGoogleFlowProjectName();
      return autoProj ? `${state.settings.googleFlowSubfolder}/${autoProj}` : state.settings.googleFlowSubfolder;
    }

    return customProj ? `${customProj}/Downloads` : 'FlowDrop';
  }

  async function saveSettings(partial) {
    state.settings = Object.assign({}, state.settings, partial);
    try {
      await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: state.settings });
    } catch (_) {}
  }

  async function markDownloaded(key) {
    state.downloadedKeys.add(key);
    try {
      const arr = Array.from(state.downloadedKeys).slice(-1000);
      await chrome.storage.local.set({ [STORAGE_HISTORY_KEY]: arr });
    } catch (_) {}
  }

  // ---- Site Detection (Feature-first, resilient to URL changes) ----
  function detectSite() {
    const host = location.hostname.toLowerCase();
    const title = (document.title || '').toLowerCase();

    // 1. Flow Music strong DOM / host signals
    if (
      host.includes('flowmusic') ||
      document.querySelector('a[href*="/song/"]') ||
      document.querySelector('button[aria-label^="More options for "]') ||
      title.includes('flow music')
    ) {
      return 'flow-music';
    }

    // 2. Google Flow strong DOM / host signals
    if (
      host === 'flow.google.com' ||
      (host === 'labs.google' && location.pathname.includes('/flow')) ||
      title.includes('google flow') ||
      document.querySelector('button[aria-label="更多项目选项"], button[aria-label="More project options"]')
    ) {
      return 'google-flow';
    }

    return 'generic';
  }

  function getGoogleFlowProjectName() {
    const input = document.querySelector('input[aria-label="可编辑文本"], input[aria-label*="Project name" i], input[aria-label*="Editable" i]');
    if (input && input.value && input.value.trim()) {
      return sanitizeFilename(input.value.trim(), 'GoogleFlow');
    }
    const t = (document.title || '').replace(/^Google Flow\s*[-–—]\s*/i, '').trim();
    if (t && t.toLowerCase() !== 'google flow') return sanitizeFilename(t, 'GoogleFlow');
    return '';
  }

  // ---- Scanners ----
  function scanFlowMusic() {
    const found = [];
    const seenIds = new Set();

    // Pattern A: links to /song/<uuid>
    const links = Array.from(document.querySelectorAll('a[href*="/song/"]'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/song\/([0-9a-f-]{16,64})/i);
      if (!m) continue;
      const songId = m[1];
      if (seenIds.has(songId)) continue;
      seenIds.add(songId);

      const rawTitle = (a.textContent || a.getAttribute('aria-label') || '').trim();
      const title = rawTitle || `song_${songId.slice(0, 8)}`;

      // Find nearest card container & more-options button
      let card = a.closest('button[aria-label^="Open details for "], [role="listitem"], article, li') || a.parentElement?.parentElement;
      let moreBtn = null;
      if (card) {
        moreBtn = card.querySelector('button[aria-label^="More options"], button[aria-label*="更多选项"]');
      }
      if (!moreBtn && rawTitle) {
        moreBtn = Array.from(document.querySelectorAll('button[aria-label^="More options for "]'))
          .find((b) => (b.getAttribute('aria-label') || '').includes(rawTitle)) || null;
      }

      const key = `fm:${songId}:${state.settings.flowMusicFormat}`;
      found.push({
        id: songId,
        key,
        songId,
        title,
        subtitle: `ID: ${songId.slice(0, 8)}`,
        el: card || a,
        moreBtn,
        status: state.downloadedKeys.has(key) ? 'done' : 'idle',
        checked: !state.downloadedKeys.has(key)
      });
    }

    // Pattern B: Single song page (/song/<uuid>) when no list link matched
    const pathMatch = location.pathname.match(/\/song\/([0-9a-f-]{16,64})/i);
    if (pathMatch && !seenIds.has(pathMatch[1])) {
      const songId = pathMatch[1];
      const h1 = document.querySelector('main h1, main h2');
      const title = (h1 && h1.textContent.trim()) ||
        (document.title || '').replace(/\s+by\s+.*$/i, '').trim() ||
        `song_${songId.slice(0, 8)}`;
      const moreBtn = document.querySelector('main button[aria-label^="More options"], main button[aria-label*="更多选项"]');
      const key = `fm:${songId}:${state.settings.flowMusicFormat}`;
      found.push({
        id: songId,
        key,
        songId,
        title,
        subtitle: `当前单曲 · ${songId.slice(0, 8)}`,
        el: document.querySelector('main') || document.body,
        moreBtn,
        status: state.downloadedKeys.has(key) ? 'done' : 'idle',
        checked: !state.downloadedKeys.has(key)
      });
    }

    return found;
  }

  function scanGoogleFlow() {
    const found = [];
    const main = document.querySelector('main') || document.body;
    const groups = Array.from(main.querySelectorAll('[role="group"]'));
    const labelCounts = new Map();

    // First pass: collect valid media groups
    const mediaGroups = [];
    for (const g of groups) {
      // Skip nested groups if an ancestor group is already a media card
      if (g.parentElement && g.parentElement.closest('[role="group"]')) continue;
      const aria = (g.getAttribute('aria-label') || '').trim();
      const hasMedia = Boolean(
        g.querySelector('img, video, [aria-label*="视频"], [aria-label*="缩略图"], [aria-label*="图片"], [aria-label*="video" i], [aria-label*="thumbnail" i], [aria-label*="image" i]')
      );
      if (!hasMedia) continue;
      const rect = g.getBoundingClientRect();
      // Skip tiny icon groups
      if (rect.width > 0 && rect.width < 80 && rect.height < 80) continue;

      mediaGroups.push({ g, aria: aria || `Clip_${mediaGroups.length + 1}` });
    }

    // Count occurrences of same title (e.g. x2 takes)
    const totals = new Map();
    for (const { aria } of mediaGroups) {
      totals.set(aria, (totals.get(aria) || 0) + 1);
    }

    const projectId = (location.pathname.match(/\/project\/([0-9a-f-]+)/i) || [])[1] || 'proj';

    for (const { g, aria } of mediaGroups) {
      const idx = (labelCounts.get(aria) || 0) + 1;
      labelCounts.set(aria, idx);
      const total = totals.get(aria) || 1;
      const displayTitle = total > 1 ? `${aria} (#${idx})` : aria;
      const uid = getElUid(g);
      const key = `gf:${projectId}:${aria}#${idx}:${state.settings.googleFlowQuality}`;

      found.push({
        id: `gf_${uid}`,
        key,
        title: displayTitle,
        rawTitle: aria,
        takeIndex: idx,
        subtitle: `Google Flow · ${state.settings.googleFlowQuality}`,
        el: g,
        status: state.downloadedKeys.has(key) ? 'done' : 'idle',
        checked: !state.downloadedKeys.has(key)
      });
    }

    // Edit view fallback (/project/.../edit/...)
    if (found.length === 0 && /\/edit\//i.test(location.pathname)) {
      const dlBtn = Array.from(main.querySelectorAll('button')).find((b) =>
        /下载|Download/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || ''))
      );
      if (dlBtn) {
        const clipId = (location.pathname.match(/\/edit\/([0-9a-f-]+)/i) || [])[1] || 'clip';
        const key = `gf:${projectId}:edit:${clipId}`;
        found.push({
          id: `gf_edit_${clipId}`,
          key,
          title: document.title || `Clip_${clipId.slice(0, 8)}`,
          rawTitle: document.title || clipId,
          subtitle: '当前编辑页条目',
          el: main,
          directBtn: dlBtn,
          status: state.downloadedKeys.has(key) ? 'done' : 'idle',
          checked: !state.downloadedKeys.has(key)
        });
      }
    }

    return found;
  }

  function scanGeneric() {
    const found = [];
    const main = document.querySelector('main') || document.body;
    const btns = Array.from(main.querySelectorAll('button, a')).filter((el) => {
      if (el.closest('#flow-batch-dl-root')) return false;
      const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.textContent || '')).trim();
      return /^(下载|Download|More options|更多选项)/i.test(label) || /More options for /i.test(label);
    });

    btns.forEach((btn, i) => {
      const label = ((btn.getAttribute('aria-label') || '') + ' ' + (btn.textContent || '')).trim();
      const uid = getElUid(btn);
      const key = `gen:${location.hostname}:${i}:${label.slice(0, 40)}`;
      found.push({
        id: `gen_${uid}`,
        key,
        title: label || `下载项 #${i + 1}`,
        subtitle: '通用按钮识别',
        el: btn,
        status: state.downloadedKeys.has(key) ? 'done' : 'idle',
        checked: !state.downloadedKeys.has(key)
      });
    });

    return found;
  }

  function rescan(preserveSelection = true) {
    const prevChecked = new Map(state.items.map((it) => [it.key, it.checked]));
    const prevStatus = new Map(state.items.map((it) => [it.key, { status: it.status, error: it.error }]));

    state.site = detectSite();
    syncProjectFolderForCurrentPage();
    syncCustomDirForCurrentPage().then(() => updatePathPreview());
    let scanned = [];
    if (state.site === 'flow-music') scanned = scanFlowMusic();
    else if (state.site === 'google-flow') scanned = scanGoogleFlow();
    else scanned = scanGeneric();

    if (preserveSelection && prevChecked.size > 0) {
      for (const it of scanned) {
        if (prevChecked.has(it.key)) it.checked = prevChecked.get(it.key);
        const st = prevStatus.get(it.key);
        if (st && st.status && st.status !== 'idle') {
          it.status = st.status;
          it.error = st.error;
        }
      }
    }

    state.items = scanned;
    if (!state.running) {
      const siteLabel = state.site === 'flow-music' ? 'Flow Music' : state.site === 'google-flow' ? 'Google Flow' : '通用模式';
      state.logText = `已识别 [${siteLabel}]：共 ${scanned.length} 项`;
    }
    render();
  }

  // ---- Auto-scroll helper for virtualized / lazy-loaded grids ----
  async function autoScrollAndScan() {
    if (state.running) return;
    setLog('正在滚动页面以加载全部条目...');

    // Find best scrollable container
    const candidates = [
      document.querySelector('main [style*="overflow"]'),
      ...Array.from(document.querySelectorAll('main div')).filter((d) => {
        const s = getComputedStyle(d);
        return (s.overflowY === 'auto' || s.overflowY === 'scroll') && d.scrollHeight > d.clientHeight + 100;
      }),
      document.scrollingElement || document.documentElement
    ].filter(Boolean);

    const scroller = candidates[0] || document.documentElement;
    const origTop = scroller.scrollTop;
    const maxH = scroller.scrollHeight;
    const step = Math.max(300, Math.floor((scroller.clientHeight || window.innerHeight) * 0.75));

    for (let y = 0; y <= maxH + step; y += step) {
      scroller.scrollTop = y;
      await sleep(320);
      if (y > scroller.scrollHeight) break;
    }
    scroller.scrollTop = origTop;
    await sleep(250);
    rescan(true);
    setLog(`滚动扫描完成：共发现 ${state.items.length} 项`);
  }

  // ---- Download Wait Helper for UI-triggered blob downloads ----
  function waitForBackgroundDownload(timeoutStartMs = 15000, timeoutFinishMs = 45000) {
    let resolveStart, resolveFinish;
    const startedPromise = new Promise((r) => (resolveStart = r));
    const finishedPromise = new Promise((r) => (resolveFinish = r));

    const waiter = {
      started: false,
      finished: false,
      onStart(info) {
        if (!this.started) {
          this.started = true;
          resolveStart(info);
        }
      },
      onFinish(info) {
        if (!this.started) {
          this.started = true;
          resolveStart(info);
        }
        if (!this.finished) {
          this.finished = true;
          resolveFinish(info);
        }
      }
    };
    state.pendingDownloadWaiter = waiter;

    const startTimeout = setTimeout(() => {
      if (!waiter.started) resolveStart({ timeout: true });
    }, timeoutStartMs);

    const finishTimeout = setTimeout(() => {
      if (!waiter.finished) resolveFinish({ timeout: true });
    }, timeoutFinishMs);

    return {
      async awaitResult() {
        const startRes = await startedPromise;
        clearTimeout(startTimeout);
        if (startRes && startRes.timeout) {
          clearTimeout(finishTimeout);
          if (state.pendingDownloadWaiter === waiter) state.pendingDownloadWaiter = null;
          return { ok: false, error: '未检测到下载开始（可能按钮未触发或页面改版）' };
        }
        const finRes = await finishedPromise;
        clearTimeout(finishTimeout);
        if (state.pendingDownloadWaiter === waiter) state.pendingDownloadWaiter = null;
        if (finRes && finRes.timeout) {
          return { ok: true, filename: startRes.filename, note: '已开始下载（大文件后台继续）' };
        }
        if (finRes && finRes.state === 'complete') {
          return { ok: true, filename: finRes.filename };
        }
        return { ok: false, error: (finRes && finRes.error) || '下载中断' };
      }
    };
  }

  function openFsDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGetHandle(key) {
    try {
      const db = await openFsDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch (_) {
      return null;
    }
  }

  async function idbSetHandle(key, handle) {
    try {
      const db = await openFsDb();
      await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(handle, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (_) {}
  }

  async function idbDeleteHandle(key) {
    try {
      const db = await openFsDb();
      await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (_) {}
  }

  async function syncCustomDirForCurrentPage() {
    if (typeof window.showDirectoryPicker !== 'function') {
      state.customDirHandle = null;
      state.lastDirHandle = null;
      return;
    }
    const key = getPageBindingKey();
    state.customDirHandle = await idbGetHandle(key);
    state.lastDirHandle = await idbGetHandle('__last__');
  }

  async function pickCustomDirectory() {
    if (typeof window.showDirectoryPicker !== 'function') {
      setLog('当前浏览器不支持原生目录选择器，将继续保存到 Downloads');
      return;
    }
    try {
      const handle = await window.showDirectoryPicker({
        id: 'flowdrop-output',
        mode: 'readwrite'
      });
      if (!handle) return;
      const key = getPageBindingKey();
      state.customDirHandle = handle;
      state.lastDirHandle = handle;
      await idbSetHandle(key, handle);
      await idbSetHandle('__last__', handle);
      // WYSIWYG default: when user explicitly picks a folder, write flat into it unless they re-check subfolder
      if (state.settings.useSubfolder) {
        await saveSettings({ useSubfolder: false });
      }
      setLog(`已绑定直写目录：📁 ${handle.name}/`);
      render();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      setLog(`选择目录失败：${String(err && err.message ? err.message : err)}`);
    }
  }

  async function useLastCustomDirectory() {
    if (!state.lastDirHandle) return;
    const key = getPageBindingKey();
    state.customDirHandle = state.lastDirHandle;
    await idbSetHandle(key, state.lastDirHandle);
    if (state.settings.useSubfolder) {
      await saveSettings({ useSubfolder: false });
    }
    setLog(`已复用目录：📁 ${state.customDirHandle.name}/`);
    render();
  }

  async function clearCustomDirectory() {
    const key = getPageBindingKey();
    state.customDirHandle = null;
    await idbDeleteHandle(key);
    // Revert to organized Downloads subfolder by default
    if (!state.settings.useSubfolder) {
      await saveSettings({ useSubfolder: true });
    }
    setLog('已切回默认浏览器 Downloads 目录');
    render();
  }

  async function openCurrentDirectory() {
    if (state.customDirHandle) {
      if (typeof window.showOpenFilePicker === 'function') {
        try {
          setLog(`已打开目录「${state.customDirHandle.name}」窗口（可直接查看或右键打开所在文件夹）`);
          await window.showOpenFilePicker({
            startIn: state.customDirHandle,
            multiple: false
          });
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          setLog(`打开目录窗口失败：${String(err && err.message ? err.message : err)}`);
        }
        return;
      }
      setLog(`当前目录：📁 ${state.customDirHandle.name}（浏览器不支持直接定位窗口，正在打开默认下载目录）`);
    }
    try {
      const res = await chrome.runtime.sendMessage({ type: 'OPEN_DOWNLOAD_FOLDER' });
      if (res && res.ok) {
        setLog(res.mode === 'item' ? '已在资源管理器中打开本次下载所在目录' : '已在资源管理器中打开默认 Downloads 目录');
      }
    } catch (err) {
      setLog(`打开目录失败：${String(err && err.message ? err.message : err)}`);
    }
  }

  async function ensureDirHandlePermission(handle) {
    if (!handle) return false;
    try {
      const perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm === 'granted') return true;
      const req = await handle.requestPermission({ mode: 'readwrite' });
      return req === 'granted';
    } catch (_) {
      return false;
    }
  }

  async function computeSha256Hex(bytesOrBuffer) {
    try {
      if (!crypto || !crypto.subtle) return '';
      const buf = bytesOrBuffer instanceof Uint8Array
        ? bytesOrBuffer
        : new Uint8Array(bytesOrBuffer);
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch (_) {
      return '';
    }
  }

  async function recordContentHash(hash, filename, size, site) {
    if (!hash) return;
    state.contentHashes[hash] = { filename, size, site, savedAt: Date.now() };
    const entries = Object.entries(state.contentHashes);
    if (entries.length > 1500) {
      entries.sort((a, b) => (a[1].savedAt || 0) - (b[1].savedAt || 0));
      state.contentHashes = Object.fromEntries(entries.slice(-1200));
    }
    try {
      await chrome.storage.local.set({ [STORAGE_HASHES_KEY]: state.contentHashes });
    } catch (_) {}
  }

  async function resolveSubDir(rootHandle, subPath, create = false) {
    let dir = rootHandle;
    if (subPath) {
      const parts = String(subPath)
        .split(/[\\/]/)
        .map((p) => sanitizeFilename(p, ''))
        .filter(Boolean);
      for (const seg of parts) {
        try {
          dir = await dir.getDirectoryHandle(seg, { create });
        } catch (_) {
          return null;
        }
      }
    }
    return dir;
  }

  async function findExistingFileInDirByName(rootHandle, subPath, candidateNames) {
    const dir = await resolveSubDir(rootHandle, subPath, false);
    if (!dir) return null;
    for (const rawName of candidateNames) {
      const clean = sanitizeFilename(rawName, '');
      if (!clean) continue;
      try {
        const fh = await dir.getFileHandle(clean, { create: false });
        const file = await fh.getFile();
        if (file && file.size > 0) {
          return { filename: clean, size: file.size };
        }
      } catch (_) {}
    }
    return null;
  }

  async function findDuplicateContentInDir(rootHandle, subPath, bytes) {
    const dir = await resolveSubDir(rootHandle, subPath, false);
    if (!dir || typeof dir.values !== 'function') return { duplicateOf: null, hash: '' };
    const targetSize = bytes.byteLength;
    const sameSizeEntries = [];
    try {
      for await (const entry of dir.values()) {
        if (entry.kind !== 'file') continue;
        try {
          const f = await entry.getFile();
          if (f && f.size === targetSize) {
            sameSizeEntries.push({ name: entry.name, file: f });
          }
        } catch (_) {}
      }
    } catch (_) {
      return { duplicateOf: null, hash: '' };
    }
    if (!sameSizeEntries.length) return { duplicateOf: null, hash: '' };
    const targetHash = await computeSha256Hex(bytes);
    if (!targetHash) return { duplicateOf: null, hash: '' };
    for (const cand of sameSizeEntries) {
      try {
        const buf = await cand.file.arrayBuffer();
        const h = await computeSha256Hex(buf);
        if (h && h === targetHash) {
          return { duplicateOf: cand.name, hash: targetHash };
        }
      } catch (_) {}
    }
    return { duplicateOf: null, hash: targetHash };
  }

  async function checkDownloadsDuplicateByName(filename, subfolder) {
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'CHECK_DOWNLOAD_EXISTS',
        filename,
        subfolder,
        useSubfolder: state.settings.useSubfolder
      });
      return res && res.ok && res.exists ? res : null;
    } catch (_) {
      return null;
    }
  }

  async function checkDownloadsDuplicateByContent(bytes, site) {
    const hash = await computeSha256Hex(bytes);
    if (!hash) return { duplicateOf: null, hash: '' };
    const rec = state.contentHashes[hash];
    if (!rec || !rec.filename) return { duplicateOf: null, hash };
    // Verify the previously saved file STILL exists on disk (if user deleted it, allow re-download!)
    try {
      const check = await chrome.runtime.sendMessage({
        type: 'CHECK_DOWNLOAD_EXISTS',
        filename: rec.filename,
        matchAnyFolder: true
      });
      if (check && check.ok && check.exists) {
        return { duplicateOf: check.filename || rec.filename, hash };
      }
    } catch (_) {}
    return { duplicateOf: null, hash };
  }

  async function writeUniqueFileToDir(rootHandle, subPath, filename, data) {
    const dir = await resolveSubDir(rootHandle, subPath, true);
    if (!dir) throw new Error('无法创建目标子目录');

    const clean = sanitizeFilename(filename, 'file');
    const dot = clean.lastIndexOf('.');
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';

    let finalName = clean;
    let idx = 2;
    while (true) {
      try {
        await dir.getFileHandle(finalName, { create: false });
        finalName = `${stem}_${idx}${ext}`;
        idx++;
      } catch (_) {
        break;
      }
    }

    const fh = await dir.getFileHandle(finalName, { create: true });
    const writable = await fh.createWritable();
    await writable.write(data);
    await writable.close();
    return finalName;
  }

  // ---- Pure-JS MP4/WebM -> 16-bit PCM WAV Converter (zero external deps!) ----
  function encodeAudioBufferToWav(audioBuffer, { trimSilence = false } = {}) {
    const numChannels = Math.min(2, audioBuffer.numberOfChannels || 1);
    const sampleRate = audioBuffer.sampleRate || 48000;
    const totalLen = audioBuffer.length;

    const channels = [];
    for (let c = 0; c < numChannels; c++) {
      channels.push(audioBuffer.getChannelData(c));
    }

    let startIdx = 0;
    let endIdx = totalLen;

    if (trimSilence && totalLen > 0) {
      const threshold = 0.003; // ~ -50 dB
      let firstActive = -1;
      let lastActive = -1;
      for (let i = 0; i < totalLen; i++) {
        let peak = 0;
        for (let c = 0; c < numChannels; c++) {
          const v = Math.abs(channels[c][i]);
          if (v > peak) peak = v;
        }
        if (peak >= threshold) {
          if (firstActive === -1) firstActive = i;
          lastActive = i;
        }
      }
      if (firstActive !== -1 && lastActive > firstActive) {
        const leadPad = Math.floor(sampleRate * 0.015);
        const tailPad = Math.floor(sampleRate * 0.04);
        startIdx = Math.max(0, firstActive - leadPad);
        endIdx = Math.min(totalLen, lastActive + 1 + tailPad);
        if (endIdx - startIdx < Math.floor(sampleRate * 0.05)) {
          startIdx = 0;
          endIdx = totalLen;
        }
      }
    }

    const frameCount = Math.max(0, endIdx - startIdx);
    const bytesPerSample = 2;
    const blockAlign = numChannels * bytesPerSample;
    const dataByteLength = frameCount * blockAlign;
    const outBuffer = new ArrayBuffer(44 + dataByteLength);
    const view = new DataView(outBuffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataByteLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true); // 16-bit
    writeStr(36, 'data');
    view.setUint32(40, dataByteLength, true);

    let offset = 44;
    for (let i = startIdx; i < endIdx; i++) {
      for (let c = 0; c < numChannels; c++) {
        const sample = Math.max(-1, Math.min(1, channels[c][i]));
        view.setInt16(offset, sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), true);
        offset += 2;
      }
    }

    return {
      wavBytes: new Uint8Array(outBuffer),
      sampleRate,
      channels: numChannels,
      durationSec: frameCount / sampleRate
    };
  }

  async function convertMediaBufferToWav(arrayBuffer, opts = {}) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error('浏览器不支持 Web Audio API');
    const ctx = new AudioCtx();
    try {
      // decodeAudioData detaches the passed buffer, so slice a fresh copy
      const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      return encodeAudioBufferToWav(decoded, opts);
    } finally {
      try { await ctx.close(); } catch (_) {}
    }
  }

  // ---- MAIN-World Blob Capture Bridge (page_hook.js) ----
  function pingPageHook() {
    return new Promise((resolve) => {
      if (state.hookReady) {
        resolve(true);
        return;
      }
      const onPong = (ev) => {
        if (ev.source === window && ev.data && ev.data.__flowdrop && ev.data.type === 'FBD_PONG_HOOK') {
          state.hookReady = true;
          window.removeEventListener('message', onPong);
          resolve(true);
        }
      };
      window.addEventListener('message', onPong);
      window.postMessage({ __flowdrop: true, type: 'FBD_PING_HOOK' }, '*');
      setTimeout(() => {
        window.removeEventListener('message', onPong);
        resolve(state.hookReady);
      }, 450);
    });
  }

  function armBlobCapture({ suppressNative = true, timeoutMs = 25000 } = {}) {
    const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let resolveCap;
    const promise = new Promise((r) => (resolveCap = r));

    const timer = setTimeout(() => {
      if (state.pendingBlobCapture && state.pendingBlobCapture.reqId === reqId) {
        state.pendingBlobCapture = null;
        disarmBlobCapture();
        resolveCap({ ok: false, timeout: true });
      }
    }, timeoutMs);

    state.pendingBlobCapture = {
      reqId,
      resolve(payload) {
        clearTimeout(timer);
        if (state.pendingBlobCapture && state.pendingBlobCapture.reqId === reqId) {
          state.pendingBlobCapture = null;
        }
        resolveCap(payload);
      }
    };

    window.postMessage(
      {
        __flowdrop: true,
        type: 'FBD_ARM_CAPTURE',
        reqId,
        suppressNative,
        ttlMs: timeoutMs + 5000
      },
      '*'
    );

    return { reqId, promise };
  }

  function disarmBlobCapture() {
    state.pendingBlobCapture = null;
    window.postMessage({ __flowdrop: true, type: 'FBD_DISARM_CAPTURE' }, '*');
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || !ev.data.__flowdrop) return;
    const msg = ev.data;
    if (msg.type === 'FBD_PONG_HOOK') {
      state.hookReady = true;
      return;
    }
    if (msg.type === 'FBD_BLOB_CAPTURED') {
      if (state.pendingBlobCapture && (!msg.reqId || state.pendingBlobCapture.reqId === msg.reqId)) {
        state.pendingBlobCapture.resolve({
          ok: true,
          buffer: msg.buffer,
          filename: msg.filename || '',
          mimeType: msg.mimeType || '',
          size: msg.size || (msg.buffer ? msg.buffer.byteLength : 0)
        });
      }
      return;
    }
    if (msg.type === 'FBD_BLOB_ERROR') {
      if (state.pendingBlobCapture && (!msg.reqId || state.pendingBlobCapture.reqId === msg.reqId)) {
        state.pendingBlobCapture.resolve({ ok: false, error: msg.error || '读取 Blob 失败' });
      }
      return;
    }
    if (msg.type === 'FBD_MAIN_FETCH_PROGRESS') {
      const entry = msg.reqId && state.pendingMainFetches.get(msg.reqId);
      if (entry && entry.onProgress) {
        entry.onProgress(msg.received || 0, msg.total || 0);
      }
      return;
    }
    if (msg.type === 'FBD_MAIN_FETCH_RESULT') {
      const entry = msg.reqId && state.pendingMainFetches.get(msg.reqId);
      if (entry) {
        state.pendingMainFetches.delete(msg.reqId);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    }
  });

  function mainWorldFetch(url, item, labelPrefix = '', timeoutMs = 120000) {
    return new Promise((resolve) => {
      const reqId = `mf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => {
        state.pendingMainFetches.delete(reqId);
        resolve({ ok: false, status: 0, error: '页内拉取超时' });
      }, timeoutMs);

      state.pendingMainFetches.set(reqId, {
        timer,
        resolve,
        onProgress(received, total) {
          if (!item) return;
          if (total > 0) {
            const pct = Math.min(99, Math.round((received / total) * 100));
            setItemProgress(item, pct, `${labelPrefix}${pct}% · ${formatBytes(received)} / ${formatBytes(total)}`);
          } else {
            setItemProgress(item, null, `${labelPrefix}已接收 ${formatBytes(received)}...`);
          }
        }
      });

      window.postMessage({ __flowdrop: true, type: 'FBD_MAIN_FETCH', reqId, url }, '*');
    });
  }

  async function saveBlobViaDownloads(blob, filename, { site, subfolder, expectedTitle, preferredExt }) {
    const blobUrl = URL.createObjectURL(blob);
    try {
      await chrome.runtime.sendMessage({
        type: 'SET_PENDING_ROUTE',
        site,
        origin: location.origin,
        useSubfolder: state.settings.useSubfolder,
        subfolder,
        expectedTitle,
        preferredExt,
        ttlMs: 30000
      });
      const waiter = waitForBackgroundDownload(15000, 45000);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return await waiter.awaitResult();
    } finally {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 12000);
    }
  }

  function replaceExt(filename, newExt) {
    const clean = sanitizeFilename(filename, 'audio');
    const ext = newExt.startsWith('.') ? newExt : `.${newExt}`;
    const dot = clean.lastIndexOf('.');
    return dot > 0 ? `${clean.slice(0, dot)}${ext}` : `${clean}${ext}`;
  }

  // ---- Flow Music Download Engine (Custom Dir + 3-layer fallback) ----
  async function fetchArrayBufferWithProgress(url, item, labelPrefix) {
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const total = Number(resp.headers.get('content-length')) || 0;
    if (!resp.body || !resp.body.getReader) {
      const buf = await resp.arrayBuffer();
      return buf;
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (total > 0) {
        const pct = Math.min(99, Math.round((received / total) * 100));
        setItemProgress(item, pct, `${labelPrefix}${pct}% · ${formatBytes(received)} / ${formatBytes(total)}`);
      } else {
        setItemProgress(item, null, `${labelPrefix}已接收 ${formatBytes(received)}...`);
      }
    }
    const merged = new Uint8Array(received);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.byteLength;
    }
    return merged.buffer;
  }

  async function downloadFlowMusicItem(item) {
    const fmt = (state.settings.flowMusicFormat || 'wav').toLowerCase();
    const shortId = (item.songId || '').slice(0, 8);
    const cleanFile = `${sanitizeFilename(item.title, 'track')}${shortId ? '_' + shortId : ''}.${fmt}`;
    const apiUrl = `${location.origin}/__api/download/audio/${item.songId}?format=${fmt}`;
    const targetSubfolder = resolveTargetSubfolder('flow-music');
    const mime = fmt === 'mp3' ? 'audio/mpeg' : 'audio/wav';
    const skipDup = state.settings.skipDuplicates !== false;

    // Layer 0 (Pre-download filename check): skip immediately without network traffic!
    if (skipDup && item.songId) {
      if (state.customDirHandle) {
        const targetSub = state.settings.useSubfolder ? targetSubfolder : '';
        const hit = await findExistingFileInDirByName(state.customDirHandle, targetSub, [cleanFile]);
        if (hit) {
          return { ok: true, skipped: true, skipReason: `已存在同名文件 ${hit.filename}`, filename: hit.filename };
        }
      } else {
        const hit = await checkDownloadsDuplicateByName(cleanFile, targetSubfolder);
        if (hit) {
          return { ok: true, skipped: true, skipReason: `已存在同名文件 ${hit.filename}`, filename: hit.filename };
        }
      }
    }

    // Layer 1 (Primary): MAIN-world same-origin streaming fetch (exact cookies + Referer, live MB progress, zero wrong-track bug!)
    if (item.songId && await pingPageHook()) {
      setItemProgress(item, null, `拉取 ${fmt.toUpperCase()} 中...`);
      setLog(`下载中 (${fmt.toUpperCase()}): ${item.title}`);
      let fetchRes = await mainWorldFetch(apiUrl, item, '');

      // Auto backoff once on HTTP 429 rate-limit
      if ((!fetchRes || !fetchRes.ok) && fetchRes && fetchRes.status === 429) {
        setItemProgress(item, null, '触发频率限制，等待 4 秒后自动重试...');
        await sleep(4000);
        fetchRes = await mainWorldFetch(apiUrl, item, '');
      }

      if (fetchRes && fetchRes.ok && fetchRes.buffer && fetchRes.buffer.byteLength > 0) {
        const bytes = new Uint8Array(fetchRes.buffer);
        if (state.customDirHandle) {
          const targetSub = state.settings.useSubfolder ? targetSubfolder : '';
          if (skipDup) {
            setItemProgress(item, 96, '校验重复内容 (SHA-256)...');
            const dup = await findDuplicateContentInDir(state.customDirHandle, targetSub, bytes);
            if (dup.duplicateOf) {
              return { ok: true, skipped: true, skipReason: `内容重复（同 ${dup.duplicateOf}）`, filename: dup.duplicateOf };
            }
          }
          setItemProgress(item, 99, `写入 📁 ${state.customDirHandle.name}...`);
          const savedName = await writeUniqueFileToDir(state.customDirHandle, targetSub, cleanFile, bytes);
          const hash = await computeSha256Hex(bytes);
          await recordContentHash(hash, savedName, bytes.byteLength, 'flow-music');
          setItemProgress(item, 100, `100% · 已写入 ${savedName}`);
          return { ok: true, filename: savedName };
        }

        let hash = '';
        if (skipDup) {
          setItemProgress(item, 96, '校验重复内容 (SHA-256)...');
          const dup = await checkDownloadsDuplicateByContent(bytes, 'flow-music');
          hash = dup.hash;
          if (dup.duplicateOf) {
            return { ok: true, skipped: true, skipReason: `内容重复（同 ${dup.duplicateOf}）`, filename: dup.duplicateOf };
          }
        }

        setItemProgress(item, 99, `保存 ${cleanFile}...`);
        const dlRes = await saveBlobViaDownloads(
          new Blob([bytes], { type: fetchRes.contentType || mime }),
          cleanFile,
          { site: 'flow-music', subfolder: targetSubfolder, expectedTitle: item.title, preferredExt: fmt }
        );
        if (dlRes && dlRes.ok) {
          const finalBase = String(dlRes.filename || cleanFile).replace(/\\/g, '/').split('/').pop();
          if (!hash) hash = await computeSha256Hex(bytes);
          await recordContentHash(hash, finalBase, bytes.byteLength, 'flow-music');
          setItemProgress(item, 100, '100% · 已完成');
          return dlRes;
        }
      } else if (fetchRes && !fetchRes.ok) {
        setLog(`接口拉取返回 ${fetchRes.error || '失败'}，切换页面菜单兜底：${item.title}`);
      }
    }

    // Layer 2 (Fallback): UI Menu automation with strict menu reset + deepHover
    await closeOpenMenus();
    setItemProgress(item, 20, '切换页面菜单触发...');
    setLog(`切换页面菜单自动点击: ${item.title}`);

    let moreBtn = item.moreBtn && item.moreBtn.isConnected ? item.moreBtn : null;
    if (!moreBtn && item.el && item.el.isConnected) {
      item.el.scrollIntoView({ behavior: 'instant', block: 'center' });
      await sleep(250);
      deepHover(item.el, 2);
      await sleep(250);
      moreBtn = item.el.querySelector('button[aria-label^="More options"], button[aria-label*="更多选项"]');
    }
    if (!moreBtn) {
      return { ok: false, error: '找不到该曲目的 More options 菜单按钮' };
    }

    moreBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
    await sleep(250);
    const menuItems = await openMenuFromButton(moreBtn);

    const dlItem = menuItems.find(matchesDownloadMenuItem) || await waitFor(() => {
      return getVisibleMenuItems().find(matchesDownloadMenuItem);
    }, 1500);

    if (!dlItem) {
      await closeOpenMenus();
      return { ok: false, error: menuItems.length ? '菜单中未找到 Download 项' : '点击 More options 后菜单未弹出' };
    }

    deepHover(dlItem, 2);
    await sleep(300);

    const fmtRegex = fmt === 'mp3' ? /\bMP3\b/i : /\bWAV\b/i;
    let fmtItem = await waitFor(() => {
      return getVisibleMenuItems().find((m) => fmtRegex.test(getMenuItemLabel(m)));
    }, 900, 80);

    if (!fmtItem) {
      try { dlItem.focus({ preventScroll: true }); } catch (_) {}
      pressKey(dlItem, 'ArrowRight');
      fmtItem = await waitFor(() => {
        return getVisibleMenuItems().find((m) => fmtRegex.test(getMenuItemLabel(m)));
      }, 900, 80);
    }
    if (!fmtItem) {
      dispatchRealClick(dlItem);
      fmtItem = await waitFor(() => {
        return getVisibleMenuItems().find((m) => fmtRegex.test(getMenuItemLabel(m)));
      }, 1000, 80);
    }

    if (!fmtItem) {
      await closeOpenMenus();
      return { ok: false, error: `未找到 ${fmt.toUpperCase()} 格式子菜单` };
    }

    await chrome.runtime.sendMessage({
      type: 'SET_PENDING_ROUTE',
      site: 'flow-music',
      origin: location.origin,
      useSubfolder: state.settings.useSubfolder,
      subfolder: targetSubfolder,
      expectedTitle: item.title,
      preferredExt: fmt,
      ttlMs: 40000
    });

    const waiter = waitForBackgroundDownload(25000, 60000);
    dispatchRealClick(fmtItem);
    const result = await waiter.awaitResult();
    await closeOpenMenus();
    return result;
  }

  // ---- Google Flow Download Engine ----
  function pickGoogleFlowQualityMenuItem(quality) {
    const items = getVisibleMenuItems();
    if (!items.length) return null;

    if (quality === 'gif') {
      return items.find((m) => /270p|GIF/i.test(getMenuItemLabel(m))) || null;
    }
    if (quality === '1080p') {
      return items.find((m) => /1080p/i.test(getMenuItemLabel(m)) && !/4K|点数|credit/i.test(getMenuItemLabel(m))) || null;
    }
    // Default: 720p original size (strictly avoid 4K / credit-consuming upscale!)
    return (
      items.find((m) => /720p/i.test(getMenuItemLabel(m)) && !/4K|点数|credit/i.test(getMenuItemLabel(m))) ||
      items.find((m) => /原始尺寸|Original/i.test(getMenuItemLabel(m)) && !/4K|点数|credit/i.test(getMenuItemLabel(m))) ||
      null
    );
  }

  async function saveCapturedGoogleFlowMedia(item, captured, { quality, sub, audioMode, trimSilence }) {
    const isGif = quality === 'gif' || /gif/i.test(captured.mimeType || '');
    const defaultExt = isGif ? 'gif' : 'mp4';
    const rawName = captured.filename
      ? sanitizeFilename(captured.filename, `${sanitizeFilename(item.rawTitle || item.title, 'clip')}.${defaultExt}`)
      : `${sanitizeFilename(item.rawTitle || item.title, 'clip')}${item.takeIndex ? `_t${item.takeIndex}` : ''}.${defaultExt}`;
    const mediaFilename = /\.(mp4|webm|mov|gif)$/i.test(rawName) ? rawName : `${rawName}.${defaultExt}`;
    const wavFilename = replaceExt(mediaFilename, '.wav');

    const wantWav = !isGif && (audioMode === 'mp4_and_wav' || audioMode === 'wav_only');
    const wantMp4 = isGif || audioMode === 'mp4_and_wav' || audioMode === 'mp4_only';
    const skipDup = state.settings.skipDuplicates !== false;
    const mediaBytes = new Uint8Array(captured.buffer);

    let wavResult = null;
    if (wantWav) {
      setItemProgress(item, 72, '浏览器原生解码转 WAV...');
      try {
        wavResult = await convertMediaBufferToWav(captured.buffer, { trimSilence });
      } catch (err) {
        if (audioMode === 'wav_only') {
          return { ok: false, error: `转 WAV 失败（该视频可能无音轨）：${String(err && err.message ? err.message : err)}` };
        }
        setLog(`提示：${item.title} 音频解码失败，将仅保存原 MP4`);
      }
    }

    // Path A: Direct write to user's chosen local folder via File System Access API
    if (state.customDirHandle) {
      const targetSub = state.settings.useSubfolder ? sub : '';
      const savedNames = [];
      const skippedReasons = [];

      if (wantMp4) {
        let dupMp4 = null;
        if (skipDup) {
          setItemProgress(item, 80, '校验 MP4 是否重复...');
          const dup = await findDuplicateContentInDir(state.customDirHandle, targetSub, mediaBytes);
          dupMp4 = dup.duplicateOf;
        }
        if (dupMp4) {
          skippedReasons.push(`MP4 重复（同 ${dupMp4}）`);
        } else {
          setItemProgress(item, wantWav ? 84 : 90, `写入 ${mediaFilename}...`);
          const savedMp4 = await writeUniqueFileToDir(state.customDirHandle, targetSub, mediaFilename, mediaBytes);
          savedNames.push(savedMp4);
          const h = await computeSha256Hex(mediaBytes);
          await recordContentHash(h, savedMp4, mediaBytes.byteLength, 'google-flow');
        }
      }

      if (wantWav && wavResult) {
        let dupWav = null;
        if (skipDup) {
          setItemProgress(item, 90, '校验 WAV 是否重复...');
          const dup = await findDuplicateContentInDir(state.customDirHandle, targetSub, wavResult.wavBytes);
          dupWav = dup.duplicateOf;
        }
        if (dupWav) {
          skippedReasons.push(`WAV 重复（同 ${dupWav}）`);
        } else {
          setItemProgress(item, 95, `写入 ${wavFilename} (${formatBytes(wavResult.wavBytes.byteLength)})...`);
          const savedWav = await writeUniqueFileToDir(state.customDirHandle, targetSub, wavFilename, wavResult.wavBytes);
          savedNames.push(savedWav);
          const h = await computeSha256Hex(wavResult.wavBytes);
          await recordContentHash(h, savedWav, wavResult.wavBytes.byteLength, 'google-flow');
        }
      }

      if (savedNames.length === 0 && skippedReasons.length > 0) {
        return { ok: true, skipped: true, skipReason: skippedReasons.join('；'), filename: '' };
      }
      setItemProgress(item, 100, `100% · 已写入 📁 ${state.customDirHandle.name}`);
      return { ok: true, filename: savedNames.join(' + ') };
    }

    // Path B: Default Chrome Downloads folder
    const savedNames = [];
    const skippedReasons = [];

    if (wantMp4) {
      let dupMp4 = null;
      let mp4Hash = '';
      if (skipDup) {
        setItemProgress(item, 78, '校验 MP4 是否重复...');
        const dup = await checkDownloadsDuplicateByContent(mediaBytes, 'google-flow');
        mp4Hash = dup.hash;
        dupMp4 = dup.duplicateOf;
        if (!dupMp4) {
          const byName = await checkDownloadsDuplicateByName(mediaFilename, sub);
          if (byName && byName.fileSize === mediaBytes.byteLength) dupMp4 = byName.filename;
        }
      }
      if (dupMp4) {
        skippedReasons.push(`MP4 重复（同 ${dupMp4}）`);
      } else {
        setItemProgress(item, wantWav ? 82 : 90, `保存 ${mediaFilename}...`);
        const mp4Res = await saveBlobViaDownloads(
          new Blob([mediaBytes], { type: captured.mimeType || 'video/mp4' }),
          mediaFilename,
          { site: 'google-flow', subfolder: sub, expectedTitle: item.rawTitle || item.title, preferredExt: defaultExt }
        );
        if (!mp4Res.ok) return mp4Res;
        const base = String(mp4Res.filename || mediaFilename).replace(/\\/g, '/').split('/').pop();
        savedNames.push(base);
        if (!mp4Hash) mp4Hash = await computeSha256Hex(mediaBytes);
        await recordContentHash(mp4Hash, base, mediaBytes.byteLength, 'google-flow');
      }
    }

    if (wantWav && wavResult) {
      let dupWav = null;
      let wavHash = '';
      if (skipDup) {
        setItemProgress(item, 90, '校验 WAV 是否重复...');
        const dup = await checkDownloadsDuplicateByContent(wavResult.wavBytes, 'google-flow');
        wavHash = dup.hash;
        dupWav = dup.duplicateOf;
        if (!dupWav) {
          const byName = await checkDownloadsDuplicateByName(wavFilename, sub);
          if (byName && byName.fileSize === wavResult.wavBytes.byteLength) dupWav = byName.filename;
        }
      }
      if (dupWav) {
        skippedReasons.push(`WAV 重复（同 ${dupWav}）`);
      } else {
        setItemProgress(item, 94, `保存 ${wavFilename} (${formatBytes(wavResult.wavBytes.byteLength)})...`);
        const wavRes = await saveBlobViaDownloads(
          new Blob([wavResult.wavBytes], { type: 'audio/wav' }),
          wavFilename,
          { site: 'google-flow', subfolder: sub, expectedTitle: item.rawTitle || item.title, preferredExt: 'wav' }
        );
        if (!wavRes.ok) return wavRes;
        const base = String(wavRes.filename || wavFilename).replace(/\\/g, '/').split('/').pop();
        savedNames.push(base);
        if (!wavHash) wavHash = await computeSha256Hex(wavResult.wavBytes);
        await recordContentHash(wavHash, base, wavResult.wavBytes.byteLength, 'google-flow');
      }
    }

    if (savedNames.length === 0 && skippedReasons.length > 0) {
      return { ok: true, skipped: true, skipReason: skippedReasons.join('；'), filename: '' };
    }
    setItemProgress(item, 100, '100% · 已完成');
    return { ok: true, filename: savedNames.join(' + ') };
  }

  async function downloadGoogleFlowItem(item) {
    const quality = state.settings.googleFlowQuality || '720p';
    const audioMode = state.settings.googleFlowAudioMode || 'mp4_and_wav';
    const trimSilence = Boolean(state.settings.trimSilence);
    const sub = resolveTargetSubfolder('google-flow');

    const needBlobCapture = Boolean(state.customDirHandle) || (quality !== 'gif' && audioMode !== 'mp4_only') || (state.settings.skipDuplicates !== false);
    const hookOk = needBlobCapture ? await pingPageHook() : false;
    const useBlobCapture = needBlobCapture && hookOk;

    // Clean any open menu first
    await closeOpenMenus();

    setItemProgress(item, 15, '定位卡片并打开菜单...');
    setLog(`准备触发下载: ${item.title}`);

    let moreBtn = null;
    if (item.directBtn && item.directBtn.isConnected) {
      // Single clip edit page direct download button
      item.directBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
      await sleep(200);
      await openMenuFromButton(item.directBtn);
    } else {
      const card = item.el;
      if (!card || !card.isConnected) {
        return { ok: false, error: '卡片已脱离页面，请先点击「扫描」刷新列表' };
      }

      card.scrollIntoView({ behavior: 'instant', block: 'center' });
      await sleep(300);

      // Auto-dodge our floating panel if it sits on top of this card (e.g. right-column #2 cards!)
      await dodgePanelIfOccluding(card);

      // Clear previous card hover so Google Flow mounts this card's overlay toolbar
      clearPreviousHover();
      await sleep(80);
      deepHover(card, 3);
      await sleep(350);

      moreBtn = await waitFor(() => findMoreOptionsNearCard(card), 1600, 100);

      if (!moreBtn) {
        // Retry hover at top-right corner of card (where overlay buttons live) + focus
        const rect = card.getBoundingClientRect();
        const innerTarget = card.querySelector('img, video, [aria-label*="缩略图"], [aria-label*="视频"], [aria-label*="thumbnail" i]') || card;
        deepHover(innerTarget, 4);
        try {
          innerTarget.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true, cancelable: true, view: window,
            clientX: rect.right - 24, clientY: rect.top + 24
          }));
          innerTarget.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, view: window, pointerId: 1, pointerType: 'mouse', isPrimary: true,
            clientX: rect.right - 24, clientY: rect.top + 24
          }));
          card.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        } catch (_) {}
        await sleep(350);
        moreBtn = await waitFor(() => findMoreOptionsNearCard(card), 1200, 100);
      }

      let menuItems = [];
      if (moreBtn) {
        menuItems = await openMenuFromButton(moreBtn);
      } else {
        // Fallback: right-click contextmenu on the card (works even when hover toolbar didn't mount!)
        setItemProgress(item, 20, '尝试右键菜单打开...');
        menuItems = await openMenuByContextMenu(card);
        if (!menuItems.length) {
          return { ok: false, error: '悬停与右键均未唤出菜单（建议把鼠标移开浮窗后再试）' };
        }
      }

      const dlMenuItem = menuItems.find(matchesDownloadMenuItem) || await waitFor(() => {
        return getVisibleMenuItems().find(matchesDownloadMenuItem);
      }, 1500, 100);

      if (!dlMenuItem) {
        const visibleLabels = getVisibleMenuItems().map(getMenuItemLabel).filter(Boolean).slice(0, 6).join(', ');
        await closeOpenMenus();
        return {
          ok: false,
          error: visibleLabels
            ? `菜单中未匹配「下载」（当前可见: ${visibleLabels}）`
            : '点击「更多选项」后菜单未弹出（请确保页面未处于失焦/遮挡状态）'
        };
      }

      // Prepare download route (needed for native fallback OR non-blob CDN downloads)
      await chrome.runtime.sendMessage({
        type: 'SET_PENDING_ROUTE',
        site: 'google-flow',
        origin: location.origin,
        useSubfolder: state.settings.useSubfolder,
        subfolder: sub,
        expectedTitle: item.rawTitle || item.title,
        preferredExt: quality === 'gif' ? 'gif' : 'mp4',
        ttlMs: 40000
      });

      const earlyWaiter = waitForBackgroundDownload(22000, 50000);
      const blobCap = useBlobCapture ? armBlobCapture({ suppressNative: true, timeoutMs: 25000 }) : null;

      // Open resolution submenu via deepHover (hits both menuitem AND its parent wrapper!) -> ArrowRight -> click
      setItemProgress(item, 35, '展开画质子菜单...');
      deepHover(dlMenuItem, 2);
      let qualityItem = await waitFor(() => pickGoogleFlowQualityMenuItem(quality), 900, 80);

      if (!qualityItem) {
        try { dlMenuItem.focus({ preventScroll: true }); } catch (_) {}
        pressKey(dlMenuItem, 'ArrowRight');
        qualityItem = await waitFor(() => pickGoogleFlowQualityMenuItem(quality), 800, 80);
      }

      if (!qualityItem) {
        dispatchRealClick(dlMenuItem);
        qualityItem = await waitFor(() => pickGoogleFlowQualityMenuItem(quality), 1000, 80);
      }

      if (qualityItem) {
        const qLabel = getMenuItemLabel(qualityItem);
        setItemProgress(item, null, `等待网页生成流 (${qLabel})...`);
        setLog(`正在导出 (${qLabel}): ${item.title}`);
        dispatchRealClick(qualityItem);
        await sleep(300);
        if (qualityItem.isConnected && isVisible(qualityItem)) {
          try { qualityItem.focus({ preventScroll: true }); } catch (_) {}
          pressKey(qualityItem, 'Enter');
        }

        if (blobCap) {
          // Race blob capture vs native download fallback (in case Google Flow uses direct CDN URL)
          const raced = await Promise.race([
            blobCap.promise.then((r) => ({ via: 'blob', res: r })),
            earlyWaiter.awaitResult().then((r) => ({ via: 'native', res: r }))
          ]);
          disarmBlobCapture();
          await closeOpenMenus();

          if (raced.via === 'blob' && raced.res && raced.res.ok) {
            state.pendingDownloadWaiter = null;
            return await saveCapturedGoogleFlowMedia(item, raced.res, { quality, sub, audioMode, trimSilence });
          }
          if (raced.via === 'native' && raced.res && raced.res.ok) {
            return raced.res;
          }
          // Wait for whichever finished second if first timed out
          return (raced.res && !raced.res.ok)
            ? { ok: false, error: raced.res.error || '未捕获到视频流（请刷新页面后重试）' }
            : { ok: false, error: '未捕获到视频流' };
        }

        const res = await earlyWaiter.awaitResult();
        await closeOpenMenus();
        return res;
      } else {
        disarmBlobCapture();
        const quickRes = await Promise.race([
          earlyWaiter.awaitResult(),
          sleep(3500).then(() => ({ timeoutQuick: true }))
        ]);
        if (quickRes && !quickRes.timeoutQuick) {
          await closeOpenMenus();
          return quickRes;
        }
        const visibleLabels = getVisibleMenuItems().map(getMenuItemLabel).filter(Boolean).slice(0, 8).join(', ');
        await closeOpenMenus();
        return {
          ok: false,
          error: `未展开画质子菜单（目标: ${quality}；当前可见项: ${visibleLabels || '无'}）`
        };
      }
    }

    // Edit page submenu path
    await chrome.runtime.sendMessage({
      type: 'SET_PENDING_ROUTE',
      site: 'google-flow',
      origin: location.origin,
      useSubfolder: state.settings.useSubfolder,
      subfolder: sub,
      expectedTitle: item.rawTitle || item.title,
      preferredExt: quality === 'gif' ? 'gif' : 'mp4',
      ttlMs: 35000
    });
    const waiter = waitForBackgroundDownload(18000, 45000);
    const blobCap = useBlobCapture ? armBlobCapture({ suppressNative: true, timeoutMs: 25000 }) : null;
    const qualityItem = await waitFor(() => pickGoogleFlowQualityMenuItem(quality), 2500, 100);
    if (qualityItem) {
      dispatchRealClick(qualityItem);
    }
    if (blobCap) {
      const raced = await Promise.race([
        blobCap.promise.then((r) => ({ via: 'blob', res: r })),
        waiter.awaitResult().then((r) => ({ via: 'native', res: r }))
      ]);
      disarmBlobCapture();
      await closeOpenMenus();
      if (raced.via === 'blob' && raced.res && raced.res.ok) {
        state.pendingDownloadWaiter = null;
        return await saveCapturedGoogleFlowMedia(item, raced.res, { quality, sub, audioMode, trimSilence });
      }
      return raced.res || { ok: false, error: '下载失败' };
    }
    const res = await waiter.awaitResult();
    await closeOpenMenus();
    return res;
  }

  // ---- Generic Fallback Download ----
  async function downloadGenericItem(item) {
    if (!item.el || !item.el.isConnected) return { ok: false, error: '元素已失效' };
    await chrome.runtime.sendMessage({
      type: 'SET_PENDING_ROUTE',
      site: 'generic',
      origin: location.origin,
      useSubfolder: state.settings.useSubfolder,
      subfolder: resolveTargetSubfolder('generic'),
      expectedTitle: item.title,
      ttlMs: 25000
    });
    const waiter = waitForBackgroundDownload(10000, 30000);
    item.el.scrollIntoView({ behavior: 'instant', block: 'center' });
    await sleep(200);
    dispatchRealClick(item.el);
    return waiter.awaitResult();
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function setItemProgress(item, percent, label) {
    if (!item) return;
    item.progressPercent = typeof percent === 'number' ? Math.max(0, Math.min(100, Math.round(percent))) : null;
    if (typeof label === 'string') item.progressLabel = label;
    updateProgressBarsOnly();
  }

  function updateProgressBarsOnly() {
    // 1. Update batch top progress bar
    if (dom.batchProgWrap && dom.batchProgFill && dom.batchProgText) {
      const b = state.batch;
      const show = state.running || (b.total > 0 && b.completed > 0);
      dom.batchProgWrap.classList.toggle('hidden', !show);
      if (show && b.total > 0) {
        const activeFrac = state.running && state.activeItem && typeof state.activeItem.progressPercent === 'number'
          ? state.activeItem.progressPercent / 100
          : (state.running ? 0.15 : 0);
        const pct = Math.min(100, Math.round(((b.completed + activeFrac) / b.total) * 100));
        dom.batchProgFill.style.width = `${pct}%`;
        dom.batchProgFill.classList.toggle('fail', !state.running && b.ok === 0 && b.skipped === 0 && b.fail > 0);
        dom.batchProgFill.classList.toggle('warn', !state.running && (b.ok > 0 || b.skipped > 0) && b.fail > 0);
        const skipPart = b.skipped > 0 ? `，跳过 ${b.skipped}` : '';
        dom.batchProgText.textContent = state.running
          ? `总进度 ${Math.min(b.completed + 1, b.total)}/${b.total}（成功 ${b.ok}${skipPart}，失败 ${b.fail}） · ${pct}%`
          : `本轮结束 ${b.completed}/${b.total}（成功 ${b.ok}${skipPart}，失败 ${b.fail}） · ${pct}%`;
      }
    }

    // 2. Update active item's inline progress bar in-place (no list re-render)
    const active = state.activeItem;
    if (!active || !dom.list) return;
    const row = dom.list.querySelector(`[data-item-id="${CSS.escape(active.id)}"]`);
    if (!row) return;

    const fill = row.querySelector('.item-prog-fill');
    const lbl = row.querySelector('.item-prog-label');
    const badge = row.querySelector('.st');

    if (fill) {
      if (typeof active.progressPercent === 'number') {
        fill.classList.remove('indeterminate');
        fill.style.width = `${active.progressPercent}%`;
      } else {
        fill.classList.add('indeterminate');
        fill.style.width = '40%';
      }
    }
    if (lbl && active.progressLabel) {
      lbl.textContent = active.progressLabel;
    }
    if (badge && active.status === 'downloading') {
      badge.textContent = typeof active.progressPercent === 'number' ? `${active.progressPercent}%` : '下载中';
    }
  }

  function isExtensionContextValid() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function isContextInvalidError(err) {
    const s = String(err && err.message ? err.message : err || '');
    return /Extension context invalidated|context invalidated/i.test(s);
  }

  function formatFriendlyError(err) {
    const s = String(err && err.message ? err.message : err || '下载失败');
    if (isContextInvalidError(s)) {
      return '扩展刚更新或重载，请按 F5 刷新当前页面后重试';
    }
    return s;
  }

  function triggerContextInvalidatedNotice() {
    state.contextInvalidated = true;
    state.running = false;
    state.stopRequested = true;
    state.tempDodgeSide = null;
    applyPanelDockSide();
    setLog('扩展已更新或重载，请点击上方「立即刷新页面」或按 F5 后继续');
    render();
  }

  async function downloadSingleItem(item) {
    if (!isExtensionContextValid()) {
      triggerContextInvalidatedNotice();
      return { ok: false, contextInvalidated: true, error: '扩展刚更新或重载，请按 F5 刷新当前页面后重试' };
    }

    item.status = 'downloading';
    item.error = '';
    item.progressPercent = null;
    item.progressLabel = '准备下载...';
    state.activeItem = item;
    render();

    let res;
    try {
      if (state.site === 'flow-music') res = await downloadFlowMusicItem(item);
      else if (state.site === 'google-flow') res = await downloadGoogleFlowItem(item);
      else res = await downloadGenericItem(item);
    } catch (err) {
      if (isContextInvalidError(err)) {
        item.status = 'idle';
        item.error = '';
        item.progressPercent = null;
        item.progressLabel = '';
        state.activeItem = null;
        triggerContextInvalidatedNotice();
        return { ok: false, contextInvalidated: true, error: formatFriendlyError(err) };
      }
      res = { ok: false, error: formatFriendlyError(err) };
    }

    if (res && !res.ok && isContextInvalidError(res.error)) {
      item.status = 'idle';
      item.error = '';
      item.progressPercent = null;
      item.progressLabel = '';
      state.activeItem = null;
      triggerContextInvalidatedNotice();
      return { ok: false, contextInvalidated: true, error: formatFriendlyError(res.error) };
    }

    if (res && res.ok && res.skipped) {
      item.status = 'skipped';
      item.checked = false;
      item.error = '';
      item.skipNote = res.skipReason || '已存在重复文件，已跳过';
      item.progressPercent = 100;
      item.progressLabel = '';
      await markDownloaded(item.key);
      setLog(`⏭ 已跳过 ${item.title}：${item.skipNote}`);
    } else if (res && res.ok) {
      item.status = 'done';
      item.checked = false;
      item.error = '';
      item.skipNote = '';
      item.progressPercent = 100;
      item.progressLabel = '';
      await markDownloaded(item.key);
      setLog(`已完成 ✓ ${item.title}`);
    } else {
      item.status = 'error';
      item.error = formatFriendlyError(res && res.error);
      item.skipNote = '';
      item.progressPercent = null;
      item.progressLabel = '';
      setLog(`失败 ✕ ${item.title}：${item.error}`);
    }
    state.activeItem = null;
    render();
    return res;
  }

  async function runBatchQueue(targetItems) {
    if (state.running) return;
    if (!isExtensionContextValid()) {
      triggerContextInvalidatedNotice();
      return;
    }

    const queue = targetItems || getFilteredItems().filter((it) => it.checked);
    if (!queue.length) {
      setLog('请先勾选至少 1 个条目');
      return;
    }

    // Clear stale error messages on items queued for this run
    for (const it of queue) {
      if (it.status === 'error') {
        it.status = 'idle';
        it.error = '';
      }
    }

    // Request File System Access permission right inside the user click gesture!
    if (state.customDirHandle) {
      const granted = await ensureDirHandlePermission(state.customDirHandle);
      if (!granted) {
        setLog(`未授予文件夹「${state.customDirHandle.name}」写入权限，已取消（可点「恢复 Downloads」或重新授权）`);
        return;
      }
    }

    state.running = true;
    state.stopRequested = false;
    state.batch = { total: queue.length, completed: 0, ok: 0, skipped: 0, fail: 0 };
    render();

    for (let i = 0; i < queue.length; i++) {
      if (state.stopRequested) {
        if (!state.contextInvalidated) {
          setLog(`已手动停止（成功 ${state.batch.ok}，跳过 ${state.batch.skipped}，失败 ${state.batch.fail}）`);
        }
        break;
      }
      const item = queue[i];
      setLog(`[${i + 1}/${queue.length}] 开始检查并下载：${item.title}`);
      const res = await downloadSingleItem(item);
      if (res && res.contextInvalidated) {
        break;
      }
      state.batch.completed++;
      if (res && res.ok && res.skipped) state.batch.skipped++;
      else if (res && res.ok) state.batch.ok++;
      else state.batch.fail++;
      updateProgressBarsOnly();

      // Skip long cooldown if item was skipped instantaneously (zero network request)
      if (i < queue.length - 1 && !state.stopRequested) {
        const waitMs = (res && res.skipped) ? 180 : Math.max(500, Number(state.settings.delayMs) || 1800);
        await sleep(waitMs);
      }
    }

    state.running = false;
    state.tempDodgeSide = null;
    applyPanelDockSide();
    if (!state.stopRequested && !state.contextInvalidated) {
      const skipPart = state.batch.skipped > 0 ? `，跳过 ${state.batch.skipped}` : '';
      setLog(`批量任务完成：成功 ${state.batch.ok}${skipPart}，失败 ${state.batch.fail}`);
    }
    state.stopRequested = false;
    render();
  }

  function getFilteredItems() {
    const q = state.filterText.trim().toLowerCase();
    if (!q) return state.items;
    return state.items.filter((it) =>
      it.title.toLowerCase().includes(q) || (it.subtitle || '').toLowerCase().includes(q)
    );
  }

  function setLog(text) {
    state.logText = text;
    if (dom.logEl) dom.logEl.textContent = text;
  }

  // ---- Shadow DOM Floating UI ----
  const dom = {};

  function mountUI() {
    if (document.getElementById('flow-batch-dl-root')) return;
    const host = document.createElement('div');
    host.id = 'flow-batch-dl-root';
    host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483646;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; }
        .pill {
          display: flex; align-items: center; gap: 8px;
          background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
          color: #f8fafc; border: 1px solid rgba(148,163,184,0.35);
          border-radius: 999px; padding: 9px 14px; cursor: pointer;
          box-shadow: 0 10px 28px rgba(0,0,0,0.4);
          font-size: 13px; font-weight: 600; user-select: none;
          transition: transform 0.15s ease, border-color 0.15s ease;
        }
        .pill:hover { transform: translateY(-1px); border-color: #38bdf8; }
        .dot { width: 8px; height: 8px; border-radius: 50%; background: #38bdf8; flex-shrink: 0; }
        .dot.running { background: #22c55e; box-shadow: 0 0 8px #22c55e; }

        .panel {
          width: 376px; max-height: 78vh;
          display: flex; flex-direction: column;
          background: rgba(15, 23, 42, 0.96);
          backdrop-filter: blur(12px);
          color: #e2e8f0; border: 1px solid rgba(148,163,184,0.28);
          border-radius: 14px; overflow: hidden;
          box-shadow: 0 18px 48px rgba(0,0,0,0.55);
          font-size: 12.5px;
        }
        .hidden { display: none !important; }

        .header {
          display: flex; align-items: center; justify-content: space-between;
          padding: 11px 13px; background: rgba(30,41,59,0.85);
          border-bottom: 1px solid rgba(148,163,184,0.18);
        }
        .header-left { display: flex; align-items: center; gap: 8px; }
        .title { font-weight: 700; font-size: 13.5px; color: #fff; }
        .ver-tag { font-size: 10.5px; color: #94a3b8; font-weight: 500; }
        .badge {
          font-size: 11px; padding: 2px 7px; border-radius: 999px;
          background: rgba(56,189,248,0.16); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.3);
        }
        .btn-dir {
          background: rgba(148,163,184,0.14); color: #e2e8f0;
          border: 1px solid rgba(148,163,184,0.28); border-radius: 7px;
          padding: 5px 9px; font-size: 11.5px; font-weight: 600; cursor: pointer;
          flex: 1; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .btn-dir:hover:not(:disabled) { border-color: #38bdf8; color: #fff; }
        .btn-dir.active {
          background: rgba(6,182,212,0.16); border-color: rgba(56,189,248,0.55); color: #7dd3fc;
        }
        .icon-btn {
          background: transparent; color: #94a3b8; border: 1px solid rgba(148,163,184,0.22);
          border-radius: 6px; padding: 3px 8px; cursor: pointer; font-size: 12px;
        }
        .icon-btn:hover { color: #fff; border-color: #38bdf8; }

        .controls {
          padding: 9px 13px; display: flex; flex-direction: column; gap: 8px;
          border-bottom: 1px solid rgba(148,163,184,0.14);
        }
        .row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        select, input[type="text"] {
          background: #1e293b; color: #f1f5f9; border: 1px solid rgba(148,163,184,0.28);
          border-radius: 6px; padding: 4px 8px; font-size: 12px; outline: none;
        }
        select:focus, input[type="text"]:focus { border-color: #38bdf8; }
        .search { flex: 1; min-width: 120px; }
        label.chk { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; color: #cbd5e1; font-size: 11.5px; }

        .btn {
          border: none; border-radius: 7px; padding: 6px 10px; font-size: 12px; font-weight: 600;
          cursor: pointer; transition: opacity 0.15s ease;
        }
        .btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .btn-primary { background: linear-gradient(135deg, #2563eb, #06b6d4); color: #fff; flex: 1; }
        .btn-danger { background: #dc2626; color: #fff; }
        .btn-ghost { background: rgba(148,163,184,0.14); color: #e2e8f0; }
        .btn-ghost:hover:not(:disabled) { background: rgba(148,163,184,0.24); }

        .list {
          flex: 1; overflow-y: auto; padding: 6px 8px;
          display: flex; flex-direction: column; gap: 4px;
          max-height: 44vh; min-height: 110px;
        }
        .empty { text-align: center; color: #94a3b8; padding: 24px 12px; line-height: 1.6; }
        .item {
          display: flex; align-items: center; gap: 8px;
          padding: 7px 8px; border-radius: 8px;
          background: rgba(30,41,59,0.55); border: 1px solid transparent;
        }
        .item:hover { background: rgba(30,41,59,0.9); border-color: rgba(148,163,184,0.22); }
        .item input[type="checkbox"] { accent-color: #38bdf8; cursor: pointer; width: 15px; height: 15px; flex-shrink: 0; }
        .item-info { flex: 1; min-width: 0; }
        .item-title { color: #f8fafc; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .item-sub { font-size: 11px; color: #94a3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .item-err { font-size: 11px; color: #f87171; margin-top: 2px; }
        .item-note { font-size: 11px; color: #fbbf24; margin-top: 2px; }
        .batch-prog {
          display: flex; flex-direction: column; gap: 4px;
          padding-top: 2px;
        }
        .batch-prog-text {
          font-size: 11px; color: #cbd5e1;
          display: flex; justify-content: space-between;
        }
        .prog-track {
          position: relative; width: 100%; height: 5px;
          background: rgba(148,163,184,0.18); border-radius: 999px; overflow: hidden;
        }
        .prog-fill {
          height: 100%; width: 0%;
          background: linear-gradient(90deg, #2563eb, #06b6d4, #38bdf8);
          border-radius: 999px;
          transition: width 0.22s ease;
        }
        .prog-fill.warn { background: linear-gradient(90deg, #f59e0b, #fbbf24); }
        .prog-fill.fail { background: linear-gradient(90deg, #dc2626, #f87171); }
        .reload-banner {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 8px 10px; border-radius: 8px;
          background: rgba(245,158,11,0.16); border: 1px solid rgba(251,191,36,0.45);
          color: #fde68a; font-size: 11.5px; line-height: 1.4;
        }
        .reload-banner button {
          background: #f59e0b; color: #0f172a; border: none; border-radius: 6px;
          padding: 4px 9px; font-size: 11.5px; font-weight: 700; cursor: pointer; flex-shrink: 0;
        }
        .reload-banner button:hover { background: #fbbf24; }
        .item-prog-wrap {
          margin-top: 5px; display: flex; flex-direction: column; gap: 3px;
        }
        .item-prog-track {
          position: relative; width: 100%; height: 4px;
          background: rgba(148,163,184,0.2); border-radius: 999px; overflow: hidden;
        }
        .item-prog-fill {
          height: 100%; width: 0%;
          background: linear-gradient(90deg, #2563eb, #06b6d4, #38bdf8);
          border-radius: 999px;
          transition: width 0.2s ease;
        }
        .item-prog-fill.indeterminate {
          position: absolute; top: 0; left: -40%; width: 42% !important;
          animation: fbdSlide 1.15s infinite ease-in-out;
          transition: none;
        }
        @keyframes fbdSlide {
          0% { left: -42%; }
          100% { left: 105%; }
        }
        .item-prog-label {
          font-size: 10.5px; color: #7dd3fc;
          font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .st { font-size: 11px; padding: 2px 6px; border-radius: 5px; flex-shrink: 0; }
        .st-idle { color: #94a3b8; }
        .st-downloading { background: rgba(56,189,248,0.18); color: #38bdf8; }
        .st-done { background: rgba(34,197,94,0.18); color: #4ade80; }
        .st-skipped { background: rgba(251,191,36,0.18); color: #fbbf24; }
        .st-error { background: rgba(248,113,113,0.18); color: #f87171; }
        .mini-dl {
          background: rgba(148,163,184,0.16); color: #e2e8f0; border: none;
          border-radius: 5px; padding: 3px 7px; cursor: pointer; font-size: 11px; flex-shrink: 0;
        }
        .mini-dl:hover:not(:disabled) { background: #2563eb; color: #fff; }

        .path-preview {
          font-size: 11px; color: #7dd3fc; background: rgba(15,23,42,0.6);
          padding: 4px 8px; border-radius: 6px; border: 1px solid rgba(56,189,248,0.18);
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
          font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        }
        .footer {
          padding: 8px 13px; background: rgba(15,23,42,0.98);
          border-top: 1px solid rgba(148,163,184,0.16);
          font-size: 11.5px; color: #94a3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
      </style>

      <div class="pill" id="pill">
        <span class="dot" id="pillDot"></span>
        <span id="pillText">FlowDrop</span>
      </div>

      <div class="panel hidden" id="panel">
        <div class="header">
          <div class="header-left">
            <span class="title">FlowDrop</span>
            <span class="ver-tag" id="verTag"></span>
            <span class="badge" id="siteBadge">识别中</span>
          </div>
          <div class="row">
            <button class="icon-btn" id="btnDock" title="切换面板靠左/靠右停靠">⇄</button>
            <button class="icon-btn" id="btnScan" title="重新扫描当前页">扫描</button>
            <button class="icon-btn" id="btnClose" title="收起面板">—</button>
          </div>
        </div>

        <div class="controls">
          <div class="row">
            <select id="selFormat" title="导出格式/画质"></select>
            <select id="selDelay" title="每条间隔（防止限流或内存爆掉）">
              <option value="1200">间隔 1.2s</option>
              <option value="1800">间隔 1.8s</option>
              <option value="2800">间隔 2.8s</option>
              <option value="4000">间隔 4.0s</option>
            </select>
            <label class="chk" title="勾选后自动建子目录；选定自定义目录时默认取消（直接平铺写入）">
              <input type="checkbox" id="chkSubfolder" /> 分目录
            </label>
            <label class="chk" title="下载前预检同名文件，写盘前按 SHA-256 校验内容去重，避免产生 _2 / (1) 重复副本">
              <input type="checkbox" id="chkSkipDup" /> 跳过重复
            </label>
          </div>

          <div class="row hidden" id="audioModeRow">
            <select id="selAudioMode" title="Google Flow 视频转 WAV 模式（浏览器原生解码，无需 FFmpeg）" style="flex:1;">
              <option value="mp4_and_wav">导出：MP4 + 自动抽 WAV</option>
              <option value="wav_only">导出：仅保存 WAV（不要 MP4）</option>
              <option value="mp4_only">导出：仅保存原 MP4</option>
            </select>
            <label class="chk" id="lblTrimSilence" title="自动温和裁掉头尾空白静音（保留起音与尾音）">
              <input type="checkbox" id="chkTrimSilence" /> 裁静音
            </label>
          </div>

          <div class="row" id="dirPickerRow">
            <button class="btn-dir" id="btnPickDir" title="直接选择硬盘任意项目目录（突破 Downloads 限制）">📁 选择本地保存目录...</button>
            <button class="btn btn-ghost hidden" id="btnUseLastDir" title="复用上次选择的目录"></button>
            <button class="btn btn-ghost hidden" id="btnClearDir" title="恢复保存到默认 Downloads">✕</button>
            <button class="btn btn-ghost" id="btnOpenDir" title="在系统文件窗口中打开当前保存目录">📂 打开</button>
          </div>

          <div class="row" id="projectRow">
            <input type="text" class="search" id="txtProject" placeholder="项目文件夹（如 MyProject；留空=自动识别）" />
            <button class="btn btn-ghost hidden" id="btnUseLastProj" title="一键复用上次填的项目名"></button>
          </div>
          <div class="path-preview" id="pathPreview">保存位置：Downloads/</div>

          <div class="row">
            <input type="text" class="search" id="txtFilter" placeholder="按名称筛选（如 bgm / sfx）..." />
            <button class="btn btn-ghost" id="btnScrollScan" title="自动滚动加载懒加载卡片">滚动扫全页</button>
          </div>

          <div class="row">
            <button class="btn btn-ghost" id="btnAll">全选</button>
            <button class="btn btn-ghost" id="btnUndone">仅未下</button>
            <button class="btn btn-ghost" id="btnNone">清空</button>
            <button class="btn btn-primary" id="btnStart">一键下载 (0)</button>
            <button class="btn btn-danger hidden" id="btnStop">停止</button>
          </div>

          <div class="reload-banner hidden" id="reloadBanner">
            <span>扩展已更新/重载，请刷新当前页面后再下载</span>
            <button id="btnReloadPage">🔄 刷新页面</button>
          </div>

          <div class="batch-prog hidden" id="batchProgWrap">
            <div class="batch-prog-text" id="batchProgText">总进度 0/0</div>
            <div class="prog-track"><div class="prog-fill" id="batchProgFill"></div></div>
          </div>
        </div>

        <div class="list" id="list"></div>
        <div class="footer" id="log">就绪</div>
      </div>
    `;

    document.documentElement.appendChild(host);

    dom.pill = shadow.getElementById('pill');
    dom.pillDot = shadow.getElementById('pillDot');
    dom.pillText = shadow.getElementById('pillText');
    dom.panel = shadow.getElementById('panel');
    dom.verTag = shadow.getElementById('verTag');
    dom.siteBadge = shadow.getElementById('siteBadge');
    dom.btnDock = shadow.getElementById('btnDock');
    dom.btnScan = shadow.getElementById('btnScan');
    dom.btnClose = shadow.getElementById('btnClose');
    dom.selFormat = shadow.getElementById('selFormat');
    dom.selDelay = shadow.getElementById('selDelay');
    dom.chkSubfolder = shadow.getElementById('chkSubfolder');
    dom.chkSkipDup = shadow.getElementById('chkSkipDup');
    dom.audioModeRow = shadow.getElementById('audioModeRow');
    dom.selAudioMode = shadow.getElementById('selAudioMode');
    dom.lblTrimSilence = shadow.getElementById('lblTrimSilence');
    dom.chkTrimSilence = shadow.getElementById('chkTrimSilence');
    dom.dirPickerRow = shadow.getElementById('dirPickerRow');
    dom.btnPickDir = shadow.getElementById('btnPickDir');
    dom.btnUseLastDir = shadow.getElementById('btnUseLastDir');
    dom.btnClearDir = shadow.getElementById('btnClearDir');
    dom.btnOpenDir = shadow.getElementById('btnOpenDir');
    dom.projectRow = shadow.getElementById('projectRow');
    dom.txtProject = shadow.getElementById('txtProject');
    dom.btnUseLastProj = shadow.getElementById('btnUseLastProj');
    dom.pathPreview = shadow.getElementById('pathPreview');

    if (dom.verTag) dom.verTag.textContent = `v${EXT_VERSION}`;
    if (typeof window.showDirectoryPicker !== 'function' && dom.btnPickDir) {
      dom.btnPickDir.classList.add('hidden');
    }
    dom.txtFilter = shadow.getElementById('txtFilter');
    dom.btnScrollScan = shadow.getElementById('btnScrollScan');
    dom.btnAll = shadow.getElementById('btnAll');
    dom.btnUndone = shadow.getElementById('btnUndone');
    dom.btnNone = shadow.getElementById('btnNone');
    dom.btnStart = shadow.getElementById('btnStart');
    dom.btnStop = shadow.getElementById('btnStop');
    dom.reloadBanner = shadow.getElementById('reloadBanner');
    dom.btnReloadPage = shadow.getElementById('btnReloadPage');
    dom.batchProgWrap = shadow.getElementById('batchProgWrap');
    dom.batchProgText = shadow.getElementById('batchProgText');
    dom.batchProgFill = shadow.getElementById('batchProgFill');
    dom.list = shadow.getElementById('list');
    dom.logEl = shadow.getElementById('log');

    dom.pill.addEventListener('click', () => {
      state.open = true;
      rescan(true);
    });
    dom.btnClose.addEventListener('click', () => {
      state.open = false;
      render();
    });
    dom.btnDock.addEventListener('click', () => {
      state.dockSide = (state.tempDodgeSide || state.dockSide) === 'right' ? 'left' : 'right';
      state.tempDodgeSide = null;
      applyPanelDockSide();
    });
    dom.btnScan.addEventListener('click', () => rescan(true));
    dom.btnScrollScan.addEventListener('click', () => autoScrollAndScan());

    dom.selFormat.addEventListener('change', async () => {
      if (state.site === 'flow-music') {
        await saveSettings({ flowMusicFormat: dom.selFormat.value });
      } else if (state.site === 'google-flow') {
        await saveSettings({ googleFlowQuality: dom.selFormat.value });
      }
      rescan(true);
    });

    dom.selDelay.addEventListener('change', () => {
      saveSettings({ delayMs: Number(dom.selDelay.value) || 1800 });
    });

    dom.chkSubfolder.addEventListener('change', () => {
      saveSettings({ useSubfolder: dom.chkSubfolder.checked });
      render();
    });

    dom.chkSkipDup.addEventListener('change', () => {
      saveSettings({ skipDuplicates: dom.chkSkipDup.checked });
    });

    dom.selAudioMode.addEventListener('change', () => {
      saveSettings({ googleFlowAudioMode: dom.selAudioMode.value });
      render();
    });

    dom.chkTrimSilence.addEventListener('change', () => {
      saveSettings({ trimSilence: dom.chkTrimSilence.checked });
    });

    dom.btnPickDir.addEventListener('click', () => pickCustomDirectory());
    dom.btnUseLastDir.addEventListener('click', () => useLastCustomDirectory());
    dom.btnClearDir.addEventListener('click', () => clearCustomDirectory());
    dom.btnOpenDir.addEventListener('click', () => openCurrentDirectory());

    dom.txtProject.addEventListener('input', () => {
      setProjectFolderForCurrentPage(dom.txtProject.value);
      updatePathPreview();
    });

    dom.btnUseLastProj.addEventListener('click', () => {
      if (!state.lastProjectFolder) return;
      dom.txtProject.value = state.lastProjectFolder;
      setProjectFolderForCurrentPage(state.lastProjectFolder);
      render();
    });

    dom.txtFilter.addEventListener('input', () => {
      state.filterText = dom.txtFilter.value;
      render();
    });

    dom.btnAll.addEventListener('click', () => {
      getFilteredItems().forEach((it) => (it.checked = true));
      render();
    });
    dom.btnUndone.addEventListener('click', () => {
      getFilteredItems().forEach((it) => (it.checked = it.status !== 'done' && it.status !== 'skipped'));
      render();
    });
    dom.btnNone.addEventListener('click', () => {
      getFilteredItems().forEach((it) => (it.checked = false));
      render();
    });

    dom.btnStart.addEventListener('click', () => runBatchQueue());
    dom.btnStop.addEventListener('click', () => {
      state.stopRequested = true;
      setLog('正在当前条结束后停止...');
    });
    dom.btnReloadPage.addEventListener('click', () => location.reload());
  }

  function updatePathPreview() {
    if (!dom.pathPreview) return;
    const sub = resolveTargetSubfolder();
    if (state.customDirHandle) {
      const name = state.customDirHandle.name;
      dom.pathPreview.textContent = (state.settings.useSubfolder && sub)
        ? `直写目录: 📁 ${name}/${sub}/`
        : `直写目录: 📁 ${name}/（平铺写入）`;
    } else {
      dom.pathPreview.textContent = sub ? `保存到: Downloads/${sub}/` : '保存到: Downloads/（不建子目录）';
    }
    dom.pathPreview.title = dom.pathPreview.textContent;
  }

  function render() {
    if (!dom.panel) return;

    dom.pill.classList.toggle('hidden', state.open);
    dom.panel.classList.toggle('hidden', !state.open);

    dom.pillDot.classList.toggle('running', state.running);
    dom.pillText.textContent = state.running
      ? `FlowDrop · 下载中 (${state.items.filter((i) => i.status === 'done').length}/${state.items.length})`
      : `FlowDrop · ${state.items.length} 项`;

    const badgeText =
      state.site === 'flow-music' ? 'Flow Music' :
      state.site === 'google-flow' ? 'Google Flow' : '通用模式';
    dom.siteBadge.textContent = badgeText;

    // Populate format/quality select only when site changes
    if (dom.selFormat.dataset.site !== state.site) {
      dom.selFormat.dataset.site = state.site;
      dom.selFormat.innerHTML = '';
      if (state.site === 'flow-music') {
        dom.selFormat.innerHTML = `
          <option value="wav">WAV 无损</option>
          <option value="mp3">MP3</option>
        `;
        dom.selFormat.value = state.settings.flowMusicFormat || 'wav';
        dom.selFormat.classList.remove('hidden');
      } else if (state.site === 'google-flow') {
        dom.selFormat.innerHTML = `
          <option value="720p">720p 原始尺寸 (免点数)</option>
          <option value="1080p">1080p 高清</option>
          <option value="gif">270p GIF</option>
        `;
        dom.selFormat.value = state.settings.googleFlowQuality || '720p';
        dom.selFormat.classList.remove('hidden');
      } else {
        dom.selFormat.classList.add('hidden');
      }
    }

    dom.selDelay.value = String(state.settings.delayMs || 1800);
    dom.chkSubfolder.checked = state.settings.useSubfolder !== false;
    dom.chkSkipDup.checked = state.settings.skipDuplicates !== false;

    // Google Flow audio conversion controls
    const isGfVideo = state.site === 'google-flow' && (state.settings.googleFlowQuality || '720p') !== 'gif';
    dom.audioModeRow.classList.toggle('hidden', !isGfVideo);
    if (isGfVideo) {
      const mode = state.settings.googleFlowAudioMode || 'mp4_and_wav';
      dom.selAudioMode.value = mode;
      dom.chkTrimSilence.checked = Boolean(state.settings.trimSilence);
      dom.lblTrimSilence.classList.toggle('hidden', mode === 'mp4_only');
    }

    // Custom directory picker state
    const hasDir = Boolean(state.customDirHandle);
    dom.btnPickDir.classList.toggle('active', hasDir);
    dom.btnPickDir.disabled = state.running;
    dom.btnPickDir.textContent = hasDir
      ? `📁 ${state.customDirHandle.name}（点击更换）`
      : '📁 选择本地保存目录（可选）';
    dom.btnClearDir.classList.toggle('hidden', !hasDir);
    dom.btnClearDir.disabled = state.running;
    const showLastDir = Boolean(!hasDir && state.lastDirHandle);
    dom.btnUseLastDir.classList.toggle('hidden', !showLastDir);
    if (showLastDir) {
      dom.btnUseLastDir.textContent = `用「${state.lastDirHandle.name.slice(0, 10)}」`;
      dom.btnUseLastDir.disabled = state.running;
    }

    // Hide Downloads project-folder input when writing flat into a chosen local folder
    const hideProjectRow = hasDir && !state.settings.useSubfolder;
    dom.projectRow.classList.toggle('hidden', hideProjectRow);

    if (document.activeElement !== dom.txtProject && dom.txtProject.value !== state.projectFolder) {
      dom.txtProject.value = state.projectFolder;
    }
    const showLastBtn = Boolean(state.lastProjectFolder && state.lastProjectFolder !== state.projectFolder);
    dom.btnUseLastProj.classList.toggle('hidden', !showLastBtn);
    if (showLastBtn) {
      dom.btnUseLastProj.textContent = `用「${state.lastProjectFolder.slice(0, 10)}」`;
    }
    updatePathPreview();

    const filtered = getFilteredItems();
    const selectedCount = filtered.filter((it) => it.checked).length;

    dom.btnStart.textContent = `一键下载 (${selectedCount})`;
    dom.btnStart.disabled = state.running || selectedCount === 0;
    dom.btnStart.classList.toggle('hidden', state.running);
    dom.btnStop.classList.toggle('hidden', !state.running);
    dom.btnScrollScan.disabled = state.running;
    dom.btnScan.disabled = state.running;
    if (dom.reloadBanner) {
      dom.reloadBanner.classList.toggle('hidden', !state.contextInvalidated);
    }

    dom.list.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = state.items.length
        ? '没有匹配筛选条件的条目'
        : '暂未扫描到可下载条目。\n请等待页面加载完成，或点击右上角「扫描」/「滚动扫全页」。';
      dom.list.appendChild(empty);
    } else {
      for (const item of filtered) {
        const row = document.createElement('div');
        row.className = 'item';
        row.dataset.itemId = item.id;

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = !!item.checked;
        chk.disabled = state.running;
        chk.addEventListener('change', () => {
          item.checked = chk.checked;
          render();
        });

        const info = document.createElement('div');
        info.className = 'item-info';

        const t = document.createElement('div');
        t.className = 'item-title';
        t.title = item.title;
        t.textContent = item.title;
        info.appendChild(t);

        const s = document.createElement('div');
        s.className = 'item-sub';
        s.textContent = item.subtitle || '';
        info.appendChild(s);

        if (item.status === 'downloading') {
          const pWrap = document.createElement('div');
          pWrap.className = 'item-prog-wrap';

          const track = document.createElement('div');
          track.className = 'item-prog-track';

          const fill = document.createElement('div');
          fill.className = 'item-prog-fill';
          if (typeof item.progressPercent === 'number') {
            fill.style.width = `${item.progressPercent}%`;
          } else {
            fill.classList.add('indeterminate');
          }
          track.appendChild(fill);

          const lbl = document.createElement('div');
          lbl.className = 'item-prog-label';
          lbl.textContent = item.progressLabel || '下载中...';

          pWrap.appendChild(track);
          pWrap.appendChild(lbl);
          info.appendChild(pWrap);
        }

        if (item.skipNote) {
          const n = document.createElement('div');
          n.className = 'item-note';
          n.textContent = `⏭ ${item.skipNote}`;
          info.appendChild(n);
        }

        if (item.error) {
          const e = document.createElement('div');
          e.className = 'item-err';
          e.textContent = item.error;
          info.appendChild(e);
        }

        const st = document.createElement('span');
        st.className = `st st-${item.status}`;
        st.textContent =
          item.status === 'done' ? '✓ 已下' :
          item.status === 'skipped' ? '⏭ 跳过' :
          item.status === 'downloading'
            ? (typeof item.progressPercent === 'number' ? `${item.progressPercent}%` : '下载中')
            : item.status === 'error' ? '失败' : '';

        const miniBtn = document.createElement('button');
        miniBtn.className = 'mini-dl';
        miniBtn.textContent = '⬇';
        miniBtn.title = '单独下载这一条';
        miniBtn.disabled = state.running;
        miniBtn.addEventListener('click', () => runBatchQueue([item]));

        row.appendChild(chk);
        row.appendChild(info);
        if (st.textContent) row.appendChild(st);
        row.appendChild(miniBtn);
        dom.list.appendChild(row);
      }
    }

    updateProgressBarsOnly();
    dom.logEl.textContent = state.logText;
  }

  // ---- SPA Route Watcher (handles URL/path/project switches automatically) ----
  function watchUrlChanges() {
    const onRouteChange = () => {
      if (location.href !== state.lastUrl) {
        state.lastUrl = location.href;
        // Wait briefly for SPA DOM to render new session/project
        setTimeout(() => {
          if (!state.running) rescan(false);
        }, 900);
      }
    };

    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = function (...args) {
      const r = origPush.apply(this, args);
      onRouteChange();
      return r;
    };
    history.replaceState = function (...args) {
      const r = origReplace.apply(this, args);
      onRouteChange();
      return r;
    };
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', onRouteChange);
    setInterval(onRouteChange, 1200);
  }

  // ---- Message Listeners ----
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'TOGGLE_PANEL') {
      state.open = !state.open;
      if (state.open) rescan(true);
      else render();
      sendResponse({ ok: true, open: state.open });
      return;
    }

    if (msg.type === 'GET_PAGE_STATUS') {
      rescan(true);
      sendResponse({
        ok: true,
        site: state.site,
        count: state.items.length,
        running: state.running,
        url: location.href
      });
      return;
    }

    if (msg.type === 'DOWNLOAD_STARTED') {
      if (state.activeItem) {
        setItemProgress(state.activeItem, null, '已开始写入磁盘...');
      }
      if (state.pendingDownloadWaiter) state.pendingDownloadWaiter.onStart(msg);
      return;
    }

    if (msg.type === 'DOWNLOAD_PROGRESS') {
      if (state.activeItem && state.activeItem.status === 'downloading') {
        const rec = formatBytes(msg.bytesReceived);
        if (typeof msg.percent === 'number' && msg.totalBytes > 0) {
          const tot = formatBytes(msg.totalBytes);
          setItemProgress(state.activeItem, msg.percent, `${msg.percent}% · ${rec} / ${tot}`);
        } else {
          setItemProgress(state.activeItem, null, `已接收 ${rec}...`);
        }
      }
      return;
    }

    if (msg.type === 'DOWNLOAD_FINISHED') {
      if (state.activeItem && msg.state === 'complete') {
        setItemProgress(state.activeItem, 100, '100% · 已完成');
      }
      if (state.pendingDownloadWaiter) state.pendingDownloadWaiter.onFinish(msg);
      return;
    }
  });

  window.addEventListener('__fbd_show_panel__', () => {
    state.open = true;
    rescan(true);
  });

  // ---- Boot ----
  (async () => {
    await loadPersisted();
    await syncCustomDirForCurrentPage();
    mountUI();
    watchUrlChanges();
    pingPageHook();
    // Delay initial scan slightly so SPA hydrated content is present
    setTimeout(() => rescan(false), 1000);
    setTimeout(() => {
      if (state.items.length === 0 && !state.running) rescan(false);
    }, 3000);
  })();
})();
