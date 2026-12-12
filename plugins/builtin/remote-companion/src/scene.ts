import { type AvatarFrame, type AvatarTools, type Character, type Devices, type HeadHitArea,
  type HeadMotion } from '@yierbubu/plugin-sdk';
import type { ActivitySnapshot } from './protocol';

// 月牙放在鼠标上方的留白处，聊天和状态提示仍可使用头顶空间。
const dndMoon = new Path2D('M 48 322 C 32 328 39 352 57 345 Q 62 343 64 337 C 54 342 43 332 48 322 Z');

export function drawRemoteScene(
  avatar: AvatarTools, ctx: CanvasRenderingContext2D, elapsed: number, peer: ActivitySnapshot | null, character: Character,
  gesture: HeadMotion | null,
  devices: Devices,
  { overlay, opacity, restElapsed, showDnd, playback, handoff }: {
    overlay: { text: string; opacity: number } | null;
    opacity: number;
    restElapsed: number | null;
    showDnd: boolean;
    playback?: AvatarFrame['action'];
    handoff?: { from: Character; to: Character; elapsed: number };
  },
): HeadHitArea | null {
  const scene = avatar.size;
  const base = ctx.getTransform();
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, scene.width, scene.height);
  ctx.clip();

  ctx.globalAlpha *= opacity;
  // 交接没有固定头部命中区。保留短句和状态提示，并将动画裁在伙伴槽内。
  const switching = handoff && avatar.drawCharacterSwitch(ctx, handoff.elapsed, handoff.from, handoff.to, devices);
  const hit = switching ? null : avatar.draw(ctx, {
    character, devices, elapsedMs: elapsed, activity: peer?.activity ?? 'idle',
    intensity: peer?.intensity, headMotion: gesture, stretchElapsedMs: restElapsed,
    action: gesture ? undefined : playback,
  });
  if (showDnd) {
    ctx.fillStyle = '#f9df98';
    ctx.strokeStyle = '#58342c';
    ctx.lineWidth = 2.5;
    ctx.fill(dndMoon);
    ctx.stroke(dndMoon);
  }
  ctx.restore();

  if (overlay) {
    // 气泡跟随角色头顶定位，独立于伙伴角色的连接透明度。
    const anchor = hit ? avatar.headTop(base, hit.transform) : { x: scene.width / 2, y: 92 };
    const x = Math.max(158, Math.min(scene.width - 158, anchor.x));
    const y = Math.max(92, Math.min(325, anchor.y));
    drawLabel(ctx, overlay.text, x, y - 24, overlay.opacity, scene.width);
  }
  return hit;
}

function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, opacity: number, sceneWidth: number) {
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.font = '600 24px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const width = Math.min(560, ctx.measureText(text).width + 30);
  const height = 40;
  x = Math.max(width / 2 + 8, Math.min(sceneWidth - width / 2 - 8, x));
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
