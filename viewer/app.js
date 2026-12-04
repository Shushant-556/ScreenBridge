
const $ = (id) => document.getElementById(id);

const room = new URLSearchParams(location.search).get('room');

let ws = null;
let pc = null;
let dc = null;

let controlGranted = false;
let lastCursorAt = 0;
let reconnecting = false;
let heartbeatTimer = null;

const video = $('video');

// --------------------------------------------------
// STATUS
// --------------------------------------------------

function setStatus(text, connected = false) {
  $('joinStatus').textContent = text;

  $('connection').textContent = connected
    ? 'Connected'
    : 'Waiting';

  $('connection').style.color = connected
    ? '#86efac'
    : '#93c5fd';
}

function showStage() {
  $('join').classList.add('hidden');
  $('stage').classList.remove('hidden');
}

function showVideoOverlay(message) {
  const overlay = $('emptyOverlay');

  overlay.textContent = message;
  overlay.style.display = 'grid';
}

function hideVideoOverlay() {
  $('emptyOverlay').style.display = 'none';
}

// --------------------------------------------------
// HEARTBEAT
// --------------------------------------------------

function startHeartbeat() {
  stopHeartbeat();

  // Send an immediate heartbeat.
  signal({ type: 'heartbeat' });

  // Continue every five minutes.
  heartbeatTimer = setInterval(() => {
    signal({ type: 'heartbeat' });
  }, 5 * 60 * 1000);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

// --------------------------------------------------
// SIGNALING
// --------------------------------------------------

function signal(message) {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function data(message) {
  if (dc?.readyState === 'open') {
    dc.send(JSON.stringify(message));
  }
}

// --------------------------------------------------
// CONNECT TO HOST SESSION
// --------------------------------------------------

function connect() {
  if (!room) {
    setStatus('No room code found. Ask the host for a viewer link.');
    return;
  }

  const proto = location.protocol === 'https:'
    ? 'wss:'
    : 'ws:';

  const wsUrl =
    `${proto}//${location.host}/signal?role=viewer&room=${encodeURIComponent(room)}`;

  console.log('[ScreenBridge] Connecting to:', wsUrl);

  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    console.log('[ScreenBridge] Signaling server connected.');

    startHeartbeat();

    signal({
      type: 'room:join',
      room
    });
  };

  ws.onmessage = async (event) => {
    let message;

    try {
      message = JSON.parse(event.data);
    } catch (error) {
      console.error('[ScreenBridge] Invalid signaling message:', error);
      return;
    }

    console.log('[ScreenBridge] Signal received:', message.type);

    try {
      if (message.type === 'room:joined') {
        setStatus('Joined. Waiting for host video…');

        $('roomLabel').textContent = `Room ${room}`;

        showStage();

      } else if (message.type === 'signal:offer') {
        await handleOffer(message.description);

      } else if (message.type === 'signal:ice') {
        if (pc && message.candidate) {
          try {
            await pc.addIceCandidate(message.candidate);
          } catch (error) {
            console.warn('[ScreenBridge] ICE candidate error:', error);
          }
        }

      } else if (message.type === 'room:ended') {
        setStatus('The host ended this session.');

        showVideoOverlay('Session ended');

        cleanupPeer();

      } else if (message.type === 'room:error') {
        setStatus(message.message || 'Unable to join the room.');

        console.error('[ScreenBridge] Room error:', message.message);
      }

    } catch (error) {
      console.error('[ScreenBridge] Signaling handler error:', error);
      setStatus('Connection error: ' + error.message);
    }
  };

  ws.onerror = (error) => {
    console.error('[ScreenBridge] WebSocket error:', error);
    setStatus('Unable to connect to the sharing server.');
  };

  ws.onclose = () => {
    console.log('[ScreenBridge] Signaling connection closed.');

    stopHeartbeat();

    if (!reconnecting) {
      setStatus('Connection closed.');
    }
  };
}

// --------------------------------------------------
// WEBRTC OFFER
// --------------------------------------------------

async function handleOffer(description) {
  console.log('[ScreenBridge] Host offer received.');

  cleanupPeer();

  await makePeer();

  await pc.setRemoteDescription(description);

  console.log('[ScreenBridge] Remote description applied.');

  const answer = await pc.createAnswer();

  await pc.setLocalDescription(answer);

  signal({
    type: 'signal:answer',
    description: pc.localDescription
  });

  console.log('[ScreenBridge] Answer sent to host.');
}

// --------------------------------------------------
// CREATE PEER CONNECTION
// --------------------------------------------------

async function makePeer() {
  pc = new RTCPeerConnection({
    iceServers: [
      {
        urls: 'stun:stun.l.google.com:19302'
      }
    ]
  });

  console.log('[ScreenBridge] Peer connection created.');

  // Receive host video/audio tracks.

  pc.ontrack = async (event) => {
    console.log(
      '[ScreenBridge] Track received:',
      event.track.kind,
      event.track.readyState
    );

    let incomingStream;

    if (event.streams && event.streams.length > 0) {
      incomingStream = event.streams[0];
    } else {
      incomingStream = video.srcObject instanceof MediaStream
        ? video.srcObject
        : new MediaStream();

      if (!incomingStream.getTracks().includes(event.track)) {
        incomingStream.addTrack(event.track);
      }
    }

    video.srcObject = incomingStream;

    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;

    event.track.onended = () => {
      console.warn('[ScreenBridge] Track ended:', event.track.kind);

      if (event.track.kind === 'video') {
        showVideoOverlay('Host video stream ended.');
        setStatus('Video stream ended.');
      }
    };

    if (event.track.kind === 'video') {
      video.onloadedmetadata = async () => {
        console.log(
          '[ScreenBridge] Video metadata loaded:',
          video.videoWidth,
          'x',
          video.videoHeight
        );

        try {
          await video.play();

          console.log('[ScreenBridge] Video playback started.');

          hideVideoOverlay();
          setStatus('Live video connected.', true);

        } catch (error) {
          console.error('[ScreenBridge] Video playback failed:', error);

          showVideoOverlay('Video received. Click to start playback.');

          setStatus('Video received, but playback was blocked.');
        }
      };

      if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
        try {
          await video.play();

          hideVideoOverlay();
          setStatus('Live video connected.', true);

        } catch (error) {
          console.error('[ScreenBridge] Playback error:', error);

          showVideoOverlay('Click to start video playback.');
        }
      }
    }
  };

  // Receive WebRTC data channel.

  pc.ondatachannel = (event) => {
    dc = event.channel;

    console.log('[ScreenBridge] Data channel received.');

    dc.onopen = () => {
      console.log('[ScreenBridge] Data channel connected.');
    };

    dc.onclose = () => {
      console.log('[ScreenBridge] Data channel closed.');
    };

    dc.onerror = (error) => {
      console.error('[ScreenBridge] Data channel error:', error);
    };

    dc.onmessage = (event) => {
      try {
        handleData(JSON.parse(event.data));
      } catch (error) {
        console.error('[ScreenBridge] Invalid data channel message:', error);
      }
    };
  };

  // ICE candidate exchange.

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      signal({
        type: 'signal:ice',
        candidate: event.candidate
      });
    }
  };

  // Connection state.

  pc.onconnectionstatechange = () => {
    console.log(
      '[ScreenBridge] Peer state:',
      pc.connectionState
    );

    if (pc.connectionState === 'connected') {
      console.log('[ScreenBridge] WebRTC peer connected.');
    }

    if (pc.connectionState === 'failed') {
      setStatus('Connection failed. A TURN relay may be required.');
      showVideoOverlay('WebRTC connection failed.');
    }

    if (pc.connectionState === 'disconnected') {
      setStatus('Video connection interrupted.');
    }

    if (pc.connectionState === 'closed') {
      setStatus('Connection closed.');
    }
  };

  pc.oniceconnectionstatechange = () => {
    console.log(
      '[ScreenBridge] ICE state:',
      pc.iceConnectionState
    );
  };

  pc.onicegatheringstatechange = () => {
    console.log(
      '[ScreenBridge] ICE gathering:',
      pc.iceGatheringState
    );
  };
}

