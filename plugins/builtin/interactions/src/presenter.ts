import type { ActionDrawingTools, ChairMotion, Character, HeadHitArea } from '@yierbubu/plugin-sdk';
import { createCheekRubRenderer } from './cheekRub';
import type { BearIdlePose, DeskIdlePose } from './idleActions';
import { createMakeupRenderer } from './makeup';
import { createStretchRenderer } from './stretch';
import { stretchChairMotion } from './stretchMotion';

export function createActionPresenter<Workstation>(tools: ActionDrawingTools<Workstation>) {
  const drawMakeup = createMakeupRenderer(tools);
  const drawCheekRub = createCheekRubRenderer(tools);
  const drawStretch = createStretchRenderer(tools);
  return {
    drawStretch,
    // 带专用画稿的动作决定自己的绘制顺序，普通姿势仍可交给通用角色绘制器。
    draw(
      ctx: CanvasRenderingContext2D, workstation: Workstation, character: Character, idle: DeskIdlePose | null,
      options: {
        verticalOffset: number;
        restOverlay(): void;
        drawChairTransition(chair: ChairMotion): HeadHitArea;
      },
    ): { hit: HeadHitArea } | { idle: BearIdlePose | null } {
      if (idle?.kind === 'makeup') return { hit: drawMakeup(ctx, workstation, idle.pose) };
      if (idle?.kind === 'cheekRub') {
        ctx.save();
        ctx.translate(0, options.verticalOffset);
        const hit = drawCheekRub(ctx, workstation, character, idle.pose);
        ctx.restore();
        options.restOverlay();
        return { hit };
      }
      if (idle?.kind === 'stretch') {
        const chair = stretchChairMotion(idle.pose.chairMs);
        return { hit: idle.pose.artwork
          ? drawStretch(ctx, workstation, character, idle.pose.artwork, chair)
          : options.drawChairTransition(chair) };
      }
      return { idle };
    },
  };
}
