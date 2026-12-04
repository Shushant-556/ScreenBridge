
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const WebSocket = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/signal' });

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const rooms = new Map();

// Security headers
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=()');
  next();
});

// Serve viewer application
app.use(express.static(path.join(__dirname, '../../viewer')));

// Health check
app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'customscreen-signalling',
    rooms: rooms.size
  });
});

// Send WebSocket message
function send(ws, message) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

// Generate a secure room ID
function newRoomId() {
  return crypto.randomBytes(16).toString('hex');
}

// Validate room ID
function isValidRoomId(id) {
  return typeof id === 'string' && /^[a-f0-9]{32}$/i.test(id);
}

// Safely parse incoming messages
function safeParse(raw) {
  try {
    return JSON.parse(raw.toString());
  } catch {
    return null;
  }
}

// WebSocket connection handler
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  const role = url.searchParams.get('role');

  let roomId = url.searchParams.get('room');
  let room = null;
  let joinedRole = null;

  ws.on('message', (raw) => {
    const msg = safeParse(raw);

    if (!msg || typeof msg.type !== 'string') {
      return send(ws, {
        type: 'error',
        message: 'Invalid message.'
      });
    }

    // Application-level heartbeat
    if (msg.type === 'heartbeat') {
      return;
    }

    // Host creates or reuses its persistent room ID
    if (msg.type === 'room:create' && role === 'host' && !room) {
      const requestedRoomId = msg.room;

      if (!isValidRoomId(requestedRoomId)) {
        return send(ws, {
          type: 'room:error',
          message: 'Invalid room ID.'
        });
      }

      if (rooms.has(requestedRoomId)) {
        return send(ws, {
          type: 'room:error',
          message: 'This room is already active.'
        });
      }

      roomId = requestedRoomId;

      room = {
        host: ws,
        viewer: null,
        createdAt: Date.now()
      };

      rooms.set(roomId, room);
      joinedRole = 'host';

      return send(ws, {
        type: 'room:created',
        room: roomId,
        viewerUrl: `${getPublicBase(req)}/?room=${roomId}`
      });
    }

    // Viewer joins an existing room
    if (msg.type === 'room:join' && role === 'viewer' && !room) {
      const requestedRoomId = String(msg.room || roomId || '');

      if (!isValidRoomId(requestedRoomId)) {
        return send(ws, {
          type: 'room:error',
          message: 'Invalid room link.'
        });
      }

      const candidate = rooms.get(requestedRoomId);

      if (!candidate || candidate.viewer) {
        return send(ws, {
          type: 'room:error',
          message: 'Room unavailable. Ask the host to start sharing.'
        });
      }

      roomId = requestedRoomId;
      room = candidate;
      room.viewer = ws;
      joinedRole = 'viewer';

      send(ws, {
        type: 'room:joined',
        room: roomId
      });

      send(room.host, {
        type: 'viewer:joined'
      });

      return;
    }

    // Require room membership for other messages
    if (!room || !joinedRole) {
      return send(ws, {
        type: 'error',
        message: 'Join a room first.'
      });
    }

    // Host ends the sharing session
    if (msg.type === 'room:end' && joinedRole === 'host') {
      send(room.viewer, {
        type: 'room:ended'
      });

      rooms.delete(roomId);
      room = null;

      return send(ws, {
        type: 'room:ended'
      });
    }

    // Forward WebRTC signalling messages
    const target = joinedRole === 'host'
      ? room.viewer
      : room.host;

    if (
      [
        'signal:offer',
        'signal:answer',
        'signal:ice',
        'session:status'
      ].includes(msg.type)
    ) {
      send(target, msg);
    }
  });

  // Handle WebSocket disconnection
  ws.on('close', () => {
    if (!room || !roomId) return;

    if (joinedRole === 'host') {
      send(room.viewer, {
        type: 'room:ended'
      });

      rooms.delete(roomId);
    } else if (joinedRole === 'viewer' && room.viewer === ws) {
      room.viewer = null;

      send(room.host, {
        type: 'viewer:left'
      });
    }
  });
});

// Determine public server URL
function getPublicBase(req) {
  const configured = process.env.PUBLIC_BASE_URL;

  if (configured) {
    return configured.replace(/\/$/, '');
  }

  const forwardedProto = req.headers['x-forwarded-proto'];

  const proto = forwardedProto
    ? String(forwardedProto).split(',')[0]
    : 'http';

  const host = req.headers.host || `localhost:${PORT}`;

  return `${proto}://${host}`;
}

// Start server
server.listen(PORT, HOST, () => {
  console.log(
    `ScreenBridge server listening on http://${HOST}:${PORT}`
  );
});
