
let stream = null;
let pc = null;
let ws = null;
let channel = null;
let currentRoom = null;
let serverUrl = 'http://localhost:3000';
let tabId = null;
let lastViewport = { width: 1, height: 1 };
let startupFailed = false;
let roomCreated = false;
let roomTimeout = null;
let heartbeatTimer = null;

function signalUrl(role, room) {
  const u = new URL(serverUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/signal';
  u.search = `?role=${role}${room ? `&room=${encodeURIComponent(room)}` : ''}`;
  return u.toString();
}

function sendSignal(obj) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function startHeartbeat() {
  stopHeartbeat();
  sendSignal({ type: 'heartbeat' });

  heartbeatTimer = setInterval(() => {
    sendSignal({ type: 'heartbeat' });
  }, 5 * 60 * 1000);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function sendData(obj) {
  if (channel?.readyState === 'open') {
    channel.send(JSON.stringify(obj));
  }
}

function notify(type, extra = {}) {
  try {
    const result = chrome.runtime.sendMessage({ type, ...extra });

    result?.catch?.(error => {
      console.warn('Runtime message failed:', error);
    });
  } catch (error) {
    console.warn('Runtime notification failed:', error);
  }
}

function failStartup(message) {
  if (startupFailed || roomCreated) return;

  startupFailed = true;
  stopHeartbeat();

  if (roomTimeout) {
    clearTimeout(roomTimeout);
    roomTimeout = null;
  }

  console.error('ScreenBridge startup error:', message);
  notify('OFFSCREEN_ERROR', { error: message });

  try {
    ws?.close();
  } catch {}

  try {
    pc?.close();
  } catch {}

  try {
    stream?.getTracks().forEach(track => track.stop());
  } catch {}

  ws = null;
  pc = null;
  stream = null;
  channel = null;
}

async function startHost(
  streamId,
  targetTabId,
  configuredServerUrl,
  configuredRoomId
) {
  if (stream || ws) {
    throw new Error('A sharing session is already running.');
  }

  startupFailed = false;
  roomCreated = false;
  currentRoom = null;
  tabId = targetTabId;

  serverUrl = (
    configuredServerUrl || 'http://localhost:3000'
  ).replace(/\/+$/, '');

  try {
    const parsedUrl = new URL(serverUrl);

    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Invalid server URL. Use HTTP or HTTPS.');
    }

    if (!streamId) {
      throw new Error('Tab capture stream ID is missing.');
    }

    if (
      typeof configuredRoomId !== 'string' ||
      !/^[a-f0-9]{32}$/i.test(configuredRoomId)
    ) {
      throw new Error('The saved permanent room ID is invalid. Restart the extension.');
    }

    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      }
    });

    stream.getVideoTracks()[0].addEventListener('ended', stopHost);

    notify('OFFSCREEN_CONNECTING');

    ws = new WebSocket(signalUrl('host'));

    roomTimeout = setTimeout(() => {
      failStartup(
        `No room response from ${serverUrl}. Check that the server is running and the Settings URL is correct.`
      );
    }, 12000);

    ws.onopen = () => {
      if (!startupFailed) {
        startHeartbeat();

        sendSignal({
          type: 'room:create',
          room: configuredRoomId
        });
      }
    };

    ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);

        if (msg.type === 'room:created') {
          roomCreated = true;

          if (roomTimeout) {
            clearTimeout(roomTimeout);
            roomTimeout = null;
          }

          currentRoom = msg.room;

          notify('OFFSCREEN_ROOM_CREATED', {
            room: msg.room,
            viewerUrl: msg.viewerUrl
          });

        } else if (msg.type === 'viewer:joined') {
          await createPeer();

        } else if (msg.type === 'signal:answer') {
          await pc?.setRemoteDescription(msg.description);

        } else if (msg.type === 'signal:ice') {
          try {
            await pc?.addIceCandidate(msg.candidate);
          } catch (error) {
            console.warn('ICE candidate error:', error);
          }

        } else if (msg.type === 'room:ended') {
          stopHost();
        }

      } catch (error) {
        console.error('Signal processing error:', error);

        if (!roomCreated) {
          failStartup(`Server response error: ${error.message}`);
        }
      }
    };

    ws.onerror = () => {
      failStartup(
        `Could not connect to ${serverUrl}. Check that the server is running and the Settings URL is correct.`
      );
    };

    ws.onclose = () => {
      stopHeartbeat();

      if (!roomCreated && !startupFailed) {
        failStartup(
          'Server connection closed before the sharing room was created.'
        );
      }
    };

  } catch (error) {
    failStartup(error.message || 'Tab capture failed.');
  }
}

