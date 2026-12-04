
let activeTabId = null;
let controlApproved = false;
let debuggerAttached = false;

const OFFSCREEN_URL = 'capture/offscreen.html';

function generateRoomId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  return Array.from(bytes, byte =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

async function getPersistentRoomId() {
  const stored = await chrome.storage.local.get(['persistentRoomId']);

  if (
    typeof stored.persistentRoomId === 'string' &&
    /^[a-f0-9]{32}$/i.test(stored.persistentRoomId)
  ) {
    return stored.persistentRoomId;
  }

  const roomId = generateRoomId();

  await chrome.storage.local.set({
    persistentRoomId: roomId
  });

  return roomId;
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });

  if (contexts.length > 0) return;

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification:
      'Capture the selected tab and maintain the WebRTC sharing session.'
  });
}

async function startSharing(tabId) {
  activeTabId = tabId;

  await chrome.storage.local.set({
    sharing: false,
    sharingState: 'starting',
    lastError: ''
  });

  try {
    const settings = await chrome.storage.local.get(['serverUrl']);
    const roomId = await getPersistentRoomId();

    const serverUrl = (
      settings.serverUrl || 'http://localhost:3000'
    ).replace(/\/+$/, '');

    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/content.js']
      });
    } catch (error) {
      console.warn('Content script injection:', error.message);
    }

    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: tabId
    });

    await ensureOffscreen();

    await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'START_HOST',
      streamId,
      tabId,
      serverUrl,
      roomId
    });

  } catch (error) {
    activeTabId = null;

    await chrome.storage.local.set({
      sharing: false,
      sharingState: 'error',
      lastError: error.message || 'Could not start sharing.'
    });

    throw error;
  }
}

async function stopSharing() {
  try {
    await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'STOP_HOST'
    });
  } catch (error) {
    console.warn('Offscreen stop:', error.message);
  }

  await detachDebugger();

  if (activeTabId !== null) {
    try {
      await chrome.tabs.sendMessage(activeTabId, {
        type: 'CS_CONTROL_STATE',
        enabled: false
      });
    } catch {}
  }

  activeTabId = null;
  controlApproved = false;

  await chrome.storage.local.set({
    sharing: false,
    sharingState: 'idle'
  });
}

async function attachDebugger() {
  if (activeTabId === null || debuggerAttached) return;

  await chrome.debugger.attach(
    { tabId: activeTabId },
    '1.3'
  );

  debuggerAttached = true;
  controlApproved = true;

  try {
    await chrome.tabs.sendMessage(activeTabId, {
      type: 'CS_CONTROL_STATE',
      enabled: true
    });
  } catch {}
}

async function detachDebugger() {
  if (debuggerAttached && activeTabId !== null) {
    try {
      await chrome.debugger.detach({
        tabId: activeTabId
      });
    } catch {}
  }

  debuggerAttached = false;
  controlApproved = false;
}

async function handleRemoteInput(msg) {
  if (
    !controlApproved ||
    !debuggerAttached ||
    activeTabId === null
  ) {
    return { ok: false, error: 'Remote control is not approved.' };
  }

  const { action, x, y, deltaY } = msg;

  if (action === 'click') {
    await chrome.debugger.sendCommand(
      { tabId: activeTabId },
      'Input.dispatchMouseEvent',
      {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        clickCount: 1
      }
    );

    await chrome.debugger.sendCommand(
      { tabId: activeTabId },
      'Input.dispatchMouseEvent',
      {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        clickCount: 1
      }
    );

  } else if (action === 'scroll') {
    await chrome.debugger.sendCommand(
      { tabId: activeTabId },
      'Input.dispatchMouseEvent',
      {
        type: 'mouseWheel',
        x,
        y,
        deltaX: 0,
        deltaY: Number(deltaY || 0)
      }
    );
  }

  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.type === 'OFFSCREEN_REMOTE_CURSOR') {
    if (activeTabId !== null) {
      chrome.tabs.sendMessage(activeTabId, {
        type: 'CS_REMOTE_CURSOR',
        x: msg.x,
        y: msg.y,
        visible: msg.visible
      }).catch(error => {
        console.warn('Cursor forwarding failed:', error.message);
      });
    }

    return false;
  }

  if (msg.type === 'OFFSCREEN_ROOM_CREATED') {
    chrome.storage.local.set({
      lastViewerUrl: msg.viewerUrl || '',
      lastRoom: msg.room || '',
      sharing: true,
      sharingState: 'active',
      lastError: ''
    }).catch(console.error);

    return false;
  }

  if (msg.type === 'OFFSCREEN_CONNECTING') {
    chrome.storage.local.set({
      sharingState: 'connecting',
      lastError: ''
    }).catch(console.error);

    return false;
  }

  if (msg.type === 'OFFSCREEN_ERROR') {
    chrome.storage.local.set({
      sharing: false,
      sharingState: 'error',
      lastError: msg.error || 'Unknown startup error.'
    }).catch(console.error);

    return false;
  }

  if (msg.type === 'OFFSCREEN_ENDED') {
    chrome.storage.local.set({
      sharing: false,
      sharingState: 'idle'
    }).catch(console.error);

    detachDebugger().catch(console.error);

    return false;
  }

  if (msg.type === 'OFFSCREEN_CONTROL_REQUEST') {
    if (activeTabId !== null) {
      chrome.tabs.sendMessage(activeTabId, {
        type: 'CS_CONTROL_REQUEST'
      }).catch(() => {});
    }

    return false;
  }

  if (msg.type === 'OFFSCREEN_REMOTE_INPUT') {
    if (controlApproved) {
      handleRemoteInput(msg).catch(error => {
        console.error('Remote input failed:', error);
      });
    }

    return false;
  }

  const handled = [
    'START_SHARING',
    'STOP_SHARING',
    'HOST_APPROVE_CONTROL',
    'HOST_DENY_CONTROL',
    'HOST_REVOKE_CONTROL',
    'REMOTE_INPUT'
  ];

  if (!handled.includes(msg.type)) {
    return false;
  }

  if (msg.target === 'offscreen') {
    return false;
  }

  (async () => {
    switch (msg.type) {

      case 'START_SHARING': {
        const [tab] = await chrome.tabs.query({
          active: true,
          currentWindow: true
        });

        if (!tab?.id) {
          throw new Error('No active tab found.');
        }

        await startSharing(tab.id);

        sendResponse({ ok: true });
        break;
      }

      case 'STOP_SHARING': {
        await stopSharing();

        sendResponse({ ok: true });
        break;
      }

      case 'HOST_APPROVE_CONTROL': {
        await attachDebugger();

        sendResponse({ ok: true });
        break;
      }

      case 'HOST_DENY_CONTROL':
      case 'HOST_REVOKE_CONTROL': {
        await detachDebugger();

        sendResponse({ ok: true });
        break;
      }

      case 'REMOTE_INPUT': {
        const result = await handleRemoteInput(msg);

        sendResponse(result);
        break;
      }
    }

  })().catch(async error => {
    const message =
      error?.message || 'Could not complete the requested action.';

    console.error('ScreenBridge background error:', error);

    if (msg.type === 'START_SHARING') {
      await chrome.storage.local.set({
        sharing: false,
        sharingState: 'error',
        lastError: message
      }).catch(console.error);
    }

    sendResponse({
      ok: false,
      error: message
    });
  });

  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  if (tabId === activeTabId) {
    stopSharing().catch(console.error);
  }
});

chrome.debugger.onDetach.addListener(source => {
  if (source.tabId === activeTabId) {
    debuggerAttached = false;
    controlApproved = false;
  }
});
