// 桌面锚点以单槽场景为基准。窗口尺寸、双人间距和缩放在槽位层处理。
export const slotAnchors = { sleep_spot: { x: 248, y: 333 } } as const;

const headAnchors = {
  head_top: { x: 103, y: 28 },
  cheek_left: { x: 72, y: 104 },
  cheek_right: { x: 162, y: 104 },
};

export function headAnchorInSlot(
  anchor: keyof typeof headAnchors, slotToCanvas: DOMMatrix, headToCanvas: DOMMatrix,
) {
  return slotToCanvas.inverse().transformPoint(headToCanvas.transformPoint(headAnchors[anchor]));
}
