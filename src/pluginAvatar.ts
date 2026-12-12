import type { AvatarFrame, AvatarTools } from '@yierbubu/plugin-sdk';
import { characterPalette, drawBearScene, scene, type Workstation } from './bearScene';
import { drawActionLayers, drawActionOverlay, sampleActionExit, sampleActionPose } from '../plugins/builtin/interactions/src/timeline';
import { smoothStep } from '@yierbubu/plugin-sdk/drawing';
import { shortIdleActions } from '../plugins/builtin/interactions/src/behavior';
import { drawCheekPinchFrame } from './cheekPinch';
import { deskIdleExitPoseAt, deskIdlePoseAt } from '../plugins/builtin/interactions/src/idleActions';
import { defaultKeyboardLayout, keyForCode, keyHand, keyPoint, keyPosition, type KeyPlacement } from './keyboard';
import { mouseGripPoint, mouseHomeFor } from './mouse';
import { headAnchorInSlot } from './scene/anchors';
import { actionPresenter } from './pluginActionRenderer';
import { actionRenderer } from './pluginActions';
import { characterSwitchMs, drawCharacterSwitch, switchSpritesReady } from './characterSwitch';
import { stretchChairMotion, stretchDurationMs, stretchPoseAt } from '../plugins/builtin/interactions/src/stretchMotion';

const tapCodes = ['KeyF', 'KeyJ', 'KeyT', 'KeyK'];
const depths = new Map<KeyPlacement, number>();
const workstation: Workstation = {
  pressDepths: depths, mouse: { ...mouseHomeFor(defaultKeyboardLayout) },
  devicesFacePet: false, keyboardLayout: defaultKeyboardLayout,
};
// 绘制器复用宿主现有动画，插件只提供语义帧和独立于窗口的相对手势。
function drawAvatar(ctx: CanvasRenderingContext2D, frame: AvatarFrame) {
  const { character, elapsedMs: elapsed, headMotion: gesture, stretchElapsedMs,
    devices: { devicesFacePet, keyboardLayout } } = frame;
  const action = frame.action;
  if (frame.actionPose || action) {
    workstation.devicesFacePet = devicesFacePet;
    workstation.keyboardLayout = keyboardLayout;
    depths.clear();
    Object.assign(workstation.mouse, mouseHomeFor(keyboardLayout));
    const definition = action?.definition;
    const animation = definition ? actionRenderer(definition) : undefined;
    const facing = definition?.facing ?? frame.facing ?? 'left';
    const pose = action && !animation ? sampleActionPose(action.definition, action.elapsedMs) : undefined;
    const fade = action?.exitElapsedMs !== undefined && !animation
      ? 1 - smoothStep(action.exitElapsedMs / (definition?.exitMs ?? 180)) : 1;
    const actionPose = frame.actionPose ?? (pose && action?.exitElapsedMs !== undefined
      ? sampleActionExit(pose, action.exitElapsedMs, action.definition.exitMs ?? 180) : pose);
    const rub = { x: 0, y: 0, amount: 0 };
    const base = ctx.getTransform();
    // 伙伴槽与自己槽共用原画稿和动作时长，避免送出端重新近似绘制一遍。
    const source = animation ? shortIdleActions[animation].durationMs : 0;
    const elapsed = definition?.motion ? (action?.elapsedMs ?? 0) : (action?.elapsedMs ?? 0) * source / (definition?.durationMs ?? source);
    const motion = action && animation ? deskIdlePoseAt(animation, elapsed, character, definition?.motion) : null;
    const idle = motion && action?.exitElapsedMs !== undefined ? deskIdleExitPoseAt(motion, action.exitElapsedMs) : motion;
    const presented = actionPresenter.draw(ctx, workstation, character, idle, {
      verticalOffset: 0,
      restOverlay() {},
      drawChairTransition: chair => drawBearScene(ctx, null, null, workstation, character, facing, rub, null, chair),
    });
    const hit = 'hit' in presented ? presented.hit
      : drawBearScene(ctx, null, null, workstation, character, facing, rub, null, undefined, 1,
        presented.idle, false, undefined, 0, undefined, actionPose);
    if (action) {
      drawActionLayers(ctx, action.definition, hit, action.elapsedMs, fade, characterPalette(ctx, character).fur);
      const overlay = action.definition.overlay;
      if (overlay?.text && overlay.fromMs <= action.elapsedMs && action.elapsedMs < overlay.untilMs) {
        const anchor = headAnchorInSlot('head_top', base, hit.transform);
        drawActionOverlay(ctx, { x: Math.max(32, Math.min(scene.width - 32, anchor.x)), y: Math.max(58, anchor.y) }, overlay, undefined);
      }
    }
    return hit;
  }
  const activity = stretchElapsedMs == null ? frame.activity : 'idle';
  const pose = activity === 'slacking' ? deskIdlePoseAt('phone', elapsed, character)
    : activity === 'sleeping' ? deskIdlePoseAt('sleep', elapsed, character) : null;
  const basePose = pose?.kind === 'phone' || pose?.kind === 'sleep' ? pose : null;
  // 两个角色共用本机的外观设置，各自维护键帽和鼠标的动画状态。
  depths.clear();
  workstation.devicesFacePet = devicesFacePet;
  workstation.keyboardLayout = keyboardLayout;
  Object.assign(workstation.mouse, mouseHomeFor(keyboardLayout));
  const rub = gesture?.action === 'pat_head' ? gesture : { x: 0, y: 0, amount: 0 };
  const interval = frame.intensity === 'high' ? 115 : frame.intensity === 'medium' ? 180 : 260;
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
  const stretch = !gesture && stretchElapsedMs != null
    ? stretchPoseAt(character, Math.min(stretchElapsedMs, stretchDurationMs)) : null;
  const chair = stretch ? stretchChairMotion(stretch.chairMs) : undefined;
  const hit = gesture?.action === 'pinch_cheek' && gesture.amount > 0
    ? drawCheekPinchFrame(ctx, workstation, character, { ...gesture, returning: false })
    : stretch?.artwork && chair
      ? actionPresenter.drawStretch(ctx, workstation, character, stretch.artwork, chair)
      : drawBearScene(ctx, right ? mousePaw : (paw ?? mousePaw), right ? paw : null, workstation,
        character, facing, rub, null, chair, 1, gesture ? null : basePose);
  return hit;
}

export const pluginAvatar: AvatarTools = {
  size: scene, stretchDurationMs, draw: drawAvatar,
  characterSwitchDurationMs: characterSwitchMs,
  drawCharacterSwitch(ctx, elapsed, from, to, devices) {
    if (!switchSpritesReady()) return false;
    workstation.devicesFacePet = devices.devicesFacePet;
    workstation.keyboardLayout = devices.keyboardLayout;
    depths.clear();
    Object.assign(workstation.mouse, mouseHomeFor(devices.keyboardLayout));
    drawCharacterSwitch(ctx, elapsed, from, to, 'left', workstation);
    return true;
  },
  sampleAction: sampleActionPose,
  drawActionLayers: (ctx, action, hit, elapsed, opacity, character) =>
    drawActionLayers(ctx, action, hit, elapsed, opacity, characterPalette(ctx, character).fur),
  headTop: (base, head) => headAnchorInSlot('head_top', base, head),
};
