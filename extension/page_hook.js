(() => {
  'use strict';

  if (window.__FLOWDROP_PAGE_HOOK_LOADED__) return;
  window.__FLOWDROP_PAGE_HOOK_LOADED__ = true;

  const origCreateObjectURL = URL.createObjectURL.bind(URL);
  const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);
  const origAnchorClick = HTMLAnchorElement.prototype.click;

  const blobRegistry = new Map(); // blobUrl -> { blob, createdAt }
  const MAX_REGISTRY = 20;

  let captureState = {
    armed: false,
    reqId: null,
    suppressNative: false,
    expiresAt: 0,
    captured: false
  };

  function isArmed() {
    if (!captureState.armed) return false;
    if (Date.now() > captureState.expiresAt) {
      captureState.armed = false;
      return false;
    }
    return true;
  }

  function pruneRegistry() {
    if (blobRegistry.size <= MAX_REGISTRY) return;
    const entries = Array.from(blobRegistry.entries()).sort((a, b) => a[1].createdAt - b[1].createdAt);
    while (entries.length > MAX_REGISTRY) {
      const [oldUrl] = entries.shift();
      blobRegistry.delete(oldUrl);
    }
  }

  function sendCapturedBlob(blob, filename, source) {
    if (!blob || !(blob instanceof Blob)) return;
    const reqId = captureState.reqId;
    captureState.captured = true;
    captureState.armed = false;

    blob.arrayBuffer().then((buffer) => {
      window.postMessage(
        {
          __flowdrop: true,
          type: 'FBD_BLOB_CAPTURED',
          reqId,
          filename: filename || '',
          mimeType: blob.type || '',
          size: blob.size || buffer.byteLength,
          source,
          buffer
        },
        '*',
        [buffer]
      );
    }).catch((err) => {
      window.postMessage(
        {
          __flowdrop: true,
          type: 'FBD_BLOB_ERROR',
          reqId,
          error: String(err && err.message ? err.message : err)
        },
        '*'
      );
    });
  }

  URL.createObjectURL = function (obj) {
    const url = origCreateObjectURL(obj);
    try {
      if (obj instanceof Blob) {
        blobRegistry.set(url, { blob: obj, createdAt: Date.now() });
        pruneRegistry();
      }
    } catch (_) {}
    return url;
  };

  URL.revokeObjectURL = function (url) {
    // Delay registry cleanup slightly so async click handlers can still read the Blob
    setTimeout(() => {
      blobRegistry.delete(url);
    }, 8000);
    return origRevokeObjectURL(url);
  };

  HTMLAnchorElement.prototype.click = function () {
    try {
      if (isArmed()) {
        const href = this.getAttribute('href') || this.href || '';
        if (href.startsWith('blob:')) {
          const entry = blobRegistry.get(href);
          if (entry && entry.blob && entry.blob.size > 0) {
            const filename = this.getAttribute('download') || this.download || '';
            const suppress = captureState.suppressNative;
            sendCapturedBlob(entry.blob, filename, 'anchor-click');
            if (suppress) {
              // Suppress native browser download into Downloads when FlowDrop writes directly
              return;
            }
          }
        }
      }
    } catch (_) {}
    return origAnchorClick.apply(this, arguments);
  };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || !ev.data.__flowdrop) return;
    const msg = ev.data;

    if (msg.type === 'FBD_ARM_CAPTURE') {
      captureState = {
        armed: true,
        reqId: msg.reqId || String(Date.now()),
        suppressNative: Boolean(msg.suppressNative),
        expiresAt: Date.now() + (Number(msg.ttlMs) || 35000),
        captured: false
      };
      return;
    }

    if (msg.type === 'FBD_DISARM_CAPTURE') {
      captureState.armed = false;
      captureState.reqId = null;
      return;
    }

    if (msg.type === 'FBD_PING_HOOK') {
      window.postMessage({ __flowdrop: true, type: 'FBD_PONG_HOOK' }, '*');
    }
  });
})();
