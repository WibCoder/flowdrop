'use strict';

const CUSTOM_SCRIPT_ID = 'flow-batch-custom-origins';
const CUSTOM_HOOK_SCRIPT_ID = 'flow-batch-custom-origins-hook';
const STORAGE_KEYS = {
  CUSTOM_ORIGINS: 'customOrigins',
  SETTINGS: 'settings',
  HISTORY: 'downloadHistory'
};

const DEFAULT_SETTINGS = {
  useSubfolder: true,
  flowMusicSubfolder: 'FlowMusic',
  googleFlowSubfolder: 'GoogleFlow',
  flowMusicFormat: 'wav',
  googleFlowQuality: '720p',
  googleFlowAudioMode: 'mp4_and_wav', // 'mp4_and_wav' | 'wav_only' | 'mp4_only'
  trimSilence: false,
  skipDuplicates: true,
  delayMs: 1800
};

// Track direct downloads initiated by background.js
const directDownloads = new Map(); // downloadId -> { filename, resolve, tabId, timer }
// Track pending UI-triggered blob downloads per tab
const pendingRoutes = new Map(); // tabId -> { site, subfolder, prefix, preferredExt, expectedTitle, expiresAt }
// Track UI-triggered downloads in flight
const trackedUiDownloads = new Map(); // downloadId -> { tabId, filename }
// Track active progress polling timers
const progressPollers = new Map(); // downloadId -> intervalId
// Track latest download ID per tab (and globally) for "Open Folder" button
const lastDownloadByTab = new Map(); // tabId -> downloadId
let lastGlobalDownloadId = null;

function rememberDownloadId(tabId, downloadId) {
  if (typeof downloadId !== 'number') return;
  lastGlobalDownloadId = downloadId;
  if (typeof tabId === 'number') {
    lastDownloadByTab.set(tabId, downloadId);
  }
}

function startProgressPolling(downloadId, tabId) {
  if (typeof downloadId !== 'number' || typeof tabId !== 'number') return;
  stopProgressPolling(downloadId);
  const poll = () => {
    chrome.downloads.search({ id: downloadId }, (items) => {
      if (chrome.runtime.lastError || !items || !items.length) {
        stopProgressPolling(downloadId);
        return;
      }
      const it = items[0];
      const received = Number(it.bytesReceived) || 0;
      const total = Number(it.totalBytes) || 0;
      const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null;
      chrome.tabs.sendMessage(tabId, {
        type: 'DOWNLOAD_PROGRESS',
        downloadId,
        bytesReceived: received,
        totalBytes: total,
        percent
      }).catch(() => {});
      if (it.state && it.state !== 'in_progress') {
        stopProgressPolling(downloadId);
      }
    });
  };
  poll();
  const id = setInterval(poll, 250);
  progressPollers.set(downloadId, id);
}

function stopProgressPolling(downloadId) {
  const id = progressPollers.get(downloadId);
  if (id !== undefined) {
    clearInterval(id);
    progressPollers.delete(downloadId);
  }
}

function sanitizeSegment(name, fallback = 'item') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  return (cleaned || fallback).slice(0, 120);
}

function normalizeFilename(rawName, preferredExt) {
  let name = String(rawName || '').trim();
  // Strip any leading folder parts Chrome might pass
  const slashIdx = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  if (slashIdx >= 0) name = name.slice(slashIdx + 1);

  // Fix Flow Music's ".AudioFormat.WAV" / ".AudioFormat.MP3" quirk
  name = name.replace(/\.AudioFormat\.(wav|mp3|flac|ogg|m4a)$/i, (_, ext) => '.' + ext.toLowerCase());
  name = sanitizeSegment(name, 'download');

  if (preferredExt) {
    const ext = preferredExt.replace(/^\./, '').toLowerCase();
    if (!new RegExp(`\\.${ext}$`, 'i').test(name)) {
      // Only append if there is no recognized media extension
      if (!/\.(wav|mp3|mp4|webm|gif|m4a|flac|ogg|png|jpg|jpeg|webp)$/i.test(name)) {
        name = `${name}.${ext}`;
      }
    }
  }
  return name;
}

function buildFinalPath(subfolder, filename) {
  const safeFile = sanitizeSegment(filename, 'download');
  if (!subfolder) return safeFile;
  const parts = String(subfolder)
    .split(/[\\/]/)
    .map(p => sanitizeSegment(p, ''))
    .filter(Boolean);
  return parts.length ? `${parts.join('/')}/${safeFile}` : safeFile;
}

