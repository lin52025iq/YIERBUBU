import {
  actionCooldown, connectionUrl, defaultBubbleDuration, isAction, message, readMessage, remoteConfigured,
  gestureFrame, gestureIntervalMs, gestureKeepaliveMs, snapshot, validBubble, type ActivitySnapshot,
  type GestureAction, type GestureFrame, type GesturePose, type RemoteAction, type RemoteSettings,
} from './protocol';

export type RemoteStatus = 'off' | 'connecting' | 'waiting' | 'online' | 'reconnecting' | 'authFailed' | 'full' | 'unavailable';
export const remoteStatusLabel: Record<RemoteStatus, string> = {
  off: '未连接', connecting: '连接中', waiting: '已连接，等待伙伴加入', online: '伙伴在线',
  reconnecting: '连接已断开，正在重连', authFailed: '配对码无效', full: '房间已满', unavailable: '连接不可用',
};

interface RemoteCallbacks {
  getState(): ActivitySnapshot;
  status(status: RemoteStatus): void;
  peer(peer: ActivitySnapshot | null): void;
  action(action: RemoteAction): void;
  gesture(frame: GestureFrame): void;
  bubble(text: string, duration: number): void;
  notice(text: string): void;
}

export class RemoteClient {
  private socket?: WebSocket;
  private settings?: RemoteSettings;
  private heartbeat?: number;
  private retry?: number;
  private backoff = 1_000;
  private currentStatus: RemoteStatus = 'off';
  private peerOnline = false;
  private peerGestures = false;
  private peerRestState = false;
  private peerPlayback = false;
  private lastResting = false;
  private lastPlayback?: number;
  private lastCharacterId?: ActivitySnapshot['characterId'];
  private gesture?: { id: string; pose: GesturePose; sent: GesturePose; sentAt: number; timer: number };
  private lastReply = 0;
  private lastState = '';
  private lastSync = 0;
  private sequence = 0;
  private readonly received = new Set<string>();
  private readonly actionAt = new Map<RemoteAction, number>();

  constructor(private readonly callbacks: RemoteCallbacks) {}

  configure(settings: RemoteSettings, visible: boolean) {
    const previous = this.settings;
    this.settings = settings;
    if (!visible || !remoteConfigured(settings)) {
      this.stop();
      this.setStatus('off');
      return;
    }
    if (previous?.enabled && previous.serverUrl === settings.serverUrl && previous.roomId === settings.roomId
      && previous.roomKey === settings.roomKey && previous.clientId === settings.clientId
      && (this.socket || this.retry !== undefined)) {
      this.publish();
      return;
    }
    this.reconnect();
  }

  reconnect() {
    this.stop();
    this.backoff = 1_000;
    this.connect();
  }

  private setStatus(status: RemoteStatus) {
    if (status === this.currentStatus) return;
    this.currentStatus = status;
    this.callbacks.status(status);
  }

  private updatePeer(state: ActivitySnapshot | null, capabilities: Record<string, unknown> = {}) {
    this.finishGesture(false);
    this.peerOnline = state !== null;
    this.peerGestures = this.peerOnline && capabilities.gestures === true;
    this.peerRestState = this.peerOnline && capabilities.restState === true;
    this.peerPlayback = this.peerOnline && capabilities.actionPlayback === true;
    this.callbacks.peer(state);
    this.setStatus(state ? 'online' : 'waiting');
  }

  private stop() {
    window.clearInterval(this.heartbeat);
    window.clearTimeout(this.retry);
    this.heartbeat = this.retry = undefined;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.peerOnline = false;
    this.peerGestures = false;
    this.peerRestState = false;
    this.peerPlayback = false;
    this.lastResting = false;
    this.lastPlayback = undefined;
    this.lastCharacterId = undefined;
    this.finishGesture(false);
    this.lastState = '';
    this.lastSync = 0;
    this.actionAt.clear();
    this.received.clear();
    this.callbacks.peer(null);
  }

  private retryLater() {
    this.stop();
    this.setStatus('reconnecting');
    const delay = this.backoff;
    this.backoff = Math.min(15_000, delay * 2);
    this.retry = window.setTimeout(() => {
      this.retry = undefined;
      this.connect();
    }, delay + Math.random() * delay * 0.15);
  }

