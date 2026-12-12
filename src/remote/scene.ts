import { drawBearScene, scene, type Character, type HeadHitArea, type Workstation } from '../bearScene';
import { drawCheekPinchFrame } from '../cheekPinch';
import { deskIdlePoseAt } from '../idleActions';
import { defaultKeyboardLayout, keyForCode, keyHand, keyPoint, keyPosition, type KeyPlacement } from '../keyboard';
import { mouseGripPoint, mouseHomeFor } from '../mouse';
import type { ActivitySnapshot, RemoteAction } from './protocol';

const tapCodes = ['KeyF', 'KeyJ', 'KeyT', 'KeyK'];
const depths = new Map<KeyPlacement, number>();
const workstation: Workstation = {
  pressDepths: depths, mouse: { ...mouseHomeFor(defaultKeyboardLayout) },
  devicesFacePet: false, keyboardLayout: defaultKeyboardLayout,
};

export interface RemoteGesture {
  action: Extract<RemoteAction, 'pat_head' | 'pinch_cheek'>;
  x: number;
  y: number;
  amount: number;
}

export function drawRemoteScene(
  ctx: CanvasRenderingContext2D, elapsed: number, peer: ActivitySnapshot | null, character: Character,
  gesture: RemoteGesture | null, badge: string, bubble: { text: string; opacity: number } | null,
  { devicesFacePet, keyboardLayout }: Pick<Workstation, 'devicesFacePet' | 'keyboardLayout'>,
): HeadHitArea {
  const base = ctx.getTransform();
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, scene.width, scene.height);
  ctx.clip();

  if (!peer) ctx.globalAlpha *= 0.48;
  const activity = peer?.activity ?? 'idle';
  const pose = activity === 'slacking' ? deskIdlePoseAt('phone', elapsed, character)
    : activity === 'sleeping' ? deskIdlePoseAt('sleep', elapsed, character) : null;
  const basePose = pose?.kind === 'phone' || pose?.kind === 'sleep' ? pose : null;
  // 两个角色共用本机的外观设置，各自维护键帽和鼠标的动画状态。
  depths.clear();
  workstation.devicesFacePet = devicesFacePet;
  workstation.keyboardLayout = keyboardLayout;
  Object.assign(workstation.mouse, mouseHomeFor(keyboardLayout));
  const rub = gesture?.action === 'pat_head' ? gesture : { x: 0, y: 0, amount: 0 };
  const interval = peer?.intensity === 'high' ? 115 : peer?.intensity === 'medium' ? 180 : 260;
  const key = activity === 'typing' && !gesture
    ? keyForCode(tapCodes[Math.floor(elapsed / interval) % tapCodes.length], keyboardLayout) : undefined;
  const progress = key ? Math.sin(Math.PI * ((elapsed % interval) / interval)) : 0;
  const mouseActive = activity === 'mouse' && !gesture;
  if (key) depths.set(key, progress);
  if (mouseActive) {
    const direction = devicesFacePet ? -1 : 1;
    workstation.mouse.x += direction * Math.sin(elapsed / 160) * 8;
    workstation.mouse.y += direction * Math.sin(elapsed / 210) * 5;
  }
  const paw = key
    ? { aim: keyPoint(key, progress, devicesFacePet, keyboardLayout), swing: 0.85, pressDepth: progress } : null;
  const mousePaw = mouseActive
    ? { aim: mouseGripPoint(workstation.mouse, devicesFacePet), swing: 1, pressDepth: 0, mouseGrip: 1 } : null;
  const right = key && keyHand(key, devicesFacePet, true) === 'right';
  const facing = key ? keyPosition(key, devicesFacePet).facing : 'left';
  const hit = gesture?.action === 'pinch_cheek' && gesture.amount > 0
    ? drawCheekPinchFrame(ctx, workstation, character, { ...gesture, returning: false })
    : drawBearScene(ctx, right ? mousePaw : (paw ?? mousePaw), right ? paw : null, workstation,
      character, facing, rub, null, undefined, 1, gesture ? null : basePose);
  ctx.restore();

  // 用当前动作的头部矩阵定位气泡，半透明窗口也保留足够的可读性。
  const anchor = base.inverse().transformPoint(hit.transform.transformPoint({ x: 103, y: 28 }));
  const x = Math.max(158, Math.min(scene.width - 158, anchor.x));
  const y = Math.max(92, Math.min(325, anchor.y));
  if (badge) drawLabel(ctx, badge, x, y - 19, 19, 1);
  if (bubble) drawLabel(ctx, bubble.text, x, y - (badge ? 61 : 24), 24, bubble.opacity);
  return hit;
}

function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fontSize: number, opacity: number) {
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const width = Math.min(560, ctx.measureText(text).width + 30);
  const height = fontSize + 16;
  x = Math.max(width / 2 + 8, Math.min(scene.width - width / 2 - 8, x));
  ctx.beginPath();
  ctx.roundRect(x - width / 2, y - height / 2, width, height, 13);
  ctx.fillStyle = '#fff8ef';
  ctx.fill();
  ctx.strokeStyle = '#9a6756';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#48241c';
  ctx.fillText(text, x, y + 1, width - 20);
  ctx.restore();
}