async function getSettings() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return Object.assign({}, DEFAULT_SETTINGS, data[STORAGE_KEYS.SETTINGS] || {});
}

async function getCustomOrigins() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.CUSTOM_ORIGINS);
  return Array.isArray(data[STORAGE_KEYS.CUSTOM_ORIGINS]) ? data[STORAGE_KEYS.CUSTOM_ORIGINS] : [];
}

async function syncCustomContentScripts() {
  try {
    const origins = await getCustomOrigins();
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [CUSTOM_SCRIPT_ID, CUSTOM_HOOK_SCRIPT_ID]
    });
    if (existing && existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({
        ids: existing.map(s => s.id)
      });
    }
    if (origins.length > 0) {
      await chrome.scripting.registerContentScripts([
        {
          id: CUSTOM_HOOK_SCRIPT_ID,
          matches: origins,
          js: ['page_hook.js'],
          runAt: 'document_start',
          world: 'MAIN',
          persistAcrossSessions: true
        },
        {
          id: CUSTOM_SCRIPT_ID,
          matches: origins,
          js: ['content.js'],
          runAt: 'document_idle',
          persistAcrossSessions: true
        }
      ]);
    }
  } catch (err) {
    console.warn('[FlowDrop] syncCustomContentScripts error:', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  syncCustomContentScripts();
});

chrome.runtime.onStartup.addListener(() => {
  syncCustomContentScripts();
});

function matchOriginFromDownload(item) {
  const candidates = [item.referrer, item.url, item.finalUrl].filter(Boolean);
  for (const raw of candidates) {
    try {
      const cleaned = raw.startsWith('blob:') ? raw.slice(5) : raw;
      const u = new URL(cleaned);
      return u.origin;
    } catch (_) {}
  }
  return '';
}

function isTrustedMediaCdn(origin) {
  return /https:\/\/[^/]*(googleusercontent\.com|googleapis\.com|googlevideo\.com|gvt1\.com|flowmusic\.app)$/i.test(origin || '');
}

function findMatchingPendingRoute(item) {
  const now = Date.now();
  const dlOrigin = matchOriginFromDownload(item);
  let matchedTabId = null;
  let matchedRoute = null;

  for (const [tabId, route] of pendingRoutes.entries()) {
    if (route.expiresAt < now) {
      pendingRoutes.delete(tabId);
      continue;
    }
    if (!dlOrigin || !route.origin || route.origin === dlOrigin || isTrustedMediaCdn(dlOrigin)) {
      matchedTabId = tabId;
      matchedRoute = route;
      break;
    }
  }

  if (matchedTabId !== null) {
    // Consume the route so subsequent downloads get their own route
    pendingRoutes.delete(matchedTabId);
    return { tabId: matchedTabId, route: matchedRoute };
  }
  return null;
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Case 1: Direct API download initiated by us
  const directMeta = directDownloads.get(item.id);
  if (directMeta) {
    suggest({
      filename: directMeta.filename,
      conflictAction: 'uniquify'
    });
    return;
  }

  // Case 2: Pending UI-triggered download from our content script
  const pending = findMatchingPendingRoute(item);
  if (pending) {
    const { tabId, route } = pending;
    let baseName = normalizeFilename(item.filename, route.preferredExt);

    // If Flow Music returned a raw UUID filename and we have a better title, rename cleanly
    const uuidOnly = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]+)?$/i;
    if (route.expectedTitle && uuidOnly.test(baseName)) {
      const extMatch = baseName.match(/\.([a-z0-9]+)$/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : (route.preferredExt || 'wav');
      const shortId = baseName.slice(0, 8);
      baseName = `${sanitizeSegment(route.expectedTitle, 'track')}_${shortId}.${ext}`;
    } else if (route.prefix && !baseName.toLowerCase().startsWith(route.prefix.toLowerCase())) {
      baseName = `${sanitizeSegment(route.prefix)}_${baseName}`;
    }

    const finalFilename = buildFinalPath(route.useSubfolder ? route.subfolder : '', baseName);
    trackedUiDownloads.set(item.id, { tabId, filename: finalFilename });
    rememberDownloadId(tabId, item.id);
    startProgressPolling(item.id, tabId);

    chrome.tabs.sendMessage(tabId, {
      type: 'DOWNLOAD_STARTED',
      downloadId: item.id,
      filename: finalFilename
    }).catch(() => {});

    suggest({
      filename: finalFilename,
      conflictAction: 'uniquify'
    });
    return;
  }

  // Case 3: Manual click on known Flow Music / Google Flow pages — optionally route cleanly if subfolder enabled
  const dlOrigin = matchOriginFromDownload(item);
  const isKnownMusic = /flowmusic\.(app|google)$/i.test(dlOrigin.replace(/^https?:\/\/(www\.)?/, ''));
  const isKnownFlow = /^(flow\.google\.com|labs\.google)$/i.test(dlOrigin.replace(/^https?:\/\//, ''));
  if (isKnownMusic || isKnownFlow) {
    getSettings().then(settings => {
      if (!settings.useSubfolder) {
        suggest();
        return;
      }
      const sub = isKnownMusic ? settings.flowMusicSubfolder : settings.googleFlowSubfolder;
      const clean = normalizeFilename(item.filename, isKnownMusic ? 'wav' : '');
      suggest({
        filename: buildFinalPath(sub, clean),
        conflictAction: 'uniquify'
      });
    }).catch(() => suggest());
    return true; // async suggest
  }

  suggest();
});

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta || typeof delta.id !== 'number') return;

  // Handle direct downloads
  const direct = directDownloads.get(delta.id);
  if (direct) {
    const state = delta.state && delta.state.current;
    if (state === 'complete' || state === 'interrupted') {
      stopProgressPolling(delta.id);
      clearTimeout(direct.timer);
      directDownloads.delete(delta.id);
      direct.resolve({
        ok: state === 'complete',
        downloadId: delta.id,
        filename: direct.filename,
        state,
        error: delta.error ? delta.error.current : (state === 'complete' ? null : 'INTERRUPTED')
      });
    }
    return;
  }

  // Handle UI-triggered downloads
  const tracked = trackedUiDownloads.get(delta.id);
  if (tracked) {
    const state = delta.state && delta.state.current;
    if (state === 'complete' || state === 'interrupted') {
      stopProgressPolling(delta.id);
      trackedUiDownloads.delete(delta.id);
      chrome.tabs.sendMessage(tracked.tabId, {
        type: 'DOWNLOAD_FINISHED',
        downloadId: delta.id,
        filename: tracked.filename,
        state,
        error: delta.error ? delta.error.current : null
      }).catch(() => {});
    }
  }
});