  private connect() {
    const settings = this.settings;
    if (!settings || !remoteConfigured(settings)) return;
    const url = connectionUrl(settings.serverUrl);
    if (!url) return;
    if (this.currentStatus !== 'reconnecting') this.setStatus('connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.setStatus('unavailable');
      return;
    }
    this.socket = socket;
    this.lastReply = performance.now();
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      const { roomId, roomKey, clientId } = settings;
      const { characterId, dnd } = this.callbacks.getState();
      this.send('join', { roomId, roomKey, clientId, characterId, dnd,
        gestures: true, restState: true, actionPlayback: true });
    });
    socket.addEventListener('close', event => {
      // 已被同一客户端替换的连接停止重连，避免两个实例反复互相踢下线。
      if (this.socket !== socket) return;
      if (event.code === 4002) {
        this.stop();
        this.setStatus('unavailable');
      } else {
        this.retryLater();
      }
    });
    socket.addEventListener('message', event => {
      if (this.socket === socket && typeof event.data === 'string') this.receive(event.data);
    });
    this.heartbeat = window.setInterval(() => {
      const now = performance.now();
      if (now - this.lastReply > 10_000) {
        this.retryLater();
        return;
      }
      if (!this.lastState) return;
      this.publish(now);
      this.send('ping', {});
    }, 2_000);
  }

  private receive(raw: string) {
    const incoming = readMessage(raw);
    if (!incoming || this.received.has(incoming.msgId)) return;
    this.lastReply = performance.now();
    if (this.received.size >= 200) {
      const oldest = this.received.values().next().value;
      if (oldest !== undefined) this.received.delete(oldest);
    }
    this.received.add(incoming.msgId);
    const { type, payload } = incoming;
    if (type === 'joined') {
      this.backoff = 1_000;
      this.updatePeer(snapshot(payload.peer), payload);
      this.publish();
    } else if (type === 'peer_joined') {
      if (this.peerOnline) this.callbacks.peer(null);
      this.updatePeer(snapshot(payload.peer), payload);
    } else if (type === 'peer_left') {
      this.updatePeer(null);
    } else if (type === 'state_sync' && this.peerOnline) {
      const state = snapshot(payload);
      if (state) this.callbacks.peer(state);
    } else if (type === 'error') {
      if (payload.code === 'AUTH_FAILED' || payload.code === 'ROOM_FULL' || (!this.lastState && payload.code === 'INVALID_PAYLOAD')) {
        this.stop();
        this.setStatus(payload.code === 'ROOM_FULL' ? 'full' : 'authFailed');
      } else if (payload.code === 'PEER_OFFLINE') {
        this.updatePeer(null);
        this.callbacks.notice('伙伴已离线');
      } else if (payload.code === 'RATE_LIMITED') {
        this.callbacks.notice('太快啦，稍等一下');
      }
    } else if (this.peerOnline && !this.settings?.dnd) {
      if (type === 'remote_action' && isAction(payload.action)) this.callbacks.action(payload.action);
      if (type === 'remote_gesture' && this.peerGestures) {
        const frame = gestureFrame(payload);
        if (frame) this.callbacks.gesture(frame);
      }
      if (type === 'bubble_send' && validBubble(payload.text)) this.callbacks.bubble(payload.text, defaultBubbleDuration);
    }
  }

  publish(now = performance.now()) {
    if (this.currentStatus !== 'waiting' && this.currentStatus !== 'online') return;
    const state = this.callbacks.getState();
    const serialized = JSON.stringify(state);
    const elapsed = now - this.lastSync;
    const resting = state.resting === true;
    const playback = state.playback?.sequence;
    // 换班和动作边界立即同步，键鼠摘要继续按原有规则限频。
    if (state.characterId === this.lastCharacterId && resting === this.lastResting && playback === this.lastPlayback
      && ((elapsed < 350 && this.lastState) || (elapsed < 2_000 && serialized === this.lastState))) return;
    if (this.send('state_sync', state)) {
      this.lastSync = now;
      this.lastState = serialized;
      this.lastResting = resting;
      this.lastPlayback = playback;
      this.lastCharacterId = state.characterId;
    }
  }

  peerReportsRestState() {
    return this.peerRestState;
  }

  peerReportsPlayback() { return this.peerPlayback; }

  sendAction(action: RemoteAction) {
    if (!this.peerOnline) return '伙伴当前不在线';
    const now = performance.now();
    if (now - (this.actionAt.get(action) ?? -Infinity) < actionCooldown) return '太快啦，稍等一下';
    if (!this.send('remote_action', { action })) return '连接已断开';
    this.actionAt.set(action, now);
    return '';
  }

  startGesture(action: GestureAction, pose: GesturePose): 'live' | 'legacy' | 'blocked' {
    if (!this.peerOnline) return 'blocked';
    if (!this.peerGestures) return 'legacy';
    const now = performance.now();
    if (now - (this.actionAt.get(action) ?? -Infinity) < actionCooldown) {
      this.callbacks.notice('太快啦，稍等一下');
      return 'blocked';
    }
    this.finishGesture();
    const id = `gesture-${++this.sequence}`;
    const sample = this.gestureSample(pose);
    if (!this.send('remote_gesture', { id, phase: 'start', action, ...sample })) {
      this.callbacks.notice('连接已断开');
      return 'blocked';
    }
    this.actionAt.set(action, now);
    this.gesture = {
      id, pose: sample, sent: sample, sentAt: now,
      timer: window.setInterval(() => this.flushGesture(), gestureIntervalMs),
    };
    return 'live';
  }

  moveGesture(pose: GesturePose) {
    if (this.gesture) this.gesture.pose = this.gestureSample(pose);
  }

  finishGesture(sendEnd = true) {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    window.clearInterval(gesture.timer);
    if (sendEnd) this.send('remote_gesture', { id: gesture.id, phase: 'end' });
  }

  private gestureSample({ x, y, amount }: GesturePose) {
    return { x: Math.round(x), y: Math.round(y), amount: Math.round(amount * 100) / 100 };
  }

  private flushGesture() {
    const gesture = this.gesture;
    if (!gesture) return;
    const { id, pose, sent, sentAt } = gesture;
    const now = performance.now();
    // 按住不动时只低频保活，避免接收端将正常长按误判为丢失结束帧。
    if (pose.x === sent.x && pose.y === sent.y && pose.amount === sent.amount && now - sentAt < gestureKeepaliveMs) return;
    if (this.send('remote_gesture', { id, phase: 'move', ...pose })) {
      gesture.sent = pose;
      gesture.sentAt = now;
    }
  }

  sendBubble(text: string) {
    if (!validBubble(text)) return '请输入 1–20 个字';
    if (!this.peerOnline) return '伙伴当前不在线';
    return this.send('bubble_send', { text, ttlMs: defaultBubbleDuration }) ? '' : '连接已断开';
  }

  private send(type: string, payload: object) {
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 16_384) return false;
    try {
      this.socket.send(message(type, `client-${++this.sequence}`, payload));
      return true;
    } catch {
      return false;
    }
  }
}
