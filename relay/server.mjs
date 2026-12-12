import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  actionCooldown, connectionUrl, defaultBubbleDuration, gestureFrame, gestureTimeoutMs, isAction, maxMessageBytes, message,
  readMessage, roomIdPattern, secretPattern, snapshot, validBubble,
} from '../plugins/builtin/remote-companion/src/protocol.ts';

const rooms = new Map();
const byAddress = new Map();
const heartbeatMs = 5_000;
const timeoutMs = 15_000;
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? '8787');
const keyHash = key => createHash('sha256').update(key).digest();
const publicServerUrl = process.env.YIERBUBU_COMPANION_PUBLIC_WSS;
const normalizedPublicUrl = publicServerUrl ? connectionUrl(publicServerUrl) : null;
if (publicServerUrl && !normalizedPublicUrl?.startsWith('wss:')) {
  throw new Error('YIERBUBU_COMPANION_PUBLIC_WSS 必须是有效的 WSS 地址。');
}
const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/companion/config.json' && normalizedPublicUrl) {
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      'Access-Control-Allow-Origin': '*',
    });
    response.end(JSON.stringify({ schemaVersion: 1, serverUrl: normalizedPublicUrl }));
    return;
  }
  const healthy = request.method === 'GET' && ['/health', '/companion/health'].includes(request.url);
  response.writeHead(healthy ? 200 : 404, { 'Content-Type': 'text/plain' });
  response.end(healthy ? 'ok' : 'not found');
});
const wss = new WebSocketServer({ noServer: true, maxPayload: maxMessageBytes, perMessageDeflate: false });

function send(socket, type, payload, id = randomUUID()) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 64 * 1024) {
    socket.terminate();
    return;
  }
  socket.send(message(type, id, payload), error => {
    if (error) socket.terminate();
  });
}

function limit(history, now, interval, maximum) {
  while (history.length && history[0] <= now - interval) history.shift();
  if (history.length >= maximum) return false;
  history.push(now);
  return true;
}

server.on('upgrade', (request, socket, head) => {
  if (!['/ws', '/companion/ws'].includes(request.url) || wss.clients.size >= 1024) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    return;
  }
  // 只在显式配置可信反代时使用它覆盖的地址头。
  const forwarded = process.env.TRUST_PROXY === '1' ? request.headers['x-real-ip'] : undefined;
  const address = typeof forwarded === 'string' && forwarded.length <= 64
    ? forwarded : request.socket.remoteAddress ?? '';
  if ((byAddress.get(address) ?? 0) >= 24) {
    socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    return;
  }
  wss.handleUpgrade(request, socket, head, upgraded => {
    byAddress.set(address, (byAddress.get(address) ?? 0) + 1);
    wss.emit('connection', upgraded, address);
  });
});