function startDirectDownload({ url, filename, tabId, timeoutMs = 120000 }) {
  return new Promise((resolve) => {
    chrome.downloads.download(
      {
        url,
        filename,
        saveAs: false,
        conflictAction: 'uniquify'
      },
      (downloadId) => {
        if (chrome.runtime.lastError || typeof downloadId !== 'number') {
          resolve({
            ok: false,
            error: chrome.runtime.lastError ? chrome.runtime.lastError.message : 'DOWNLOAD_START_FAILED'
          });
          return;
        }
        const timer = setTimeout(() => {
          stopProgressPolling(downloadId);
          if (directDownloads.has(downloadId)) {
            directDownloads.delete(downloadId);
            resolve({ ok: true, downloadId, filename, state: 'in_progress_timeout' });
          }
        }, timeoutMs);

        directDownloads.set(downloadId, { filename, resolve, tabId, timer });
        rememberDownloadId(tabId, downloadId);
        startProgressPolling(downloadId, tabId);
      }
    );
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'DOWNLOAD_DIRECT') {
    const tabId = sender.tab ? sender.tab.id : null;
    const finalName = buildFinalPath(msg.useSubfolder ? msg.subfolder : '', msg.filename);
    startDirectDownload({
      url: msg.url,
      filename: finalName,
      tabId
    }).then(sendResponse);
    return true;
  }

  if (msg.type === 'SET_PENDING_ROUTE') {
    const tabId = sender.tab ? sender.tab.id : msg.tabId;
    if (typeof tabId === 'number') {
      pendingRoutes.set(tabId, {
        site: msg.site || 'generic',
        origin: msg.origin || '',
        useSubfolder: msg.useSubfolder !== false,
        subfolder: msg.subfolder || '',
        prefix: msg.prefix || '',
        preferredExt: msg.preferredExt || '',
        expectedTitle: msg.expectedTitle || '',
        expiresAt: Date.now() + (msg.ttlMs || 30000)
      });
    }
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'CLEAR_PENDING_ROUTE') {
    const tabId = sender.tab ? sender.tab.id : msg.tabId;
    if (typeof tabId === 'number') pendingRoutes.delete(tabId);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'GET_SETTINGS') {
    getSettings().then(settings => sendResponse({ ok: true, settings }));
    return true;
  }

  if (msg.type === 'SAVE_SETTINGS') {
    getSettings().then(async (cur) => {
      const merged = Object.assign({}, cur, msg.settings || {});
      await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: merged });
      sendResponse({ ok: true, settings: merged });
    });
    return true;
  }

  if (msg.type === 'REGISTER_CUSTOM_ORIGIN') {
    (async () => {
      try {
        const pattern = msg.originPattern;
        if (!pattern || !/^https:\/\/[^/]+\/\*$/.test(pattern)) {
          sendResponse({ ok: false, error: '无效的域名格式，需为 https://domain/*' });
          return;
        }
        const cur = await getCustomOrigins();
        if (!cur.includes(pattern)) {
          cur.push(pattern);
          await chrome.storage.local.set({ [STORAGE_KEYS.CUSTOM_ORIGINS]: cur });
        }
        await syncCustomContentScripts();

        if (typeof msg.tabId === 'number') {
          await chrome.scripting.executeScript({
            target: { tabId: msg.tabId },
            files: ['page_hook.js'],
            world: 'MAIN'
          });
          await chrome.scripting.executeScript({
            target: { tabId: msg.tabId },
            files: ['content.js']
          });
        }
        sendResponse({ ok: true, origins: cur });
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    })();
    return true;
  }

  if (msg.type === 'UNREGISTER_CUSTOM_ORIGIN') {
    (async () => {
      try {
        const pattern = msg.originPattern;
        const cur = await getCustomOrigins();
        const next = cur.filter(o => o !== pattern);
        await chrome.storage.local.set({ [STORAGE_KEYS.CUSTOM_ORIGINS]: next });
        await syncCustomContentScripts();
        sendResponse({ ok: true, origins: next });
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    })();
    return true;
  }

  if (msg.type === 'LIST_CUSTOM_ORIGINS') {
    getCustomOrigins().then(origins => sendResponse({ ok: true, origins }));
    return true;
  }

  if (msg.type === 'CHECK_DOWNLOAD_EXISTS') {
    const relTarget = buildFinalPath(msg.useSubfolder ? msg.subfolder : '', msg.filename || '');
    const normSuffix = '/' + relTarget.replace(/\\/g, '/').toLowerCase();
    const baseLower = '/' + sanitizeSegment(msg.filename || '', '').toLowerCase();
    const matchAnyFolder = Boolean(msg.matchAnyFolder);

    chrome.downloads.search({ state: 'complete', exists: true, limit: 1000 }, (items) => {
      if (chrome.runtime.lastError || !Array.isArray(items)) {
        sendResponse({ ok: true, exists: false });
        return;
      }
      const hit = items.find((it) => {
        if (!it || !it.filename || it.exists === false) return false;
        if (typeof it.fileSize === 'number' && it.fileSize <= 0) return false;
        const p = '/' + String(it.filename).replace(/\\/g, '/').toLowerCase();
        if (p.endsWith(normSuffix)) return true;
        if (matchAnyFolder && baseLower.length > 2 && p.endsWith(baseLower)) return true;
        return false;
      });
      if (hit) {
        const cleanHit = String(hit.filename).replace(/\\/g, '/').split('/').pop();
        sendResponse({ ok: true, exists: true, filename: cleanHit, fullPath: hit.filename, fileSize: hit.fileSize || 0 });
      } else {
        sendResponse({ ok: true, exists: false });
      }
    });
    return true;
  }

  if (msg.type === 'OPEN_DOWNLOAD_FOLDER') {
    const tabId = sender.tab ? sender.tab.id : msg.tabId;
    const candidateId = (typeof tabId === 'number' && lastDownloadByTab.get(tabId)) || lastGlobalDownloadId;
    if (typeof candidateId === 'number') {
      chrome.downloads.search({ id: candidateId }, (items) => {
        if (!chrome.runtime.lastError && items && items.length && items[0].exists !== false) {
          chrome.downloads.show(candidateId);
          sendResponse({ ok: true, mode: 'item' });
        } else {
          chrome.downloads.showDefaultFolder();
          sendResponse({ ok: true, mode: 'default' });
        }
      });
      return true;
    }
    chrome.downloads.showDefaultFolder();
    sendResponse({ ok: true, mode: 'default' });
    return;
  }

  if (msg.type === 'INJECT_INTO_TAB') {
    (async () => {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: msg.tabId },
          files: ['page_hook.js'],
          world: 'MAIN'
        });
        await chrome.scripting.executeScript({
          target: { tabId: msg.tabId },
          files: ['content.js']
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    })();
    return true;
  }
});
