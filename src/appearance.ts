import { defaultPillowPlacement, type PillowPlacement, type PillowSettings } from '@yierbubu/plugin-sdk';
import type { CharacterId } from './characters';
import type { tauri } from './desktopApi';
import { smoothStep } from '@yierbubu/plugin-sdk/drawing';
import { slotAnchors } from './scene/anchors';

export const defaultPillowSettings: Readonly<PillowSettings> = { enabled: false, placement: null };

interface SleepProp {
  id: string;
  when: 'sleeping';
  anchor: keyof typeof slotAnchors;
  layer: 'behindWorkstation' | 'overWorkstation';
  characters: Record<CharacterId, PillowPlacement | null>;
  image: { src: string; width: number; height: number } | null;
  paths: Array<{
    d: string;
    fill: string | null;
    stroke: string | null;
    strokeWidth: number | null;
  }>;
}

export const pillowPropId = 'sleep-pillow';

async function loadSleepProps(core: NonNullable<typeof tauri>['core']) {
  const props = await core.invoke<SleepProp[]>('get_sleep_props');
  const prepared = await Promise.all(props.map(async prop => {
    try {
      // 每个窗口只解码一次。文件由 Rust 按已安装道具 ID 提供，渲染层无需读取本机路径。
      const bitmap = prop.image
        ? await createImageBitmap(new Blob([await core.invoke<ArrayBuffer>('get_sleep_prop_png', { id: prop.id })], {
          type: 'image/png',
        }))
        : null;
      return { ...prop, bitmap, paths: prop.paths.map(({ d, ...style }) => ({ ...style, path: new Path2D(d) })) };
    } catch (error) {
      console.warn('跳过无法读取的道具素材', prop.id, error);
      return null;
    }
  }));
  return prepared.filter(prop => prop !== null);
}

type PreparedSleepProps = Awaited<ReturnType<typeof loadSleepProps>>;

export function createSleepPropResources(core: NonNullable<typeof tauri>['core']) {
  let props: PreparedSleepProps = [];
  let pending: Promise<void> | undefined;
  let revision = 0;
  function release(items: PreparedSleepProps) {
    for (const item of items) item.bitmap?.close();
  }

  return {
    get props() { return props; },
    get requested() { return pending !== undefined; },
    load() {
      if (pending) return pending;
      const requested = revision;
      pending = loadSleepProps(core).then(next => {
        // 插件禁用或重载后，迟到的解码结果不再参与渲染。
        if (requested !== revision) release(next);
        else props = next;
      });
      return pending;
    },
    invalidate() {
      revision++;
      release(props);
      props = [];
      pending = undefined;
    },
  };
}


export interface LocalSleepAppearance {
  props: PreparedSleepProps;
  pillow?: PillowSettings;
}

export function drawSleepProps(
  ctx: CanvasRenderingContext2D, character: CharacterId, { props, pillow }: LocalSleepAppearance,
  layer: SleepProp['layer'], sleepPose: number,
) {
  const opacity = smoothStep((sleepPose - 0.12) / 0.56);
  if (opacity === 0) return;
  for (const prop of props) {
    const preset = prop.characters[character];
    if (!preset || prop.layer !== layer) continue;
    // 延用已有枕头的启用和微调记录。其他睡眠道具由文件中的角色绑定决定是否显示。
    const isPillow = prop.id === pillowPropId;
    if (isPillow && !pillow?.enabled) continue;
    const user = (isPillow ? pillow?.placement : null) ?? defaultPillowPlacement;
    const anchor = slotAnchors[prop.anchor];
    ctx.save();
    ctx.globalAlpha *= opacity;
    ctx.translate(anchor.x + preset.dx + user.dx, anchor.y + preset.dy + user.dy);
    ctx.rotate((preset.rotationDeg + user.rotationDeg) * Math.PI / 180);
    const scale = preset.scale * user.scale / 10000;
    ctx.scale(scale, scale);
    if (prop.image && prop.bitmap) {
      const { width, height } = prop.image;
      ctx.drawImage(prop.bitmap, -width / 2, -height / 2, width, height);
    }
    for (const { path, fill, stroke, strokeWidth } of prop.paths) {
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill(path);
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = strokeWidth ?? 1;
        ctx.stroke(path);
      }
    }
    ctx.restore();
  }
}