wss.on('connection', (socket, address) => {
  let membership;
  let lastSeenAt = Date.now();
  const joinTimeout = setTimeout(() => socket.close(4001), 10_000);
  const rate = [];
  const bubbleRate = [];
  const actionRate = [];
  const moveRate = [];
  let activeGesture;
  const lastAction = new Map();
  const seen = new Set();
  const peer = () => membership && [...membership.room.peers.values()].find(member => member.socket !== socket);
  const fail = (code, id) => send(socket, 'error', { code }, id);
  const rejectJoin = (code, id) => {
    fail(code, id);
    socket.close(4003);
  };

  socket.on('message', (bytes, binary) => {
    const now = Date.now();
    const incoming = binary ? null : readMessage(bytes.toString('utf8'));
    const isMove = incoming?.type === 'remote_gesture' && incoming.payload.phase === 'move' && membership;
    // 持续拖动单独节流，普通操作、结束帧和心跳不与采样帧争用额度。
    if (isMove && !limit(moveRate, now, 1_000, 32)) return;
    if (!isMove && !limit(rate, now, 10_000, 60)) {
      fail('RATE_LIMITED');
      socket.close(4008);
      return;
    }
    if (!incoming) {
      fail('INVALID_PAYLOAD');
      return;
    }
    const { type, msgId, payload } = incoming;
    if (!membership) {
      if (type !== 'join') return rejectJoin('AUTH_FAILED', msgId);
      const { roomId, roomKey, clientId, characterId, dnd } = payload;
      if (typeof roomId !== 'string' || !roomIdPattern.test(roomId)
        || typeof roomKey !== 'string' || !secretPattern.test(roomKey)
        || typeof clientId !== 'string' || !secretPattern.test(clientId)
        || (characterId !== 'yier' && characterId !== 'bubu') || typeof dnd !== 'boolean') {
        return rejectJoin('INVALID_PAYLOAD', msgId);
      }
      const hash = keyHash(roomKey);
      let room = rooms.get(roomId);
      if (room && !timingSafeEqual(hash, room.hash)) return rejectJoin('AUTH_FAILED', msgId);
      if (!room) {
        room = { hash, peers: new Map() };
        rooms.set(roomId, room);
      }
      const replaced = room.peers.get(clientId);
      if (!replaced && room.peers.size >= 2) return rejectJoin('ROOM_FULL', msgId);
      clearTimeout(joinTimeout);
      membership = { roomId, clientId, room, socket, gestures: payload.gestures === true, restState: payload.restState === true,
        actionPlayback: payload.actionPlayback === true,
        state: { activity: 'idle', intensity: 'low', characterId, dnd } };
      room.peers.set(clientId, membership);
      replaced?.socket.close(4002);
      lastSeenAt = now;
      const other = peer();
      send(socket, 'joined', {
        peer: other?.state ?? null, gestures: other?.gestures === true, restState: other?.restState === true,
        actionPlayback: other?.actionPlayback === true,
      }, msgId);
      send(other?.socket, 'peer_joined', {
        peer: membership.state, gestures: membership.gestures, restState: membership.restState,
        actionPlayback: membership.actionPlayback,
      });
      return;
    }
    // 旧连接的迟到消息与关闭事件不得操作替换后的会话。
    if (membership.room.peers.get(membership.clientId) !== membership) return;
    lastSeenAt = now;
    if (seen.has(msgId)) return;
    if (seen.size >= 200) seen.delete(seen.values().next().value);
    seen.add(msgId);
    if (type === 'ping') {
      send(socket, 'pong', {}, msgId);
      return;
    }
    const other = peer();
    if (type === 'state_sync') {
      const state = snapshot(payload);
      if (!state) return fail('INVALID_PAYLOAD', msgId);
      membership.state = state;
      send(other?.socket, 'state_sync', state);
      return;
    }
    if (type !== 'remote_action' && type !== 'bubble_send' && type !== 'remote_gesture') return fail('INVALID_PAYLOAD', msgId);
    if (!other || other.socket.readyState !== WebSocket.OPEN) {
      if (!isMove) fail('PEER_OFFLINE', msgId);
      return;
    }
    if (type === 'remote_gesture') {
      const frame = gestureFrame(payload);
      if (!frame) {
        if (!isMove) fail('INVALID_PAYLOAD', msgId);
        return;
      }
      if (!membership.gestures || !other.gestures) return;
      if (frame.phase === 'start') {
        if (activeGesture?.peer === other && now - activeGesture.at < gestureTimeoutMs
          || now - (lastAction.get(frame.action) ?? -Infinity) < actionCooldown || !limit(actionRate, now, 10_000, 8)) {
          return fail('RATE_LIMITED', msgId);
        }
        lastAction.set(frame.action, now);
        activeGesture = { id: frame.id, at: now, peer: other };
      } else {
        // 旧手势和对端重连前的帧不能作用在新会话上。
        if (activeGesture?.id !== frame.id || activeGesture.peer !== other
          || now - activeGesture.at >= gestureTimeoutMs) return;
        if (frame.phase === 'end') activeGesture = undefined;
        else activeGesture.at = now;
      }
      send(other.socket, type, frame);
    } else if (type === 'remote_action') {
      const { action } = payload;
      if (!isAction(action)) return fail('INVALID_PAYLOAD', msgId);
      if (now - (lastAction.get(action) ?? -Infinity) < actionCooldown || !limit(actionRate, now, 10_000, 8)) {
        return fail('RATE_LIMITED', msgId);
      }
      lastAction.set(action, now);
      send(other.socket, type, { action });
    } else {
      if (!validBubble(payload.text)) return fail('INVALID_PAYLOAD', msgId);
      if (!limit(bubbleRate, now, 10_000, 5)) return fail('RATE_LIMITED', msgId);
      send(other.socket, type, { text: payload.text, ttlMs: defaultBubbleDuration });
    }
  });

  const heartbeat = setInterval(() => {
    if (Date.now() - lastSeenAt >= timeoutMs) socket.terminate();
  }, heartbeatMs);
  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    clearInterval(heartbeat);
    clearTimeout(joinTimeout);
    const remaining = (byAddress.get(address) ?? 1) - 1;
    if (remaining === 0) byAddress.delete(address);
    else byAddress.set(address, remaining);
    if (!membership) return;
    const { room, roomId, clientId } = membership;
    if (room.peers.get(clientId) !== membership) return;
    const other = peer();
    room.peers.delete(clientId);
    send(other?.socket, 'peer_left', {});
    if (!room.peers.size) rooms.delete(roomId);
  });
});

function shutdown() {
  server.close();
  for (const socket of wss.clients) socket.close(1001);
  wss.close();
  setTimeout(() => {
    for (const socket of wss.clients) socket.terminate();
  }, 2_000).unref();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
server.listen(port, host, () => console.info('YIERBUBU relay listening', { host, port }));
