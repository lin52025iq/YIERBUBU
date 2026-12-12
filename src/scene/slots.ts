import type { SceneSlots, SlotDisplayMode } from '@yierbubu/plugin-sdk';

export function layoutSlots(mode: SlotDisplayMode, gapPercent: number): SceneSlots {
  const gap = gapPercent / 100;
  const showLocal = mode !== 'remote';
  const showPeer = mode !== 'local';
  const both = showLocal && showPeer;
  return {
    width: both ? 2 + gap : 1,
    local: { visible: showLocal, offset: 0 },
    peer: { visible: showPeer, offset: both ? 1 + gap : 0 },
    // 紧凑布局按重叠中线判定命中，宽松布局保留可拖动窗口的空白。
    peerBoundary: both ? 1 + (gap < 0 ? gap / 2 : gap) : 0,
  };
}