// --------------------------------------------------
// VIDEO PLAYBACK FALLBACK
// --------------------------------------------------

video.addEventListener('click', async () => {
  if (!video.srcObject) {
    console.warn('[ScreenBridge] No video stream available yet.');
    return;
  }

  try {
    await video.play();

    hideVideoOverlay();
    setStatus('Live video connected.', true);

    console.log('[ScreenBridge] Manual playback started.');

  } catch (error) {
    console.error('[ScreenBridge] Manual playback failed:', error);
  }
});

// --------------------------------------------------
// DATA CHANNEL MESSAGES
// --------------------------------------------------

function handleData(message) {

  if (message.type === 'cursor') {
    const element = $('remoteHostCursor');

    element.classList.toggle('hidden', !message.visible);

    if (message.visible) {
      const point = mapPoint(message.x, message.y);

      element.style.left = `${point.x}px`;
      element.style.top = `${point.y}px`;
    }
  }

  else if (message.type === 'control:result') {
    controlGranted = !!message.approved;

    $('requestControl').classList.toggle(
      'hidden',
      controlGranted
    );

    $('revokeControl').classList.toggle(
      'hidden',
      !controlGranted
    );

    $('requestControl').textContent = controlGranted
      ? 'Control enabled'
      : 'Request control';
  }

  else if (message.type === 'control:state') {
    controlGranted = !!message.enabled;

    $('requestControl').classList.toggle(
      'hidden',
      controlGranted
    );

    $('revokeControl').classList.toggle(
      'hidden',
      !controlGranted
    );
  }
}

