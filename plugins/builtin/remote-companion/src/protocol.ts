import type { ActivityIntensity, AvatarActivity, CharacterId, SlotDisplayMode } from '@yierbubu/plugin-sdk';

export const actions = ['pat_head', 'pinch_cheek', 'drink_boba', 'eat_noodles', 'stretch'] as const;
export type RemoteAction = (typeof actions)[number];
export type GestureAction = Extract<RemoteAction, 'pat_head' | 'pinch_cheek'>;
export type PlaybackAction = Exclude<RemoteAction, GestureAction>;

export interface ActionPlayback {
  action: PlaybackAction;
  sequence: number;
}

export interface GesturePose {
  x: number;
  y: number;
  amount: number;
}

export type GestureFrame =
  | ({ id: string; phase: 'start'; action: GestureAction } & GesturePose)
  | ({ id: string; phase: 'move' } & GesturePose)
  | { id: string; phase: 'end' };

export const gestureRadius = 78;
export const gestureIntervalMs = 40;
export const gestureKeepaliveMs = 500;
export const gestureTimeoutMs = 1_500;

export function gestureFrame(data: Record<string, unknown>): GestureFrame | null {
  const { id, phase, action, x, y, amount } = data;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return null;
  if (phase === 'end') return { id, phase };
  // 只允许桌宠画布上的有限相对偏移，其他字段不进入转发载荷。
  if (typeof x !== 'number' || typeof y !== 'number' || typeof amount !== 'number'
    || !Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x, y) > gestureRadius + 1
    || !Number.isFinite(amount) || amount < 0 || amount > 1) return null;
  if (phase === 'move') return { id, phase, x, y, amount };
  if (phase === 'start' && (action === 'pat_head' || action === 'pinch_cheek')) {
    return { id, phase, action, x, y, amount };
  }
  return null;
}

export type Activity = AvatarActivity;

export interface ActivitySnapshot {
  activity: Activity;
  intensity: ActivityIntensity;
  characterId: CharacterId;
  dnd: boolean;
  resting?: true;
  playback?: ActionPlayback;
}

export type RemoteDisplayMode = SlotDisplayMode;

export interface RemoteSettings {
  enabled: boolean;
  serverUrl: string;
  roomId: string;
  roomKey: string;
  clientId: string;
  dnd: boolean;
  showRemoteBadge: boolean;
  showRemote: boolean;
  displayMode?: RemoteDisplayMode;
  characterGapPercent?: number;
}

export const emptyRemoteSettings: RemoteSettings = {
  enabled: false, serverUrl: '', roomId: '', roomKey: '', clientId: '',
  dnd: false, showRemoteBadge: true, showRemote: true,
};

export function preferredRemoteDisplay(settings: RemoteSettings) {
  // 旧配置通过 showRemote 区分双人和只看自己。
  return settings.displayMode ?? (settings.showRemote ? 'both' : 'local');
}

export const defaultBubbleDuration = 6_000;
export const actionCooldown = 2_500;
export const maxMessageBytes = 4_096;
export const maxBubbleLength = 20;
export const roomIdPattern = /^[a-zA-Z0-9_-]{8,64}$/;
export const secretPattern = /^[a-zA-Z0-9_-]{16,128}$/;

export function connectionUrl(value: string) {
  if (value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.protocol === 'wss:' || (url.protocol === 'ws:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return url.href;
  } catch {
    return null;
  }
  return null;
}

export function remoteConfigured(settings: RemoteSettings) {
  return settings.enabled && connectionUrl(settings.serverUrl) !== null
    && roomIdPattern.test(settings.roomId) && secretPattern.test(settings.roomKey)
    && secretPattern.test(settings.clientId);
}

export function validBubble(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && value.length > 0
    && value.length <= maxBubbleLength * 2 && Array.from(value).length <= maxBubbleLength
    && !/[\u0000-\u001f\u007f]/.test(value);
}

export function isAction(value: unknown): value is RemoteAction {
  return actions.some(action => action === value);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function snapshot(value: unknown): ActivitySnapshot | null {
  const data = object(value);
  if (!data) return null;
  const { activity, intensity, characterId, dnd } = data;
  if ((activity !== 'idle' && activity !== 'typing' && activity !== 'mouse'
    && activity !== 'slacking' && activity !== 'sleeping')
    || (intensity !== 'low' && intensity !== 'medium' && intensity !== 'high')
    || (characterId !== 'yier' && characterId !== 'bubu') || typeof dnd !== 'boolean') return null;
  // 在网络边界重新构造载荷，额外字段永远不会被转发。
  const rawPlayback = object(data.playback);
  const action = rawPlayback?.action;
  const sequence = rawPlayback?.sequence;
  const playback: ActionPlayback | undefined = (action === 'drink_boba' || action === 'eat_noodles' || action === 'stretch')
    && typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0 ? { action, sequence } : undefined;
  return { activity, intensity, characterId, dnd, ...(data.resting === true ? { resting: true as const } : {}),
    ...(playback ? { playback } : {}) };
}

export function readMessage(raw: string) {
  if (raw.length > maxMessageBytes || new TextEncoder().encode(raw).length > maxMessageBytes) return null;
  try {
    const message = object(JSON.parse(raw));
    if (!message) return null;
    const { type, msgId, ts } = message;
    const payload = object(message.payload);
    return typeof type === 'string' && typeof msgId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(msgId)
      && typeof ts === 'number' && Number.isSafeInteger(ts) && payload ? { type, msgId, ts, payload } : null;
  } catch {
    return null;
  }
}

export function message(type: string, msgId: string, payload: object = {}) {
  return JSON.stringify({ type, msgId, ts: Date.now(), payload });
}