async function createPeer() {
  if (!stream) {
    throw new Error('No active tab capture stream.');
  }

  pc?.close();

  pc = new RTCPeerConnection({
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' }
    ]
  });

  stream.getTracks().forEach(track => {
    pc.addTrack(track, stream);
  });

  channel = pc.createDataChannel('customscreen-control', {
    ordered: false,
    maxRetransmits: 0
  });

  channel.onmessage = event => {
    try {
      handleViewerData(JSON.parse(event.data));
    } catch (error) {
      console.error('Invalid viewer data:', error);
    }
  };

  pc.onicecandidate = event => {
    if (event.candidate) {
      sendSignal({
        type: 'signal:ice',
        candidate: event.candidate
      });
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  sendSignal({
    type: 'signal:offer',
    description: pc.localDescription
  });
}

function handleViewerData(msg) {
  if (msg.type === 'cursor') {
    notify('OFFSCREEN_REMOTE_CURSOR', {
      tabId,
      x: msg.x,
      y: msg.y,
      visible: msg.visible
    });

  } else if (msg.type === 'control:request') {
    notify('OFFSCREEN_CONTROL_REQUEST');

  } else if (
    msg.type === 'control:click' ||
    msg.type === 'control:scroll'
  ) {
    notify('OFFSCREEN_REMOTE_INPUT', {
      action: msg.type === 'control:click' ? 'click' : 'scroll',
      x: msg.x * lastViewport.width,
      y: msg.y * lastViewport.height,
      deltaY: msg.deltaY
    });

  } else if (msg.type === 'control:revoke') {
    notify('HOST_REVOKE_CONTROL');
  }
}

chrome.runtime.onMessage.addListener(msg => {
  if (msg.target === 'offscreen' && msg.type === 'START_HOST') {
    startHost(
      msg.streamId,
      msg.tabId,
      msg.serverUrl,
      msg.roomId
    ).catch(error => {
      failStartup(error.message || 'Host startup failed.');
    });
  }

  if (msg.target === 'offscreen' && msg.type === 'STOP_HOST') {
    stopHost();
  }

  if (msg.type === 'CS_HOST_CURSOR') {
    lastViewport = msg.viewport || lastViewport;

    sendData({
      type: 'cursor',
      x: msg.x,
      y: msg.y,
      visible: msg.visible
    });
  }

  if (msg.type === 'CS_CONTROL_RESULT') {
    sendData({
      type: 'control:result',
      approved: msg.approved
    });
  }

  if (msg.type === 'CS_CONTROL_STATE') {
    sendData({
      type: 'control:state',
      enabled: msg.enabled
    });
  }
});

async function stopHost() {
  stopHeartbeat();

  if (roomTimeout) {
    clearTimeout(roomTimeout);
    roomTimeout = null;
  }

  try {
    sendSignal({ type: 'room:end' });
  } catch {}

  try {
    ws?.close();
  } catch {}

  try {
    pc?.close();
  } catch {}

  try {
    stream?.getTracks().forEach(track => track.stop());
  } catch {}

  ws = null;
  pc = null;
  stream = null;
  channel = null;
  currentRoom = null;
  roomCreated = false;
  startupFailed = false;

  notify('OFFSCREEN_ENDED');
}
