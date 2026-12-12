import type { ActionDefinition, ActionEasing, ActionKeyframe, ActionLayer, ActionLayerFrame, ActionMotion, ActionPose, ActionVectorPath,
  Character, HeadHitArea, MotionTracks } from '@yierbubu/plugin-sdk';
import { mix, sampleActionTrack, smoothStep } from '@yierbubu/plugin-sdk/drawing';

const neutral: ActionPose = {
  headX: 0, headY: 0, headRotation: 0, bodyX: 0, bodyY: 0, bodyRotation: 0,
  leftPawX: 158, leftPawY: 328, leftPawReach: 0,
  rightPawX: 412, rightPawY: 328, rightPawReach: 0,
  eyeOpen: 1, eyesOpacity: 1, mouthOpacity: 1, headOpacity: 1, bodyOpacity: 1,
};
const channels = Object.keys(neutral) as (keyof ActionPose)[];
const layerBase = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 0 };
const layerChannels = Object.keys(layerBase) as (keyof typeof layerBase)[];

function blend<K extends string>(base: Record<K, number>, keys: K[],
  from: Partial<Record<K, number>>, to: Partial<Record<K, number>>, amount: number,
): Record<K, number> {
  const result = { ...base };
  for (const key of keys) result[key] = mix(from[key] ?? base[key], to[key] ?? base[key], amount);
  return result;
}

function interval<F extends { atMs: number; easing?: ActionEasing }>(frames: F[], elapsed: number) {
  const index = frames.findIndex(frame => frame.atMs > elapsed);
  if (index < 1) {
    const frame = index < 0 ? frames[frames.length - 1] : frames[0];
    return { from: frame, to: frame, amount: 0 };
  }
  const from = frames[index - 1];
  const to = frames[index];
  const fraction = (elapsed - from.atMs) / (to.atMs - from.atMs);
  return { from, to, amount: from.easing === 'step' ? 0 : from.easing === 'linear' ? fraction : smoothStep(fraction) };
}

export function sampleAction(frames: ActionKeyframe[], elapsed: number) {
  const { from, to, amount } = interval(frames, elapsed);
  return blend(neutral, channels, from, to, amount);
}

export function sampleActionPose(action: Pick<ActionDefinition, 'tracks' | 'keyframes'>, elapsed: number) {
  if (action.keyframes) return sampleAction(action.keyframes, elapsed);
  const pose = { ...neutral };
  for (const channel of channels) {
    const track = action.tracks?.[channel];
    if (track) pose[channel] = sampleActionTrack(track, elapsed, pose[channel]);
  }
  return pose;
}

export function sampleActionExit(pose: ActionPose, elapsed: number, duration: number) {
  return blend(neutral, channels, pose, neutral, smoothStep(elapsed / duration));
}

function motionValueAt(track: MotionTracks[string], time: number) {
  let low = 0;
  let high = track.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (track[mid][0] <= time) low = mid;
    else high = mid - 1;
  }
  const [start, value, easing] = track[low];
  const next = track[low + 1];
  if (!next || time <= start || easing === 'step' || typeof value !== 'number' || typeof next[1] !== 'number') return value;
  const progress = (time - start) / (next[0] - start);
  return mix(value, next[1], easing === 'smooth' ? smoothStep(progress) : progress);
}

export function sampleMotion(motion: ActionMotion, elapsed: number, character: Character) {
  const { loop } = motion;
  // 循环区间独立于出场段，保留原来的重复节拍而无需复制全部关键帧。
  const time = loop && elapsed >= loop.startMs ? loop.startMs + (elapsed - loop.startMs) % loop.durationMs : elapsed;
  const tracks = character === '布布' && motion.bubu ? { ...motion.tracks, ...motion.bubu } : motion.tracks;
  const pose: Record<string, unknown> = Object.create(null);
  for (const [key, track] of Object.entries(tracks)) {
    const value = motionValueAt(track, time);
    if (value === null) continue;
    const [name, part] = key.split('.');
    if (!part) pose[name] = value;
    else {
      const group = (pose[name] ??= Object.create(null));
      if (typeof group === 'object') Object.assign(group, { [part]: value });
    }
  }
  return pose;
}

const vectorPaths = new WeakMap<object, { path: Path2D; clip?: Path2D }>();

function drawActionShape(ctx: CanvasRenderingContext2D, paths: ActionVectorPath[], fur: string): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const shape of paths) {
    let draw = vectorPaths.get(shape);
    if (!draw) {
      draw = { path: new Path2D(shape.d), clip: shape.clip ? new Path2D(shape.clip) : undefined };
      vectorPaths.set(shape, draw);
    }
    if (draw.clip) {
      ctx.save();
      ctx.clip(draw.clip);
    }
    if (shape.fill) {
      ctx.fillStyle = shape.fill === 'character-fur' ? fur : shape.fill;
      ctx.fill(draw.path);
    }
    if (shape.stroke) {
      ctx.strokeStyle = shape.stroke;
      ctx.lineWidth = shape.strokeWidth ?? 1;
      ctx.stroke(draw.path);
    }
    if (draw.clip) ctx.restore();
  }
  ctx.restore();
}

export function drawActionLayers(
  ctx: CanvasRenderingContext2D, action: ActionDefinition, hit: HeadHitArea,
  elapsed: number, opacity: number, fur = '#fff8ef',
) {
  if (!action.layers || !action.shapes || opacity <= 0) return;
  for (const layer of action.layers) {
    const frames: ActionLayerFrame[] = layer.keyframes;
    if (elapsed < frames[0].atMs || elapsed > frames[frames.length - 1].atMs) continue;
    const { from, to, amount } = interval(frames, elapsed);
    const pose = blend(layerBase, layerChannels, from, to, amount);
    if (pose.opacity <= 0) continue;
    // 使用已经绘出的部位变换，挂件随部位移动而非按屏幕绝对坐标绘制。
    const transform = layer.anchor === 'head' ? hit.transform
      : layer.anchor === 'scene' ? ctx.getTransform() : hit.actionAnchors?.[layer.anchor];
    if (!transform) continue;
    ctx.save();
    ctx.setTransform(transform);
    ctx.globalAlpha *= opacity * pose.opacity;
    ctx.translate(pose.x, pose.y);
    ctx.rotate(pose.rotation * Math.PI / 180);
    ctx.scale(pose.scaleX, pose.scaleY);
    drawActionShape(ctx, action.shapes[layer.shape] ?? [], fur);
    ctx.restore();
  }
}

export function drawActionOverlay(
  ctx: CanvasRenderingContext2D, anchor: { x: number; y: number },
  overlay: NonNullable<ActionDefinition['overlay']>, bitmap: ImageBitmap | undefined,
) {
  const x = anchor.x + (overlay.x ?? 0);
  const y = anchor.y + (overlay.y ?? 0);
  if (overlay.image) {
    const { width, height } = overlay.image;
    if (bitmap) ctx.drawImage(bitmap, x - width / 2, y - height, width, height);
    return;
  }
  ctx.save();
  ctx.font = '600 22px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const width = Math.min(280, ctx.measureText(overlay.text).width + 28);
  ctx.beginPath();
  ctx.roundRect(x - width / 2, y - 38, width, 36, 12);
  ctx.fillStyle = '#fff8ef';
  ctx.fill();
  ctx.strokeStyle = '#9a6756';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#48241c';
  ctx.fillText(overlay.text, x, y - 20, width - 20);
  ctx.restore();
}