// --------------------------------------------------
// VIDEO COORDINATE MAPPING
// --------------------------------------------------

function videoPoint(event) {
  const rect = $('videoWrap').getBoundingClientRect();

  const videoWidth = video.videoWidth || rect.width;
  const videoHeight = video.videoHeight || rect.height;

  const scale = Math.min(
    rect.width / videoWidth,
    rect.height / videoHeight
  );

  const renderedWidth = videoWidth * scale;
  const renderedHeight = videoHeight * scale;

  const offsetX = (rect.width - renderedWidth) / 2;
  const offsetY = (rect.height - renderedHeight) / 2;

  const x = (event.clientX - rect.left - offsetX) / renderedWidth;
  const y = (event.clientY - rect.top - offsetY) / renderedHeight;

  const inside =
    event.clientX >= rect.left + offsetX &&
    event.clientX <= rect.left + offsetX + renderedWidth &&
    event.clientY >= rect.top + offsetY &&
    event.clientY <= rect.top + offsetY + renderedHeight;

  return {
    x,
    y,
    inside
  };
}

function mapPoint(x, y) {
  const rect = $('videoWrap').getBoundingClientRect();

  const videoWidth = video.videoWidth || rect.width;
  const videoHeight = video.videoHeight || rect.height;

  const scale = Math.min(
    rect.width / videoWidth,
    rect.height / videoHeight
  );

  const offsetX = (rect.width - videoWidth * scale) / 2;
  const offsetY = (rect.height - videoHeight * scale) / 2;

  return {
    x: offsetX + x * videoWidth * scale,
    y: offsetY + y * videoHeight * scale
  };
}

// --------------------------------------------------
// VIEWER CURSOR
// --------------------------------------------------

$('videoWrap').addEventListener('pointermove', (event) => {
  if (!dc || dc.readyState !== 'open') return;

  const point = videoPoint(event);

  if (!point.inside) return;

  if (
    point.x < 0 ||
    point.x > 1 ||
    point.y < 0 ||
    point.y > 1
  ) {
    return;
  }

  const now = performance.now();

  if (now - lastCursorAt < 25) return;

  lastCursorAt = now;

  data({
    type: 'cursor',
    x: point.x,
    y: point.y,
    visible: true
  });
});

$('videoWrap').addEventListener('pointerleave', () => {
  data({
    type: 'cursor',
    x: 0,
    y: 0,
    visible: false
  });
});

// --------------------------------------------------
// REMOTE CLICK
// --------------------------------------------------

$('videoWrap').addEventListener('click', (event) => {
  if (!controlGranted) return;

  const point = videoPoint(event);

  if (!point.inside) return;

  data({
    type: 'control:click',
    x: point.x,
    y: point.y
  });
});

// --------------------------------------------------
// REMOTE SCROLL
// --------------------------------------------------

$('videoWrap').addEventListener('wheel', (event) => {
  if (!controlGranted) return;

  const point = videoPoint(event);

  if (!point.inside) return;

  event.preventDefault();

  data({
    type: 'control:scroll',
    x: point.x,
    y: point.y,
    deltaY: event.deltaY
  });

}, {
  passive: false
});

// --------------------------------------------------
// REQUEST REMOTE CONTROL
// --------------------------------------------------

$('requestControl').addEventListener('click', () => {
  if (!dc || dc.readyState !== 'open') {
    console.warn('[ScreenBridge] Data channel unavailable.');
    return;
  }

  data({
    type: 'control:request'
  });

  $('requestControl').textContent = 'Request sent…';

  $('requestControl').disabled = true;

  setTimeout(() => {
    $('requestControl').disabled = false;
  }, 1800);
});

// --------------------------------------------------
// REVOKE REMOTE CONTROL
// --------------------------------------------------

$('revokeControl').addEventListener('click', () => {
  data({
    type: 'control:revoke'
  });

  controlGranted = false;

  $('requestControl').classList.remove('hidden');
  $('revokeControl').classList.add('hidden');

  $('requestControl').textContent = 'Request control';
});

// --------------------------------------------------
// CLEANUP
// --------------------------------------------------

function cleanupPeer() {
  if (dc) {
    try {
      dc.close();
    } catch {}

    dc = null;
  }

  if (pc) {
    try {
      pc.close();
    } catch {}

    pc = null;
  }

  video.pause();
  video.srcObject = null;

  controlGranted = false;
}

// --------------------------------------------------
// START VIEWER
// --------------------------------------------------

showVideoOverlay('Waiting for video…');

connect();
