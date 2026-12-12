import './style.css';
import {
  defaultKeyboardLayout, isKeyboardLayout, isMainTypingKey, keyAtPoint, keyForCode, keyHand, keyPoint, keyPosition,
  type KeyboardLayout, type KeyPlacement,
} from './keyboard';
import {
  addMouseClickEffect, drawMouseClickEffects, emptyMouseButtonDepths, mouseGripPoint, mouseHomeFor,
  type MouseButton, type MouseClickEffect, type MousePosition,
} from './mouse';
import { drawBearScene, drawSceneChair, scene, type Character, type HeadHitArea, type HeadRubMotion, type PawMotion } from './bearScene';
import { drawFishingFrame, fishingEntryFrame, fishingFrameMs } from './fishing';
import { fishingChairMotion, fishingEnterMs, fishingHandoff } from './fishingChairMotion';
import { smoothStep } from './drawUtils';
import {
  bobaDurationMs, deepSleepIdleMs, deskIdleEnterMs, deskIdleExitPoseAt, deskIdleFrameMs, deskIdlePoseAt, idleDelayMs,
  isLateNight, shortIdleCooldownMs, teaDurationMs, shortIdleMaxMs, shortIdleMinMs, shortIdleTriggerChance, type DeskIdlePose,
  type IdleKind,
} from './idleActions';
import { characterSwitchMs, drawCharacterSwitch, switchSpritesReady } from './characterSwitch';
import { drawEntrance, entranceMs } from './entrance';
import { drawExit, exitMs, redrawWhenExitLoads, releaseExitBuffer } from './exit';
import { drawStretchFrame } from './stretch';
import { stretchChairMotion, stretchDurationMs } from './stretchMotion';
import { whistleDurationMs } from './whistle';
import { drawMakeupFrame } from './makeup';
import { makeupDurationMs, makeupNextFrameIn } from './makeupMotion';
import { nosePickDurationMs, nosePickNextFrameIn } from './nosePick';
import { noodleDurationMs } from './noodle';
import { drumstickDurationMs } from './drumstick';
import { drawCheekRubFrame } from './cheekRub';
import { cheekRubDurationMs, cheekRubExitDuration } from './cheekRubMotion';
import { drawCheekPinchFrame, type CheekPinchMotion } from './cheekPinch';
import {
  addCanvasKeyProjection, clearCanvasKeyProjections, clearDomKeyProjections, drawCanvasKeyProjections,
  showKeyProjection, type CanvasKeyProjection,
} from './keyProjection';
import { defaultRestReminder, tauri, type PassThroughCursor, type PetPreferences, type PetSettings } from './desktopApi';
import {
  drawRestReminderButton, drawRestReminderTitle, positionRestReminderButton, restReminderButtonDelayMs,
  restReminderResponseMs, restReminderSceneOffset, restReminderTitleFrameMs,
} from './restReminder';

import { RemoteClient, remoteStatusLabel, type RemoteStatus } from './remote/client';
import { drawRemoteScene, type RemoteGesture } from './remote/scene';
import {
  emptyRemoteSettings, gestureRadius, gestureTimeoutMs, isAction, preferredRemoteDisplay, remoteConfigured,
  type Activity, type ActivitySnapshot, type RemoteDisplayMode,
  type GesturePose, type RemoteAction, type RemoteSettings,
} from './remote/protocol';

const remoteMenuActions = { drink_boba: 'boba', eat_noodles: 'noodle', stretch: 'stretch' } as const;
const contactProgress = 0.75;
const minTapProgress = 0.94;
const changeKeySeconds = 0.06;
const mouseIdleDelayMs = 350;
const typingIdleDelayMs = 450;
const keyReleaseForMouse = 0.38;
const headRubRadius = 78;
const windowDragThreshold = 4;
const rapidKeyGapMs = 300;
const sweatDelayMs = 3_000;
const sweatFadeMs = 240;
const fishingExitMs = 1_340;
const fishingCycleStartMs = fishingEnterMs * fishingHandoff;
const fishingEntryOffsetMs = 62;
const passThroughHoverOpacity = 50;
const passThroughHoverRecheckMs = 100;
const restReminderAnnouncement = '休息时间到';

type PetAction =
  | { kind: 'key' | 'backgroundKey'; code: string; down: boolean }
  | { kind: 'mouse'; dx: number; dy: number }
  | { kind: 'mouseButton'; button: MouseButton; down: boolean }
  | { kind: 'activity' }
  | { kind: 'reset' };

const petWindow = tauri?.window.getCurrentWindow();
if (petWindow) document.documentElement.classList.add('desktop-pet');

interface KeyMotion {
  key: KeyPlacement;
  holds: number;
  progress: number;
  completingTap: boolean;
  expandedMousePaw: boolean;
}

interface MouseButtonMotion {
  held: boolean;
  progress: number;
  completingTap: boolean;
}

const mouseButtonOrder: readonly MouseButton[] = ['left', 'right', 'middle'];
const mouseButtonLabels: Record<MouseButton, string> = {
  left: '左键',
  right: '右键',
  middle: '滚轮键',
};

function mouseButtonFromDom(button: number): MouseButton | undefined {
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return undefined;
}

interface HandTarget {
  id: KeyPlacement | 'mouse';
  pose: PawMotion;
}

interface HandMotion {
  target: HandTarget['id'] | null;
  pose: PawMotion | null;
  from: PawMotion | null;
  travel: number;
}

interface HeadRubGesture {
  pointerId: number;
  start: MousePosition;
  offset: MousePosition;
}

interface PendingKeyTap {
  pointerId: number;
  start: MousePosition;
  key: KeyPlacement;
}

interface FishingMotion {
  amount: number;
  elapsedMs: number;
}

type LongIdleKind = 'fishing' | 'phone';
type RestReminder =
  | { phase: 'rubbing'; respondBy: number | null }
  | { phase: 'closing'; rubbingElapsedMs: number; stretch: boolean }
  | { phase: 'stretching' };

const shortIdleActions = {
  tea: { durationMs: teaDurationMs, weight: 2 },
  boba: { durationMs: bobaDurationMs, weight: 2 },
  noodle: { durationMs: noodleDurationMs, weight: 0 },
  drumstick: { durationMs: drumstickDurationMs, weight: 0 },
  cheekRub: { durationMs: cheekRubDurationMs, weight: 2 },
  stretch: { durationMs: stretchDurationMs, weight: 2 },
  whistle: { durationMs: whistleDurationMs, weight: 1 },
  makeup: {
    durationMs: makeupDurationMs, weight: 2, nextFrameIn: makeupNextFrameIn,
    ready: (character: Character) => character === '一二',
  },
  nosePick: {
    durationMs: nosePickDurationMs, weight: 2, nextFrameIn: (elapsedMs: number) => nosePickNextFrameIn(elapsedMs, deskIdleFrameMs),
    ready: (character: Character) => character === '布布',
  },
};
type ShortIdleKind = keyof typeof shortIdleActions;
const shortIdleKinds = Object.keys(shortIdleActions) as ShortIdleKind[];

function isShortIdle(kind: string): kind is ShortIdleKind {
  return Object.hasOwn(shortIdleActions, kind);
}

function pickShortIdle(character: Character): ShortIdleKind {
  const available = shortIdleKinds.filter(kind => {
    const action = shortIdleActions[kind];
    return action.weight > 0 && (!('ready' in action) || action.ready(character));
  });
  let draw = Math.random() * available.reduce((total, kind) => total + shortIdleActions[kind].weight, 0);
  for (const kind of available) {
    draw -= shortIdleActions[kind].weight;
    if (draw < 0) return kind;
  }
  return available[available.length - 1];
}

function randomShortIdleDelay(): number {
  return shortIdleMinMs + Math.random() * (shortIdleMaxMs - shortIdleMinMs);
}

type IdleExit =
  | { kind: 'fishing'; at: number; elapsedMs: number }
  | { kind: 'desk'; at: number; from: DeskIdlePose; manual?: boolean };

const idleDescriptions: Record<IdleKind, string> = {
  fishing: '正在摸鱼',
  phone: '正在偷偷玩手机',
  tea: '正在喝热茶',
  boba: '正在喝珍珠奶茶',
  noodle: '正在吃泡面',
  drumstick: '正在吃鸡腿',
  cheekRub: '正在揉脸',
  stretch: '正在伸懒腰',
  whistle: '正在吹口哨',
  makeup: '正在补妆',
  nosePick: '正在抠鼻屎',
  sleep: '正在打瞌睡',
};

function idleEnterDuration(kind: IdleKind): number {
  return kind === 'fishing' ? fishingEnterMs : deskIdleEnterMs[kind];
}

const canvas = document.querySelector<HTMLCanvasElement>('#bear-scene');
const status = document.querySelector<HTMLParagraphElement>('#press-status');
const characters = document.querySelector<HTMLFieldSetElement>('#characters');
const context = canvas?.getContext('2d');

if (!canvas || !status || !context || !characters) {
  throw new Error('一二和布布的画面需要 Canvas 2D、角色选择和按键状态提示。');
}

void startBearScene(canvas, context, status, characters);

function pressDepthAt(progress: number): number {
  return Math.max(0, (progress - contactProgress) / (1 - contactProgress));
}

function keyTarget(motion: KeyMotion | null, devicesFacePet: boolean, keyboardLayout: KeyboardLayout): HandTarget | null {
  if (!motion) return null;
  const depth = pressDepthAt(motion.progress);
  return {
    id: motion.key,
    pose: {
      aim: keyPoint(motion.key, depth, devicesFacePet, keyboardLayout),
      swing: Math.min(1, motion.progress / contactProgress),
      pressDepth: depth,
    },
  };
}

function updateHand(hand: HandMotion, target: HandTarget | null, seconds: number): boolean {
  if (!target) {
    hand.target = null;
    hand.pose = null;
    hand.from = null;
    return false;
  }

  const next = target.pose;
  if (hand.target !== target.id) {
    hand.target = target.id;
    hand.from = hand.pose;
    hand.travel = 0;
  }

  // 同一只爪换键或在键盘和鼠标之间切换时，从当前画面接着走。
  hand.travel = Math.min(1, hand.travel + seconds / changeKeySeconds);
  if (hand.from && hand.travel < 1) {
    const mix = hand.travel * hand.travel * (3 - 2 * hand.travel);
    const from = hand.from;
    hand.pose = {
      aim: { x: from.aim.x + (next.aim.x - from.aim.x) * mix, y: from.aim.y + (next.aim.y - from.aim.y) * mix },
      swing: Math.max(0, from.swing + (next.swing - from.swing) * mix - 0.26 * Math.sin(Math.PI * mix)),
      pressDepth: from.pressDepth + (next.pressDepth - from.pressDepth) * mix,
      mouseGrip: (from.mouseGrip ?? 0) * (1 - mix) + (next.mouseGrip ?? 0) * mix,
    };
    return true;
  }

  hand.pose = next;
  hand.from = null;
  return false;
}

function approach(value: number, target: number, blend: number, tolerance: number): number {
  const next = value + (target - value) * blend;
  return Math.abs(next - target) < tolerance ? target : next;
}

async function startBearScene(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  status: HTMLParagraphElement,
  characters: HTMLFieldSetElement,
): Promise<void> {
  const header = characters.closest('header')!;
  const stage = canvas.closest<HTMLDivElement>('.scene-stage')!;
  const projectionControl = document.querySelector<HTMLInputElement>('#pet-key-projection')!;
  const layoutControl = document.querySelector<HTMLSelectElement>('#pet-keyboard-layout');
  const projectionLayer = document.querySelector<HTMLDivElement>('#key-projections')!;
  // The native button owns input and focus. The canvas also paints it for X11's native presentation.
  const restButton = document.querySelector<HTMLButtonElement>('#rest-reminder-acknowledge')!;
  const remoteTools = document.querySelector<HTMLDivElement>('#remote-tools')!;
  const remoteMenu = document.querySelector<HTMLDivElement>('#remote-menu')!;
  const remoteCompose = document.querySelector<HTMLFormElement>('#remote-compose')!;
  const remoteMessage = document.querySelector<HTMLInputElement>('#remote-message')!;
  const remoteFeedback = document.querySelector<HTMLParagraphElement>('#remote-feedback')!;
  let remoteSettings = emptyRemoteSettings;
  let displayMode: RemoteDisplayMode = 'local';
  const gapInSlots = () => (remoteSettings.characterGapPercent ?? 0) / 100;
  const layoutWidthInSlots = () => displayMode === 'both' ? 2 + gapInSlots() : 1;
  const slotWidth = () => canvas.width / layoutWidthInSlots();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  positionRestReminderButton(restButton);
  const canvasProjections: CanvasKeyProjection[] = [];
  let inputEnabled = true;
  const displayContext = ctx;
  let frameBuffer: HTMLCanvasElement | undefined;
  let baseOpacity = 100;
  let sceneOpacity = 100;
  let passThroughCursor: PassThroughCursor | null = null;
  let passThroughHovered = false;
  let lastHoverCheckAt = -Infinity;
  let exitStartedAt: number | null = null;
  let nativeFrameEnabled = true;
  let nativeFrameVisible = false;
  let nativeFrameTimer: number | undefined;
  let nativeFramePending = false;
  let nativeFrameDirty = false;
  let projectionEnabled = projectionControl.checked;
  let restPreferences = defaultRestReminder;
  const depths = new Map<KeyPlacement, number>();
  const initialLayout: KeyboardLayout = layoutControl && isKeyboardLayout(layoutControl.value)
    ? layoutControl.value : defaultKeyboardLayout;
  const mouse = { ...mouseHomeFor(initialLayout) };
  const workstation = {
    pressDepths: depths,
    mouse,
    mouseButtons: { ...emptyMouseButtonDepths },
    devicesFacePet: false,
    keyboardLayout: initialLayout,
  };
  let character = syncCharacter();

  function applySceneOpacity(): void {
    const percentage = passThroughHovered && exitStartedAt === null
      ? Math.min(baseOpacity, passThroughHoverOpacity)
      : baseOpacity;
    if (sceneOpacity !== percentage) {
      sceneOpacity = percentage;
      queueNativeFrame();
    }
    const opacity = String(percentage / 100);
    if (stage.style.opacity !== opacity) stage.style.opacity = opacity;
  }

  function setBaseOpacity(percentage: number): void {
    baseOpacity = percentage;
    applySceneOpacity();
  }

  function startPetDragging(): void {
    if (!tauri) return;
    void tauri.core.invoke('start_pet_dragging').catch((error: unknown) => {
      console.error('拖动桌宠窗口失败', error);
    });
  }

  function isCursorOnCharacter(cursor: PassThroughCursor): boolean {
    if (canvas.width <= 0 || canvas.height <= 0) return false;
    const x = Math.min(canvas.width - 1, Math.max(0, Math.floor(cursor.x * canvas.width)));
    const y = Math.min(canvas.height - 1, Math.max(0, Math.floor(cursor.y * canvas.height)));
    return ctx.getImageData(x, y, 1, 1).data[3] > 0;
  }

  function syncPassThroughHover(force = false): void {
    if (!passThroughCursor || exitStartedAt !== null) {
      lastHoverCheckAt = -Infinity;
      if (!passThroughHovered) return;
      passThroughHovered = false;
      applySceneOpacity();
      return;
    }
    const now = performance.now();
    if (!force && now - lastHoverCheckAt < passThroughHoverRecheckMs) return;
    lastHoverCheckAt = now;
    const hovered = isCursorOnCharacter(passThroughCursor);
    if (passThroughHovered === hovered) return;
    passThroughHovered = hovered;
    applySceneOpacity();
  }

  if (tauri) {
    const { core } = tauri;
    try {
      const settings = await core.invoke<PetSettings>('get_pet_settings');
      inputEnabled = settings.inputEnabled;
      remoteSettings = settings.remote ?? emptyRemoteSettings;
      if (settings.linuxInput !== undefined && settings.linuxInput !== 'wayland') {
        const buffer = document.createElement('canvas');
        const drawingContext = buffer.getContext('2d');
        if (drawingContext) {
          frameBuffer = buffer;
          ctx = drawingContext;
          displayContext.globalCompositeOperation = 'copy';
        }
      }
      character = settings.preferences.character;
      projectionEnabled = settings.preferences.keyProjection;
      restPreferences = settings.preferences.restReminder ?? defaultRestReminder;
      workstation.devicesFacePet = settings.preferences.devicesFacePet;
      passThroughCursor = settings.passThroughCursor ?? null;
      if (isKeyboardLayout(settings.preferences.keyboardLayout)) {
        workstation.keyboardLayout = settings.preferences.keyboardLayout;
        Object.assign(mouse, mouseHomeFor(workstation.keyboardLayout));
      }
      setBaseOpacity(settings.preferences.opacity);
    } catch (error) {
      console.error('读取桌宠设置失败', error);
    }
    canvas.tabIndex = 0;
    canvas.title = '按住头顶揉一揉，按住左脸颊捏一捏，拖动身体或键盘移动桌宠，右键打开桌宠菜单';
    canvas.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (isRemotePoint(event)) {
        openRemoteMenu();
        return;
      }
      resetMouseButtons();
      clearMouseClickEffects(80);
      void core.invoke('open_pet_menu', { x: event.clientX, y: event.clientY }).catch((error: unknown) => {
        console.error('打开桌宠菜单失败', error);
        status.textContent = '打开桌宠菜单失败';
      });
    });
  } else {
    projectionControl.addEventListener('change', () => setProjectionEnabled(projectionControl.checked));
    layoutControl?.addEventListener('change', () => {
      if (isKeyboardLayout(layoutControl.value)) setKeyboardLayout(layoutControl.value);
    });
    characters.addEventListener('change', () => selectCharacter(syncCharacter()));
  }

  let selectedCharacter = character;
  let characterSwitch: { to: Character; startedAt: number } | null = null;
  let gazeKey: KeyPlacement | undefined;
  let windowVisible = true;
  function isHidden(): boolean {
    return document.hidden || !windowVisible;
  }

  let entranceStartedAt: number | null = isHidden() ? null : performance.now();
  const inputs = new Map<string, KeyMotion>();
  const motions = new Map<KeyPlacement, KeyMotion>();
  const mouseButtons: Record<MouseButton, MouseButtonMotion> = {
    left: { held: false, progress: 0, completingTap: false },
    right: { held: false, progress: 0, completingTap: false },
    middle: { held: false, progress: 0, completingTap: false },
  };
  const mouseClickEffects: MouseClickEffect[] = [];
  const left: HandMotion = { target: null, pose: null, from: null, travel: 1 };
  const right: HandMotion = { ...left };
  const headRub: HeadRubMotion = { x: 0, y: 0, amount: 0 };
  const cheekPinch: CheekPinchMotion = { x: 0, y: 0, amount: 0, returning: false };
  let headHitArea: HeadHitArea | null = null;
  let headRubGesture: HeadRubGesture | null = null;
  let cheekPinchGesture: HeadRubGesture | null = null;
  let pendingKeyTap: PendingKeyTap | null = null;
  let pointer: MousePosition | null = null;
  let nativeMouse = false;
  let mouseIdleTimer: number | undefined;
  let leftMainUntil = -Infinity;
  let rightMainUntil = -Infinity;
  let typingIdleTimer: number | undefined;
  let typingLean = 0;
  let frameId: number | null = null;
  let previousTime = 0;
  let typingStartedAt = -Infinity;
  let lastKeyPressAt = -Infinity;
  let sweat: { startedAt: number; lastPressAt: number } | null = null;
  let sweatIdleTimer: number | undefined;
  let lastActivityAt = performance.now();
  let activeIdle: { kind: IdleKind; startedAt: number; manual?: boolean } | null = null;
  let idleExit: IdleExit | null = null;
  let pendingSleep = false;
  let lastLongIdle: LongIdleKind | null = null;
  let lastShortIdleEndedAt = -Infinity;
  let shortIdleAttemptedForAt = -1;
  let shortIdleDelayMs = randomShortIdleDelay();
  let idleTimer: number | undefined;
  let idleTimerAt = Infinity;
  let fishingFrameVisible = false;
  let restReminder: RestReminder | null = null;
  let restDueAt = Infinity;
  let restTimer: number | undefined;

  let remotePeer: ActivitySnapshot | null = null;
  let remoteStatus: RemoteStatus = 'off';
  let remotePoseAt = performance.now();
  let remoteHit: HeadHitArea | null = null;
  let pendingRemoteDrag: { pointerId: number; start: MousePosition } | null = null;
  let remoteTimer: number | undefined;
  let remoteTimerAt = Infinity;
  let remotePreview: (RemoteGesture & {
    pointerId: number;
    start: MousePosition;
    delivery?: ReturnType<RemoteClient['startGesture']>;
    releasedAt?: number;
  }) | null = null;
  let incomingTouch: (
    | { mode: 'legacy'; action: RemoteGesture['action']; startedAt: number }
    | { mode: 'live'; id: string; action: RemoteGesture['action']; pose: GesturePose; target: GesturePose;
        updatedAt: number; drawnAt: number; releasedAt?: number }
  ) | null = null;
  let bubble: { text: string; until: number } | null = null;
  const queuedBubbles: { text: string; duration: number }[] = [];
  let notice: { text: string; until: number } | null = null;
  let remoteClickSuppressedUntil = 0;

  function localSnapshot(): ActivitySnapshot {
    const now = performance.now();
    const typing = now - lastKeyPressAt < 650;
    const idle = activeIdle?.kind;
    const activity: Activity = idle === 'sleep' ? 'sleeping'
      : idle === 'fishing' || idle === 'phone' ? 'slacking'
      : typing ? 'typing' : mouseIdleTimer !== undefined ? 'mouse' : 'idle';
    return {
      activity, intensity: typing ? sweat ? 'high' : now - typingStartedAt > 450 ? 'medium' : 'low' : 'low',
      characterId: character === '布布' ? 'bubu' : 'yier', dnd: remoteSettings.dnd,
    };
  }

  function canReceiveRemoteAction(replacingFinishedGesture = false) {
    // 已有的本地手势、提醒或主动点播优先。
    return !isHidden() && exitStartedAt === null && entranceStartedAt === null && !characterSwitch
      && !restReminder && !isManualInteractionActive() && (!incomingTouch || replacingFinishedGesture) && !headRubGesture
      && !cheekPinchGesture && !pendingKeyTap;
  }

  const remoteClient = new RemoteClient({
    getState: localSnapshot,
    status(next) {
      remoteStatus = next;
      void tauri?.core.invoke('set_remote_status', { status: next }).catch(console.error);
      invalidateRemote();
    },
    peer(next) {
      if (remotePeer?.activity !== next?.activity || remotePeer?.characterId !== next?.characterId) {
        remotePoseAt = performance.now();
      }
      remotePeer = next;
      if (!next) {
        resetRemotePresentation();
        if (clearIncomingRemoteTouch()) scheduleMotion();
      }
      invalidateRemote();
    },
    action(action) {
      if (!canReceiveRemoteAction()) return;
      if (action === 'pat_head' || action === 'pinch_cheek') {
        incomingTouch = { mode: 'legacy', action, startedAt: performance.now() };
        updateSceneLabel();
        invalidateRemote();
      } else {
        triggerInteraction(remoteMenuActions[action]);
      }
    },
    gesture(frame) {
      const now = performance.now();
      if (frame.phase === 'start') {
        // 已结束的长手势可能还在回弹，新手势可以接过这一帧。
        const previous = incomingTouch;
        const finished = previous?.mode === 'live'
          && (previous.releasedAt !== undefined || now - previous.updatedAt >= gestureTimeoutMs);
        if (!canReceiveRemoteAction(finished)) return;
        const { x, y, amount } = frame;
        incomingTouch = {
          mode: 'live', id: frame.id, action: frame.action, pose: { x, y, amount }, target: { x, y, amount },
          updatedAt: now, drawnAt: now,
        };
        updateSceneLabel();
      } else {
        if (incomingTouch?.mode !== 'live' || incomingTouch.id !== frame.id || incomingTouch.releasedAt !== undefined) return;
        if (frame.phase === 'end') incomingTouch.releasedAt = now;
        else {
          incomingTouch.target = { x: frame.x, y: frame.y, amount: frame.amount };
          incomingTouch.updatedAt = now;
        }
      }
      invalidateRemote();
    },
    bubble(text, duration) {
      if (displayMode === 'local' || isHidden()) return;
      if (!bubble) bubble = { text, until: performance.now() + duration };
      else if (queuedBubbles.length < 2) queuedBubbles.push({ text, duration });
      invalidateRemote();
    },
    notice: showRemoteNotice,
  });

  function incomingTouchPose(touch: NonNullable<typeof incomingTouch>, now: number) {
    if (touch.mode === 'legacy') {
      const elapsed = now - touch.startedAt;
      if (elapsed >= 900) return null;
      const amount = Math.sin(Math.PI * elapsed / 900);
      invalidateRemote(33);
      return {
        x: (touch.action === 'pinch_cheek' ? -35 : Math.sin(elapsed / 80) * 22) * amount,
        y: 10 * amount, amount, returning: elapsed > 450,
      };
    }

    // 丢失结束帧时也能回弹。接收端用本地时间平滑采样之间的位移，不依赖双方时钟。
    if (touch.releasedAt === undefined && now - touch.updatedAt >= gestureTimeoutMs) touch.releasedAt = now;
    if (touch.releasedAt !== undefined) {
      const progress = Math.min(1, (now - touch.releasedAt) / 260);
      if (progress >= 1) return null;
      const strength = 1 - smoothStep(progress);
      invalidateRemote(16);
      return { x: touch.pose.x * strength, y: touch.pose.y * strength,
        amount: touch.pose.amount * strength, returning: true };
    }

    const blend = 1 - Math.exp(-(now - touch.drawnAt) / 35);
    touch.drawnAt = now;
    let moving = false;
    for (const key of ['x', 'y', 'amount'] as const) {
      const difference = touch.target[key] - touch.pose[key];
      if (Math.abs(difference) <= (key === 'amount' ? 0.01 : 0.25)) touch.pose[key] = touch.target[key];
      else {
        touch.pose[key] += difference * blend;
        moving = true;
      }
    }
    invalidateRemote(moving ? 16 : Math.max(1, touch.updatedAt + gestureTimeoutMs - now));
    return { ...touch.pose, returning: false };
  }

  function clearIncomingRemoteTouch() {
    if (!incomingTouch) return false;
    incomingTouch = null;
    updateSceneLabel();
    return true;
  }

  function stopRemotePreview() {
    remoteClient.finishGesture();
    const pointerId = remotePreview?.pointerId ?? pendingRemoteDrag?.pointerId;
    remotePreview = null;
    pendingRemoteDrag = null;
    if (pointerId !== undefined && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
  }

  function resetRemotePresentation() {
    stopRemotePreview();
    bubble = null;
    queuedBubbles.length = 0;
    notice = null;
  }

  function applyRemoteSettings(next: RemoteSettings) {
    const previousMode = displayMode;
    const previousWidth = layoutWidthInSlots();
    remoteSettings = next;
    displayMode = remoteConfigured(next) ? preferredRemoteDisplay(next) : 'local';
    stage.classList.toggle('dual-pet', displayMode === 'both');
    stage.classList.toggle('remote-only-pet', displayMode === 'remote');
    stage.style.setProperty('--local-slot-width', `${100 / layoutWidthInSlots()}%`);
    if (displayMode !== previousMode) {
      // 角色改变位置时，结束旧命中区上的手势，但保留连接。
      resetRemotePresentation();
      closeRemoteTools();
      clearKeyProjections();
      if (displayMode === 'remote') status.setAttribute('aria-hidden', 'true');
      else status.removeAttribute('aria-hidden');
      updateSceneLabel();
      scheduleMotion();
    } else if (layoutWidthInSlots() !== previousWidth) {
      // 间距变化时远端命中坐标已移动，结束旧手势但保留消息气泡和联机状态。
      stopRemotePreview();
      scheduleMotion();
    }
    if (next.dnd) {
      if (clearIncomingRemoteTouch()) scheduleMotion();
      bubble = null;
      queuedBubbles.length = 0;
    }
    const dndButton = remoteMenu.querySelector<HTMLButtonElement>('[data-command="dnd"]')!;
    dndButton.textContent = next.dnd ? '关闭免打扰' : '开启免打扰';
    if (tauri) remoteClient.configure(next, !isHidden());
    invalidateRemote();
  }

  function invalidateRemote(delay = 0) {
    if (isHidden() || (displayMode === 'local' && !incomingTouch)) return;
    const due = performance.now() + delay;
    if (remoteTimer !== undefined && remoteTimerAt <= due) return;
    window.clearTimeout(remoteTimer);
    remoteTimerAt = due;
    remoteTimer = window.setTimeout(() => {
      remoteTimer = undefined;
      remoteTimerAt = Infinity;
      if (!isHidden()) render();
    }, delay);
  }

  function renderRemote(now: number) {
    if (displayMode === 'local' || exitStartedAt !== null) {
      remoteHit = null;
      return;
    }
    if (remotePreview?.releasedAt !== undefined) {
      remotePreview.amount = Math.max(0, 1 - (now - remotePreview.releasedAt) / 260);
      if (remotePreview.amount === 0) remotePreview = null;
    }
    if (bubble && now >= bubble.until) {
      const next = queuedBubbles.shift();
      bubble = next ? { text: next.text, until: now + next.duration } : null;
    }
    if (notice && now >= notice.until) notice = null;
    const labels: Record<Activity, string> = {
      idle: '在线', typing: '敲键中', mouse: '忙碌中', slacking: '摸鱼中', sleeping: '打盹中',
    };
    const badge = !remoteSettings.showRemoteBadge ? ''
      : remotePeer ? (remotePeer.dnd ? '免打扰中' : labels[remotePeer.activity]) : remoteStatusLabel[remoteStatus];
    const current = remotePeer?.characterId === 'yier' ? '一二' : remotePeer?.characterId === 'bubu' ? '布布'
      : character === '一二' ? '布布' : '一二';
    if (displayMode === 'remote') {
      canvas.setAttribute('aria-label', `${current}，${badge || (remotePeer ? '在线' : '未连接')}`);
    }
    const overlay = notice ? { text: notice.text, opacity: 1 }
      : bubble ? { text: bubble.text, opacity: Math.min(1, (bubble.until - now) / 400) } : null;
    ctx.save();
    ctx.setTransform(slotWidth() / scene.width, 0, 0, canvas.height / scene.height,
      displayMode === 'both' ? slotWidth() * (1 + gapInSlots()) : 0, 0);
    remoteHit = drawRemoteScene(ctx, now - remotePoseAt, remotePeer, current, remotePreview, badge, overlay, workstation);
    ctx.restore();
    if (remotePreview?.releasedAt !== undefined || (remotePeer && remotePeer.activity !== 'idle')) {
      invalidateRemote(33);
    } else {
      // 文字静止时等到淡出或到期，无需持续请求动画帧。
      const nextBubbleFrame = bubble ? Math.max(33, bubble.until - now - 400) : Infinity;
      const nextFrame = Math.min(nextBubbleFrame, notice ? notice.until - now : Infinity);
      if (Number.isFinite(nextFrame)) invalidateRemote(nextFrame);
    }
  }

  function isRemotePoint(event: MouseEvent) {
    if (displayMode !== 'both') return displayMode === 'remote';
    const box = canvas.getBoundingClientRect();
    const gap = gapInSlots();
    // 宽松时中间空白可以用来拖动窗口，紧凑时两槽共享边缘以重叠区域中线分界。
    const boundary = 1 + (gap < 0 ? gap / 2 : gap);
    return event.clientX >= box.left + box.width * boundary / layoutWidthInSlots();
  }

  function showRemoteNotice(text: string) {
    notice = { text, until: performance.now() + 2_000 };
    invalidateRemote();
    if (!remoteTools.hidden) {
      remoteFeedback.textContent = text;
      remoteFeedback.hidden = false;
    }
  }

  function showRemoteTools(compose: boolean) {
    if (displayMode === 'local') return;
    remoteTools.hidden = false;
    remoteMenu.hidden = compose;
    remoteCompose.hidden = !compose;
    remoteFeedback.hidden = true;
    // X11 的原生帧覆盖 WebView，操作菜单期间临时呈现 WebView 自己的画面。
    if (frameBuffer && nativeFrameVisible) clearNativeRemoteOverlay();
    // 右键打开时焦点原先留在画布，移入面板才能直接用 Esc 关闭。
    remoteTools.scrollTop = 0;
    (compose ? remoteMessage : remoteMenu).focus({ preventScroll: true });
  }

  function openRemoteMenu() {
    showRemoteTools(false);
  }

  function closeRemoteTools() {
    if (remoteTools.hidden) return;
    const restoreFocus = remoteTools.contains(document.activeElement) && document.hasFocus();
    remoteTools.hidden = true;
    remoteMessage.value = '';
    if (restoreFocus) canvas.focus({ preventScroll: true });
    invalidateRemote();
  }

  function clearNativeRemoteOverlay() {
    if (!nativeFrameVisible) return;
    nativeFrameVisible = false;
    void tauri?.core.invoke('present_pet_frame', new ArrayBuffer(0)).catch(console.error);
  }

  remoteTools.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (!button) return;
    const action = button.dataset.action;
    if (isAction(action)) {
      const error = remoteClient.sendAction(action);
      if (error) showRemoteNotice(error);
      else closeRemoteTools();
    } else if (button.dataset.command === 'compose') {
      showRemoteTools(true);
    } else if (button.dataset.command === 'close') {
      closeRemoteTools();
    } else if (button.dataset.command === 'settings') {
      closeRemoteTools();
      void tauri?.core.invoke('open_pet_settings').catch(() => showRemoteNotice('打开设置失败'));
    } else if (button.dataset.command === 'reconnect') {
      remoteClient.reconnect();
      closeRemoteTools();
    } else if (button.dataset.command === 'dnd') {
      void tauri?.core.invoke('set_remote_settings', { remote: { ...remoteSettings, dnd: !remoteSettings.dnd } })
        .catch(() => showRemoteNotice('保存免打扰设置失败'));
    }
  });
  remoteCompose.addEventListener('submit', event => {
    event.preventDefault();
    const error = remoteClient.sendBubble(remoteMessage.value.trim());
    if (error) showRemoteNotice(error);
    else closeRemoteTools();
  });
  remoteTools.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeRemoteTools();
    }
  });
  canvas.addEventListener('dblclick', event => {
    if (!isRemotePoint(event) || performance.now() < remoteClickSuppressedUntil) return;
    if (!remotePeer) showRemoteNotice('伙伴当前不在线');
    else showRemoteTools(true);
  });

  function clearRestTimer(): void {
    window.clearTimeout(restTimer);
    restTimer = undefined;
  }

  function armRestTimer(at: number): void {
    clearRestTimer();
    if (!Number.isFinite(at) || isHidden() || exitStartedAt !== null) return;
    const delay = Math.min(2_147_483_647, Math.max(1, Math.ceil(at - performance.now())));
    restTimer = window.setTimeout(() => {
      restTimer = undefined;
      if (performance.now() < at) armRestTimer(at);
      else render();
    }, delay);
  }

  function restartRestTimer(now: number): void {
    restDueAt = restPreferences.enabled ? now + restPreferences.minutes * 60_000 : Infinity;
    armRestTimer(restDueAt);
  }

  function finishRestReminder(now: number): void {
    if (!restReminder) return;
    restReminder = null;
    restButton.hidden = true;
    restartRestTimer(now);
  }

  function dismissRestReminder(now: number, stretch: boolean): void {
    if (restReminder?.phase !== 'rubbing' || activeIdle?.kind !== 'cheekRub') return;
    restReminder = { phase: 'closing', rubbingElapsedMs: now - activeIdle.startedAt, stretch };
    restButton.hidden = true;
    clearRestTimer();
    beginIdleExit(now);
    scheduleMotion();
  }

  function advanceRestReminder(now: number): boolean {
    if (isHidden() || exitStartedAt !== null || entranceStartedAt !== null) return false;
    if (restReminder?.phase === 'rubbing' && activeIdle?.kind === 'cheekRub') {
      if (restReminder.respondBy === null) {
        if (now - activeIdle.startedAt >= restReminderButtonDelayMs) {
          restReminder.respondBy = now + restReminderResponseMs;
          restButton.hidden = false;
          armRestTimer(restReminder.respondBy);
        }
      } else if (now >= restReminder.respondBy) {
        dismissRestReminder(now, false);
        return true;
      }
      return false;
    }
    if (restReminder) {
      if (activeIdle || idleExit) return false;
      if (restReminder.phase === 'closing' && restReminder.stretch) {
        restReminder = { phase: 'stretching' };
        startIdle('stretch', now, true);
        scheduleIdleTick(now);
        scheduleMotion();
        return true;
      }
      finishRestReminder(now);
      return false;
    }
    if (now < restDueAt || characterSwitch || selectedCharacter !== character || idleExit
      || isManualInteractionActive() || headRubGesture || cheekPinchGesture || pendingKeyTap) return false;
    if (activeIdle) {
      beginIdleExit(now);
    } else {
      restDueAt = Infinity;
      restReminder = { phase: 'rubbing', respondBy: null };
      stopCheekPinch(true);
      clearInput(true, true);
      startIdle('cheekRub', now, true);
      armRestTimer(now + restReminderButtonDelayMs);
      scheduleIdleTick(now);
    }
    scheduleMotion();
    return true;
  }

  function setRestPreferences(next = defaultRestReminder): void {
    if (restPreferences.enabled === next.enabled && restPreferences.minutes === next.minutes
      && restPreferences.condition === next.condition) return;
    restPreferences = next;
    const now = performance.now();
    if (!restReminder) restartRestTimer(now);
    else if (!next.enabled && restReminder.phase === 'rubbing') dismissRestReminder(now, false);
    else if (!next.enabled && restReminder.phase === 'closing') restReminder.stretch = false;
  }

  restButton.addEventListener('click', () => {
    if (restReminder?.phase !== 'rubbing' || restReminder.respondBy === null) return;
    const now = performance.now();
    dismissRestReminder(now, now < restReminder.respondBy);
    render();
  });
  for (const event of ['pointerenter', 'pointerleave', 'pointerdown', 'pointerup', 'focus', 'blur']) {
    restButton.addEventListener(event, () => {
      if (!restButton.hidden) scheduleMotion();
    });
  }

  function clearKeyProjections(): void {
    if (canvasProjections.length) {
      clearCanvasKeyProjections(canvasProjections);
      if (!isHidden()) queueMicrotask(render);
    }
    clearDomKeyProjections(projectionLayer);
  }

  function clearMouseClickEffects(recentMs?: number): void {
    if (!mouseClickEffects.length) return;
    if (recentMs === undefined) {
      mouseClickEffects.length = 0;
      return;
    }
    const cutoff = performance.now() - recentMs;
    for (let index = mouseClickEffects.length - 1; index >= 0; index--) {
      if (mouseClickEffects[index].startedAt >= cutoff) mouseClickEffects.splice(index, 1);
    }
  }

  function hasHeldMouseButton(): boolean {
    return mouseButtons.left.held || mouseButtons.right.held || mouseButtons.middle.held;
  }

  function resetMouseButtons(immediate = false): void {
    for (const button of mouseButtonOrder) {
      const motion = mouseButtons[button];
      motion.held = false;
      motion.completingTap = false;
      if (immediate) {
        motion.progress = 0;
        workstation.mouseButtons[button] = 0;
      }
    }
  }

  function setProjectionEnabled(enabled: boolean): void {
    projectionEnabled = enabled;
    if (!enabled) clearKeyProjections();
  }

  function setKeyboardLayout(next: KeyboardLayout): void {
    if (workstation.keyboardLayout === next) return;
    const prevHome = mouseHomeFor(workstation.keyboardLayout);
    const nextHome = mouseHomeFor(next);
    workstation.keyboardLayout = next;
    mouse.x = Math.max(nextHome.x - 10, Math.min(nextHome.x + 10, mouse.x + (nextHome.x - prevHome.x)));
    inputs.clear();
    motions.clear();
    depths.clear();
    gazeKey = undefined;
    finishKeyTap(false);
    clearKeyProjections();
    clearMouseClickEffects();
    if (left.target === 'mouse') left.from = null;
    else updateHand(left, null, 0);
    updateHand(right, null, 0);
    clearTypingIdle();
    scheduleMotion();
  }

  function fishingMotionAt(now: number): FishingMotion | null {
    if (activeIdle?.kind === 'fishing') {
      const elapsedMs = now - activeIdle.startedAt;
      return { elapsedMs, amount: Math.min(1, elapsedMs / fishingEnterMs) };
    }
    if (idleExit?.kind !== 'fishing') return null;
    const remaining = 1 - (now - idleExit.at) / fishingExitMs;
    if (remaining <= 0) {
      idleExit = null;
      return null;
    }
    const { elapsedMs } = idleExit;
    return { elapsedMs, amount: Math.min(1, elapsedMs / fishingEnterMs) * remaining };
  }

  function isFishingVisible(fishing: FishingMotion | null): fishing is FishingMotion {
    return fishing !== null && fishing.amount > 0;
  }

  function currentDeskIdleAt(now: number): DeskIdlePose | null {
    if (activeIdle && activeIdle.kind !== 'fishing') {
      return deskIdlePoseAt(activeIdle.kind, now - activeIdle.startedAt, character);
    }
    if (idleExit?.kind === 'desk') {
      const pose = deskIdleExitPoseAt(idleExit.from, now - idleExit.at);
      if (!pose) idleExit = null;
      return pose;
    }
    return null;
  }

  function pickLongIdle(now: number): IdleKind {
    // 深夜（23:00–05:00）满 2 分钟或持续无操作满 8 分钟直接趴睡；常规时段在摸鱼与偷偷玩手机间轮换。
    if (isLateNight() || now - lastActivityAt >= deepSleepIdleMs) return 'sleep';
    const next: LongIdleKind = lastLongIdle
      ? (lastLongIdle === 'fishing' ? 'phone' : 'fishing')
      : (Math.random() < 0.5 ? 'fishing' : 'phone');
    lastLongIdle = next;
    return next;
  }

  function nextShortIdleAt(): number {
    if (shortIdleAttemptedForAt === lastActivityAt) return Infinity;
    return Math.max(lastActivityAt + shortIdleDelayMs, lastShortIdleEndedAt + shortIdleCooldownMs);
  }

  function nextIdleWaitMs(now: number): number {
    return Math.min(lastActivityAt + idleDelayMs, nextShortIdleAt()) - now;
  }

  function startIdle(kind: IdleKind, now: number, manual = false): void {
    activeIdle = manual ? { kind, startedAt: now, manual: true } : { kind, startedAt: now };
    if ((kind === 'fishing' || kind === 'phone') && restPreferences.enabled && restPreferences.condition === 'noFishing') {
      restartRestTimer(now);
    }
    pendingSleep = false;
    clearKeyProjections();
    clearMouseClickEffects();
    updateSceneLabel();
    status.textContent = restReminder?.phase === 'rubbing' ? restReminderAnnouncement : `${character}${idleDescriptions[kind]}`;
  }

  function beginIdleExit(now: number, queueSleep = false, keepManual = true): void {
    if (!activeIdle) return;
    const elapsedMs = now - activeIdle.startedAt;
    const manual = keepManual && Boolean(activeIdle.manual);
    if (isShortIdle(activeIdle.kind)) lastShortIdleEndedAt = now;
    if (activeIdle.kind === 'fishing') {
      idleExit = { kind: 'fishing', at: now, elapsedMs };
    } else {
      const from = deskIdlePoseAt(activeIdle.kind, elapsedMs, character);
      idleExit = from ? { kind: 'desk', at: now, from, ...(manual ? { manual: true } : {}) } : null;
    }
    const previousText = `${character}${idleDescriptions[activeIdle.kind]}`;
    activeIdle = null;
    pendingSleep = queueSleep;
    if (status.textContent === previousText || status.textContent === restReminderAnnouncement) status.textContent = '';
    updateSceneLabel();
  }

  function armIdleTimer(now: number, waitMs: number): void {
    const delay = Math.max(1, Math.ceil(waitMs));
    idleTimerAt = now + delay;
    idleTimer = window.setTimeout(updateIdleScene, delay);
  }

  function scheduleIdleTick(now: number): void {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    if (isHidden() || entranceStartedAt !== null || exitStartedAt !== null) return;

    if (!activeIdle) {
      if (pendingSleep || idleExit) return;
      armIdleTimer(now, nextIdleWaitMs(now));
      return;
    }

    if (restReminder?.phase === 'rubbing') {
      const elapsed = now - activeIdle.startedAt;
      const titleWait = reducedMotion.matches ? Infinity : restReminderTitleFrameMs - elapsed % restReminderTitleFrameMs;
      const nextFrameAt = now + Math.min(deskIdleFrameMs, titleWait);
      const time = performance.now();
      armIdleTimer(time, nextFrameAt - time);
      return;
    }

    if (isShortIdle(activeIdle.kind)) {
      const action = shortIdleActions[activeIdle.kind];
      const elapsed = now - activeIdle.startedAt;
      const remaining = action.durationMs - elapsed;
      if (remaining <= 0) {
        beginIdleExit(now);
        scheduleMotion();
        return;
      }
      if ('nextFrameIn' in action) {
        armIdleTimer(now, action.nextFrameIn(elapsed));
        return;
      }
      const enterMs = deskIdleEnterMs[activeIdle.kind];
      if (elapsed < enterMs) scheduleMotion();
      const wait = elapsed < enterMs ? enterMs - elapsed : deskIdleFrameMs;
      armIdleTimer(now, Math.min(wait, remaining));
      return;
    }

    const deepSleepRemaining = activeIdle.kind !== 'sleep' ? lastActivityAt + deepSleepIdleMs - now : Infinity;
    if (deepSleepRemaining <= 0) {
      beginIdleExit(now, true);
      scheduleMotion();
      return;
    }

    const elapsed = now - activeIdle.startedAt;
    const enterMs = idleEnterDuration(activeIdle.kind);
    if (elapsed < enterMs) scheduleMotion();
    const wait = elapsed < enterMs
      ? enterMs - elapsed
      : activeIdle.kind === 'fishing'
        ? fishingFrameMs - (elapsed - fishingCycleStartMs + fishingEntryOffsetMs) % fishingFrameMs
        : deskIdleFrameMs;
    armIdleTimer(now, Math.min(wait, deepSleepRemaining));
  }

  function render(): void {
    if (displayMode !== 'local') {
      if (frameBuffer) ctx.reset?.();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.beginPath();
      // 只看伙伴时本地动画继续推进，联机活动状态仍会更新。
      ctx.rect(0, 0, displayMode === 'both' ? slotWidth() : 0, canvas.height);
      ctx.clip();
      drawFrame();
      ctx.restore();
    } else {
      drawFrame();
    }
    renderRemote(performance.now());
    if (remoteSettings.enabled) remoteClient.publish();
    syncPassThroughHover();
    if (frameBuffer) {
      if (canvasProjections.length) {
        ctx.save();
        ctx.setTransform(slotWidth() / scene.width, 0, 0, canvas.height / scene.height, 0, 0);
        drawCanvasKeyProjections(ctx, canvasProjections, performance.now());
        ctx.restore();
      }
      // Replace the entire visible bitmap, including transparent pixels.
      displayContext.drawImage(frameBuffer, 0, 0);
      queueNativeFrame();
    }
  }

  function queueNativeFrame(): void {
    if (!tauri || !frameBuffer || !nativeFrameEnabled || isHidden() || !remoteTools.hidden) return;
    nativeFrameDirty = true;
    if (nativeFrameTimer !== undefined || nativeFramePending) return;

    nativeFrameTimer = window.setTimeout(() => {
      nativeFrameTimer = undefined;
      void sendNativeFrame();
    }, 1000 / 30);
  }

  async function sendNativeFrame(): Promise<void> {
    if (!tauri || !frameBuffer || !nativeFrameDirty || !remoteTools.hidden) return;
    nativeFrameDirty = false;
    nativeFramePending = true;
    try {
      const { width, height } = frameBuffer;
      const rgba = ctx.getImageData(0, 0, width, height).data;
      const packet = new Uint8Array(9 + rgba.length);
      const header = new DataView(packet.buffer);
      header.setUint32(0, width, true);
      header.setUint32(4, height, true);
      header.setUint8(8, sceneOpacity);
      packet.set(rgba, 9);
      await tauri.core.invoke('present_pet_frame', packet.buffer);
      nativeFrameVisible = true;
      if (!remoteTools.hidden) clearNativeRemoteOverlay();
    } catch (error) {
      nativeFrameEnabled = false;
      console.error('呈现桌宠帧失败', error);
      if (nativeFrameVisible) {
        void tauri.core.invoke('present_pet_frame', new ArrayBuffer(0)).catch(console.error);
      }
    } finally {
      nativeFramePending = false;
      if (nativeFrameDirty) queueNativeFrame();
    }
  }

  function drawFrame(): void {
    const now = performance.now();
    if (frameBuffer && displayMode === 'local') ctx.reset?.();
    ctx.setTransform(slotWidth() / scene.width, 0, 0, canvas.height / scene.height, 0, 0);
    if (displayMode === 'local') ctx.clearRect(0, 0, scene.width, scene.height);
    if (exitStartedAt !== null) {
      const elapsed = Math.min(now - exitStartedAt, exitMs);
      headHitArea = null;
      fishingFrameVisible = false;
      drawExit(ctx, elapsed, character, workstation);
      return;
    }
    if (entranceStartedAt !== null) {
      const elapsed = now - entranceStartedAt;
      if (elapsed < entranceMs) {
        headHitArea = null;
        fishingFrameVisible = false;
        drawEntrance(ctx, elapsed, character, workstation);
        return;
      }
      endEntrance(now);
    }
    updateCharacterSwitch(now);
    const sweatMotion = sweat && {
      elapsedMs: now - sweat.startedAt,
      opacity: 1 - Math.min(1, Math.max(0, (now - sweat.lastPressAt - rapidKeyGapMs) / sweatFadeMs)),
    };
    let fishing = fishingMotionAt(now);
    let deskIdle = currentDeskIdleAt(now);
    if (advanceRestReminder(now)) {
      fishing = fishingMotionAt(now);
      deskIdle = currentDeskIdleAt(now);
    }
    if (!fishing && !deskIdle && !activeIdle && pendingSleep && !characterSwitch && !isHidden()) {
      startIdle('sleep', now);
      deskIdle = currentDeskIdleAt(now);
      scheduleIdleTick(now);
    }
    const amount = isFishingVisible(fishing) ? fishing.amount : 0;
    const facing = gazeKey ? keyPosition(gazeKey, workstation.devicesFacePet).facing : 'left';
    if (characterSwitch) {
      headHitArea = null;
      fishingFrameVisible = false;
      drawCharacterSwitch(ctx, now - characterSwitch.startedAt, character, characterSwitch.to, facing, workstation);
      return;
    }
    if (incomingTouch) {
      const touch = incomingTouch;
      const pose = incomingTouchPose(touch, now);
      if (pose) {
        fishingFrameVisible = false;
        headHitArea = touch.action === 'pinch_cheek'
          ? drawCheekPinchFrame(ctx, workstation, character, pose)
          : drawBearScene(ctx, left.pose, right.pose, workstation, character, facing, pose, sweatMotion);
        return;
      }
      clearIncomingRemoteTouch();
    }
    if (cheekPinch.amount > 0) {
      fishingFrameVisible = false;
      headHitArea = drawCheekPinchFrame(ctx, workstation, character, cheekPinch);
      return;
    }
    fishingFrameVisible = amount >= fishingHandoff;
    if (deskIdle?.kind === 'makeup') {
      headHitArea = drawMakeupFrame(ctx, workstation, deskIdle.pose);
      return;
    }
    if (deskIdle?.kind === 'cheekRub') {
      const reminder = restReminder;
      const exit = reminder?.phase === 'closing' && idleExit?.kind === 'desk' && idleExit.from.kind === 'cheekRub'
        ? { elapsed: now - idleExit.at, duration: cheekRubExitDuration(idleExit.from.pose) }
        : null;
      const offset = reminder?.phase === 'rubbing' ? restReminderSceneOffset
        : exit ? restReminderSceneOffset * (1 - smoothStep(exit.elapsed / exit.duration)) : 0;
      ctx.save();
      ctx.translate(0, offset);
      headHitArea = drawCheekRubFrame(ctx, workstation, character, deskIdle.pose);
      ctx.restore();
      if (reminder?.phase === 'rubbing' && activeIdle) {
        drawRestReminderTitle(ctx, now - activeIdle.startedAt, reducedMotion.matches);
        if (reminder.respondBy !== null) {
          const bubbleElapsed = now - reminder.respondBy + restReminderResponseMs;
          drawRestReminderButton(ctx, restButton, reducedMotion.matches, bubbleElapsed);
        }
      } else if (reminder?.phase === 'closing' && exit) {
        drawRestReminderTitle(ctx, reminder.rubbingElapsedMs + exit.elapsed, reducedMotion.matches, exit.elapsed);
      }
      return;
    }
    if (deskIdle?.kind === 'stretch') {
      const { artwork, chairMs } = deskIdle.pose;
      const chair = stretchChairMotion(chairMs);
      headHitArea = artwork
        ? drawStretchFrame(ctx, workstation, character, artwork, chair)
        : drawBearScene(ctx, left.pose, right.pose, workstation, character, facing, headRub, sweatMotion, chair);
      if (!artwork) drawMouseClickEffects(ctx, mouseClickEffects, character === '一二', now, scene.width);
      return;
    }
    if (!fishing || amount === 0) {
      headHitArea = drawBearScene(ctx, left.pose, right.pose, workstation, character, facing, headRub, sweatMotion,
        undefined, 1, deskIdle, false, undefined, typingLean);
      drawMouseClickEffects(ctx, mouseClickEffects, character === '一二', now, scene.width);
      return;
    }

    if (fishingFrameVisible) {
      const entryTime = fishingEntryFrame * fishingFrameMs;
      const elapsed = entryTime + fishingEntryOffsetMs + Math.max(0, fishing.elapsedMs - fishingCycleStartMs);
      const titleOpacity = smoothStep((amount - 0.82) / 0.18);
      drawSceneChair(ctx, character, { swivel: 1 });
      headHitArea = drawFishingFrame(ctx, character, elapsed, titleOpacity);
      // 唤醒时先把当前拍鱼动作收回交接帧，再沿同一段坐姿动画返回。
      const exitFrom = Math.min(1, fishing.elapsedMs / fishingEnterMs);
      if (idleExit?.kind === 'fishing' && amount < exitFrom && exitFrom > fishingHandoff) {
        ctx.save();
        ctx.globalAlpha = smoothStep((exitFrom - amount) / (exitFrom - fishingHandoff));
        headHitArea = drawFishingFrame(ctx, character, entryTime, 0);
        ctx.restore();
      }
      return;
    }
    headHitArea = drawBearScene(ctx, left.pose, right.pose, workstation, character, facing,
      headRub, sweatMotion, fishingChairMotion(amount), 1, null, false, undefined, typingLean);
    drawMouseClickEffects(ctx, mouseClickEffects, character === '一二', now, scene.width);
  }

  function syncCharacter(): Character {
    return characters.querySelector<HTMLInputElement>('input:checked')?.value === '布布' ? '布布' : '一二';
  }

  function updateSceneLabel(): void {
    const label = exitStartedAt !== null ? `${character}正在蹬桌下班`
      : entranceStartedAt !== null ? `${character}正在从键盘后粗现`
      : characterSwitch ? `${character}正在交接给${characterSwitch.to}`
      : incomingTouch ? `${character}正在被伙伴${incomingTouch.action === 'pat_head' ? '揉头' : '捏脸'}`
      : cheekPinchGesture ? `${character}正在被捏脸`
      : activeIdle === null ? `${character}坐在键盘和鼠标前` : `${character}${idleDescriptions[activeIdle.kind]}`;
    canvas.setAttribute('aria-label', label);
  }

  // 出场动画只在这里结束：播完、切换角色或窗口隐藏时。
  function endEntrance(now = performance.now()): void {
    if (entranceStartedAt === null) return;
    entranceStartedAt = null;
    lastActivityAt = now;
    updateSceneLabel();
  }

  function updateCharacterSwitch(now: number): void {
    if (!characterSwitch && selectedCharacter === character) return;

    if (!switchSpritesReady()) {
      characterSwitch = null;
      idleExit = null;
      character = selectedCharacter;
      updateSceneLabel();
      status.textContent = `已选择${character}`;
      return;
    }

    if (characterSwitch && now - characterSwitch.startedAt >= characterSwitchMs) {
      character = characterSwitch.to;
      characterSwitch = null;
      updateSceneLabel();
      status.textContent = `已选择${character}`;
    }
    // 快速切回时先完成当前交接，再按最后一次选择继续。
    if (!characterSwitch && selectedCharacter !== character && !currentDeskIdleAt(now)
      && !isFishingVisible(fishingMotionAt(now))) {
      characterSwitch = { to: selectedCharacter, startedAt: now };
      updateSceneLabel();
      status.textContent = `正在切换到${selectedCharacter}`;
    }
  }

  function updateIdleScene(): void {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    if (isHidden() || entranceStartedAt !== null || exitStartedAt !== null) return;

    const now = performance.now();
    if (activeIdle === null) {
      if (pendingSleep || idleExit) {
        scheduleMotion();
        return;
      }
      if (advanceRestReminder(now)) {
        render();
        return;
      }
      // 移动鼠标时只记录时间，等到原来的定时器到期再按最新活动时间计算下一步。
      if (now >= lastActivityAt + idleDelayMs) {
        startIdle(pickLongIdle(now), now);
      } else if (now >= nextShortIdleAt()) {
        shortIdleAttemptedForAt = lastActivityAt;
        shortIdleDelayMs = randomShortIdleDelay();
        if (Math.random() < shortIdleTriggerChance) {
          startIdle(pickShortIdle(character), now);
        } else {
          scheduleIdleTick(now);
          return;
        }
      } else {
        scheduleIdleTick(now);
        return;
      }
    }
    render();
    scheduleIdleTick(now);
  }

  function isManualInteractionActive(): boolean {
    return Boolean(activeIdle?.manual || (idleExit?.kind === 'desk' && idleExit.manual));
  }

  function triggerInteraction(kind: ShortIdleKind): void {
    if (exitStartedAt !== null || isHidden() || characterSwitch) return;
    const action = shortIdleActions[kind];
    if ('ready' in action && !action.ready(character)) return;
    const now = performance.now();
    endEntrance(now);
    finishRestReminder(now);
    stopCheekPinch(true);
    resetInput(true, true);
    idleExit = null;
    lastActivityAt = now;
    startIdle(kind, now, true);
    render();
    scheduleIdleTick(now);
    scheduleMotion();
  }

  function recordActivity(): void {
    if (inputEnabled) wakeFromIdle();
  }

  function wakeFromIdle(force = false): void {
    const now = performance.now();
    lastActivityAt = now;
    if (!force && isManualInteractionActive()) return;
    pendingSleep = false;
    if (activeIdle !== null) {
      beginIdleExit(now, false, false);
      scheduleIdleTick(now);
      scheduleMotion();
      return;
    }
    if (!idleExit && idleTimer !== undefined && idleTimerAt > now + nextIdleWaitMs(now)) {
      scheduleIdleTick(now);
    }
  }

  function selectCharacter(next: Character): void {
    if (selectedCharacter === next) return;
    endEntrance();
    finishRestReminder(performance.now());
    wakeFromIdle(true);
    if (stopHeadRub()) scheduleMotion();
    if (stopCheekPinch(true)) scheduleMotion();
    finishKeyTap(false);
    canvas.classList.remove('head-rub-hover');
    selectedCharacter = next;
    clearKeyProjections();
    clearMouseClickEffects();
    render();
    if (characterSwitch) scheduleMotion();
  }

  function resizeCanvas(): void {
    const box = canvas.getBoundingClientRect();
    const displayScale = Math.min(window.devicePixelRatio || 1, 2);
    // 双角色加宽时，X11 的原生帧仍不能超过 Rust IPC 接受的 2048 像素。
    const scale = frameBuffer
      ? Math.min(displayScale, 2048 / Math.max(1, box.width, box.height))
      : displayScale;
    const width = Math.max(1, Math.round(box.width * scale));
    const height = Math.max(1, Math.round(box.height * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (frameBuffer) {
      if (frameBuffer.width !== width) frameBuffer.width = width;
      if (frameBuffer.height !== height) frameBuffer.height = height;
      // Assigning canvas width or height resets the display context state.
      displayContext.globalCompositeOperation = 'copy';
    }
    lastHoverCheckAt = -Infinity;
    render();
  }

  function keyForMousePaw(mouseActive: boolean): KeyMotion | null {
    let target: KeyMotion | null = null;
    // 右爪在画面左侧。交给鼠标后，按键剩余的回弹不再抢回这只爪。
    for (const motion of motions.values()) {
      if (keyHand(motion.key, workstation.devicesFacePet, motion.expandedMousePaw) !== 'left') continue;
      const finishingRelease = !mouseActive && left.target === motion.key;
      if (motion.holds > 0 || motion.completingTap || motion.progress > keyReleaseForMouse || finishingRelease) {
        target = motion;
      }
    }
    return target;
  }

  function updateScene(seconds: number, immediate = false): boolean {
    const { devicesFacePet, keyboardLayout } = workstation;
    const mouseActive = mouseIdleTimer !== undefined || hasHeldMouseButton();
    workstation.mouseButtons.left = mouseButtons.left.progress;
    workstation.mouseButtons.right = mouseButtons.right.progress;
    workstation.mouseButtons.middle = mouseButtons.middle.progress;
    const leftKeyMotion = keyForMousePaw(mouseActive);
    let leftTarget = keyTarget(leftKeyMotion, devicesFacePet, keyboardLayout);
    let rightTarget: KeyMotion | null = null;
    let activeKey: KeyPlacement | undefined;
    depths.clear();
    for (const [key, motion] of motions) {
      // 顺序按最近一次按下更新。每只爪优先照顾自己这侧最后按的键。
      if (keyHand(key, devicesFacePet, motion.expandedMousePaw) === 'right') rightTarget = motion;
      if (motion.holds > 0 || motion.completingTap) activeKey = key;
      const depth = pressDepthAt(motion.progress);
      if (depth > 0) depths.set(key, depth);
    }
    // 松键回弹时保持原朝向，避免在连续敲键之间闪回左侧。
    if (activeKey || motions.size === 0) gazeKey = activeKey;

    let mouseMoving = false;
    if (!leftTarget && (mouseActive || left.target === 'mouse')) {
      const goal = mouseActive ? 1 : 0;
      const swing = approach(left.pose?.swing ?? 0, goal, immediate ? 1 : 1 - Math.exp(-18 * seconds), 0.004);
      mouseMoving = swing !== goal;
      if (swing > 0) {
        const clickPress = Math.max(
          workstation.mouseButtons.left,
          workstation.mouseButtons.right,
          workstation.mouseButtons.middle,
        );
        leftTarget = {
          id: 'mouse',
          pose: {
            aim: mouseGripPoint(mouse, devicesFacePet, workstation.mouseButtons),
            swing,
            pressDepth: clickPress * 0.25,
            mouseGrip: 1,
          },
        };
      }
    }
    const leftMoving = updateHand(left, leftTarget, seconds);
    const rightMoving = updateHand(right, keyTarget(rightTarget, devicesFacePet, keyboardLayout), seconds);
    let typingGoal = 0;
    if (!mouseActive && !headRubGesture && !cheekPinchGesture) {
      const now = performance.now();
      const leftMain = leftKeyMotion ? isMainTypingKey(leftKeyMotion.key) : leftMainUntil > now;
      const rightMain = rightTarget ? isMainTypingKey(rightTarget.key) : rightMainUntil > now;
      if (leftMain && rightMain) typingGoal = 1;
    }
    const typingBlend = immediate ? 1 : 1 - Math.exp(-(typingGoal > typingLean ? 12 : 8) * seconds);
    typingLean = approach(typingLean, typingGoal, typingBlend, 0.004);
    const typingMoving = typingLean !== typingGoal;
    const rubX = headRubGesture?.offset.x ?? 0;
    const rubY = headRubGesture?.offset.y ?? 0;
    const rubAmount = headRubGesture ? 1 : 0;
    const rubBlend = immediate ? 1 : 1 - Math.exp(-(headRubGesture ? 24 : 16) * seconds);
    headRub.x = approach(headRub.x, rubX, rubBlend, 0.1);
    headRub.y = approach(headRub.y, rubY, rubBlend, 0.1);
    headRub.amount = approach(headRub.amount, rubAmount, rubBlend, 0.006);
    const headMoving = headRub.x !== rubX || headRub.y !== rubY || headRub.amount !== rubAmount;
    const pinchX = cheekPinchGesture?.offset.x ?? 0;
    const pinchY = cheekPinchGesture?.offset.y ?? 0;
    const pinchAmount = cheekPinchGesture ? 1 : 0;
    if (cheekPinchGesture) cheekPinch.returning = false;
    const pinchDragBlend = immediate ? 1 : 1 - Math.exp(-(cheekPinchGesture ? 24 : 20) * seconds);
    cheekPinch.x = approach(cheekPinch.x, pinchX, pinchDragBlend, 0.1);
    cheekPinch.y = approach(cheekPinch.y, pinchY, pinchDragBlend, 0.1);
    // 松手时先让脸颊顺着回弹落回第 0 帧，再平滑收回待机姿态。
    const settledToRest = cheekPinchGesture !== null || Math.hypot(cheekPinch.x, cheekPinch.y) < 10;
    const pinchAmountBlend = immediate ? 1 : 1 - Math.exp(-(cheekPinchGesture ? 14 : 13) * seconds);
    if (settledToRest) cheekPinch.amount = approach(cheekPinch.amount, pinchAmount, pinchAmountBlend, 0.005);
    if (cheekPinch.amount === 0) cheekPinch.returning = false;
    const pinchMoving = cheekPinch.x !== pinchX || cheekPinch.y !== pinchY || cheekPinch.amount !== pinchAmount;
    render();
    return leftMoving || rightMoving || mouseMoving || typingMoving || headMoving || pinchMoving;
  }

  function animate(time: number): void {
    frameId = null;
    if (isHidden() && exitStartedAt === null) {
      previousTime = 0;
      return;
    }
    const seconds = previousTime === 0 ? 1 / 60 : Math.min((time - previousTime) / 1_000, 0.05);
    previousTime = time;
    let keysMoving = false;

    for (const [key, motion] of motions) {
      const held = motion.holds > 0 ? 1 : 0;
      // 即使在首帧前松手，短敲也会先碰一次键帽，再开始回弹。
      const target = motion.completingTap ? 1 : held;
      const speed = target > motion.progress ? 19 : 17;
      motion.progress += (target - motion.progress) * (1 - Math.exp(-speed * seconds));
      if (motion.completingTap && motion.progress >= minTapProgress) motion.completingTap = false;
      if (!motion.completingTap && Math.abs(held - motion.progress) < 0.005) motion.progress = held;
      if (motion.progress === 0 && !motion.completingTap && !held) motions.delete(key);
      keysMoving ||= motion.completingTap || motion.progress !== held;
    }

    let mouseButtonsMoving = false;
    for (const button of mouseButtonOrder) {
      const motion = mouseButtons[button];
      const held = motion.held ? 1 : 0;
      const target = motion.completingTap ? 1 : held;
      const speed = target > motion.progress ? 26 : 18;
      motion.progress += (target - motion.progress) * (1 - Math.exp(-speed * seconds));
      if (motion.completingTap && motion.progress >= 0.92) motion.completingTap = false;
      if (!motion.completingTap && Math.abs(held - motion.progress) < 0.005) motion.progress = held;
      mouseButtonsMoving ||= motion.completingTap || motion.progress !== held;
    }

    const handsMoving = updateScene(seconds);
    const idleEntering = !isHidden() && activeIdle !== null
      && time - activeIdle.startedAt < idleEnterDuration(activeIdle.kind);
    if (!isHidden() && (canvasProjections.length || mouseClickEffects.length || keysMoving || mouseButtonsMoving || handsMoving || sweat || idleExit || idleEntering || pendingSleep || characterSwitch || entranceStartedAt !== null)
      || (exitStartedAt !== null && performance.now() - exitStartedAt < exitMs)) {
      scheduleMotion();
    }
    else {
      previousTime = 0;
      if (exitStartedAt !== null && performance.now() - exitStartedAt >= exitMs) releaseExitBuffer();
      if (!isHidden() && !activeIdle && !idleExit && !pendingSleep) scheduleIdleTick(performance.now());
    }
  }

  function finishMotion(): void {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    previousTime = 0;
    updateScene(0, true);
    const idleEntering = !isHidden() && activeIdle !== null
      && performance.now() - activeIdle.startedAt < idleEnterDuration(activeIdle.kind);
    if ((!isHidden() && (canvasProjections.length || mouseClickEffects.length || idleExit || idleEntering || pendingSleep || characterSwitch || entranceStartedAt !== null))
      || exitStartedAt !== null) {
      scheduleMotion();
    }
  }

  function scheduleMotion(): void {
    if (isHidden() && exitStartedAt === null) return;
    if (frameId === null) frameId = requestAnimationFrame(animate);
  }

  function updateInput(motion: KeyMotion): void {
    status.textContent = `${character}${motion.holds > 0 ? '按下' : '松开'} ${motion.key.label} 键`;
    scheduleMotion();
  }

  function clearTypingIdle(): void {
    window.clearTimeout(typingIdleTimer);
    typingIdleTimer = undefined;
    leftMainUntil = -Infinity;
    rightMainUntil = -Infinity;
  }

  function noteHandKey(key: KeyPlacement, expandedMousePaw: boolean): void {
    const now = performance.now();
    const until = isMainTypingKey(key) && mouseIdleTimer === undefined && !hasHeldMouseButton() ? now + typingIdleDelayMs : -Infinity;
    if (keyHand(key, workstation.devicesFacePet, expandedMousePaw) === 'left') leftMainUntil = until;
    else rightMainUntil = until;
    window.clearTimeout(typingIdleTimer);
    typingIdleTimer = undefined;
    const nextExpiry = Math.min(
      leftMainUntil > now ? leftMainUntil : Infinity,
      rightMainUntil > now ? rightMainUntil : Infinity,
    );
    if (Number.isFinite(nextExpiry)) {
      typingIdleTimer = window.setTimeout(() => {
        typingIdleTimer = undefined;
        scheduleMotion();
      }, Math.ceil(nextExpiry - now));
    }
  }

  function clearSweat(): void {
    window.clearTimeout(sweatIdleTimer);
    sweatIdleTimer = undefined;
    sweat = null;
  }

  function recordKeyPress(): void {
    const now = performance.now();
    if (now - lastKeyPressAt > rapidKeyGapMs) typingStartedAt = now;
    lastKeyPressAt = now;
    if (now - typingStartedAt <= sweatDelayMs) return;

    sweat = { startedAt: sweat?.startedAt ?? now, lastPressAt: now };
    window.clearTimeout(sweatIdleTimer);
    sweatIdleTimer = window.setTimeout(() => {
      clearSweat();
      scheduleMotion();
    }, rapidKeyGapMs + sweatFadeMs);
  }

  function hold(source: string, key: KeyPlacement, fromKeyboard = false): void {
    if (inputs.has(source)) return;
    if (fromKeyboard) recordKeyPress();
    const motion = motions.get(key) ?? { key, holds: 0, progress: 0, completingTap: false, expandedMousePaw: false };
    inputs.set(source, motion);
    if (motion.holds++ > 0) {
      if (fromKeyboard) scheduleMotion();
      return;
    }
    motion.expandedMousePaw = mouseIdleTimer === undefined && !hasHeldMouseButton();
    motion.completingTap = true;
    noteHandKey(key, motion.expandedMousePaw);
    motions.delete(key);
    motions.set(key, motion);
    if (displayMode !== 'remote' && projectionEnabled && !fishingFrameVisible && !characterSwitch && entranceStartedAt === null) {
      if (frameBuffer && nativeFrameEnabled) {
        addCanvasKeyProjection(canvasProjections, key, character, workstation.devicesFacePet, workstation.keyboardLayout);
      } else {
        showKeyProjection(projectionLayer, key, character, workstation.devicesFacePet, workstation.keyboardLayout);
      }
    }
    updateInput(motion);
  }

  function release(source: string): void {
    const motion = inputs.get(source);
    if (!motion) return;
    inputs.delete(source);
    if (--motion.holds === 0) {
      noteHandKey(motion.key, motion.expandedMousePaw);
      updateInput(motion);
    }
  }

  function preserveBrowserShortcut(event: KeyboardEvent): boolean {
    return event.code === 'Tab' || event.code === 'Escape' || event.metaKey || event.ctrlKey || event.altKey;
  }

  window.addEventListener('keydown', (event) => {
    if (!inputEnabled || exitStartedAt !== null || (event.target instanceof Node && remoteTools.contains(event.target))) return;
    recordActivity();
    if (isManualInteractionActive()) return;
    if (event.target instanceof Element && header.contains(event.target)
      && (event.code === 'Space' || event.code === 'Enter' || event.code.startsWith('Arrow'))) return;
    const key = keyForCode(event.code, workstation.keyboardLayout);
    if (!key) return;
    if (!preserveBrowserShortcut(event)) event.preventDefault();
    if (!event.repeat) hold(`key:${event.code}`, key, true);
  });

  window.addEventListener('keyup', (event) => {
    if (!inputEnabled || exitStartedAt !== null || (event.target instanceof Node && remoteTools.contains(event.target))) return;
    recordActivity();
    const source = `key:${event.code}`;
    if (!inputs.has(source)) return;
    if (!preserveBrowserShortcut(event)) event.preventDefault();
    release(source);
  });

  function resetPointer(): void {
    pointer = null;
    window.clearTimeout(mouseIdleTimer);
    mouseIdleTimer = undefined;
  }

  function refreshMouseIdleTimer(): void {
    window.clearTimeout(mouseIdleTimer);
    mouseIdleTimer = window.setTimeout(() => {
      mouseIdleTimer = undefined;
      scheduleMotion();
    }, mouseIdleDelayMs);
  }

  function setMouseButton(button: MouseButton, down: boolean): void {
    const motion = mouseButtons[button];
    if (down) {
      if (headRubGesture || cheekPinchGesture) return;
      clearTypingIdle();
      refreshMouseIdleTimer();
      if (!motion.held) {
        motion.held = true;
        motion.completingTap = true;
        if (!fishingFrameVisible && !characterSwitch && entranceStartedAt === null && exitStartedAt === null) {
          addMouseClickEffect(mouseClickEffects, button, mouse, workstation.devicesFacePet, performance.now());
        }
        status.textContent = `${character}点击鼠标${mouseButtonLabels[button]}`;
      }
      scheduleMotion();
      return;
    }
    if (!motion.held) return;
    motion.held = false;
    refreshMouseIdleTimer();
    scheduleMotion();
  }

  function moveMouse(deltaX: number, deltaY: number): void {
    if (headRubGesture || cheekPinchGesture) return;
    clearTypingIdle();
    if (!keyForMousePaw(true)) {
      // 换算桌面上的相对位移，在键盘左侧给鼠标留一小块活动范围；键鼠反向时轨迹同步旋转 180°。
      const home = mouseHomeFor(workstation.keyboardLayout);
      const direction = workstation.devicesFacePet ? -1 : 1;
      const dx = direction * deltaX * scene.width / Math.max(1, canvas.clientWidth / layoutWidthInSlots()) * 0.18;
      const dy = direction * deltaY * scene.height / Math.max(1, canvas.clientHeight) * 0.18;
      mouse.x = Math.max(home.x - 10, Math.min(home.x + 10, mouse.x + dx));
      mouse.y = Math.max(home.y - 12, Math.min(home.y + 12, mouse.y + dy));
    }
    refreshMouseIdleTimer();
    scheduleMotion();
  }

  window.addEventListener('pointermove', (event) => {
    if (pendingRemoteDrag?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) finishRemoteDrag();
      else if (movedPastTap(event, pendingRemoteDrag.start)) {
        finishRemoteDrag();
        startPetDragging();
      }
      return;
    }
    if (remotePreview?.pointerId === event.pointerId && remotePreview.releasedAt === undefined) {
      const point = scenePoint(event);
      const dx = point.x - remotePreview.start.x;
      const dy = point.y - remotePreview.start.y;
      const distance = Math.hypot(dx, dy);
      const scale = Math.max(1, distance / gestureRadius);
      remotePreview.x = dx / scale;
      remotePreview.y = dy / scale;
      remotePreview.amount = Math.min(1, distance / 20);
      if (!remotePreview.delivery && distance >= 7) {
        remotePreview.delivery = remoteClient.startGesture(remotePreview.action, remotePreview);
        remoteClickSuppressedUntil = performance.now() + 450;
      } else if (remotePreview.delivery === 'live') {
        remoteClient.moveGesture(remotePreview);
      }
      invalidateRemote();
      return;
    }
    if (event.pointerType !== 'mouse' || !inputEnabled) return;
    recordActivity();
    if (isManualInteractionActive()) return;
    if (cheekPinchGesture?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) {
        if (stopCheekPinch()) scheduleMotion();
        return;
      }
      if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
      const point = scenePoint(event);
      const dx = point.x - cheekPinchGesture.start.x;
      const dy = point.y - cheekPinchGesture.start.y;
      const scale = Math.max(1, Math.hypot(dx, dy) / headRubRadius);
      cheekPinchGesture.offset = { x: dx / scale, y: dy / scale };
      scheduleMotion();
      return;
    }
    if (headRubGesture?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) {
        if (stopHeadRub()) scheduleMotion();
        return;
      }
      if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
      const point = scenePoint(event);
      const dx = point.x - headRubGesture.start.x;
      const dy = point.y - headRubGesture.start.y;
      // 保留鼠标移动方向，限制拖出头部后颈部的摆幅。
      const scale = Math.max(1, Math.hypot(dx, dy) / headRubRadius);
      headRubGesture.offset = { x: dx / scale, y: dy / scale };
      scheduleMotion();
      return;
    }
    if (pendingKeyTap?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) {
        finishKeyTap(false);
      } else if (movedPastTap(event, pendingKeyTap.start)) {
        finishKeyTap(false);
        startPetDragging();
      }
      return;
    }
    if (!petWindow && event.target === canvas) {
      const hovered = scenePoint(event);
      canvas.classList.toggle('head-rub-hover', isOnHead(hovered) || isOnCheek(hovered));
    }
    if (nativeMouse) return;
    const next = { x: event.clientX, y: event.clientY };
    if (pointer && next.x === pointer.x && next.y === pointer.y) return;
    moveMouse(pointer ? next.x - pointer.x : 0, pointer ? next.y - pointer.y : 0);
    pointer = next;
  });

  document.documentElement.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    recordActivity();
    if (nativeMouse || !pointer) return;
    resetPointer();
    scheduleMotion();
  });

  function scenePoint(event: MouseEvent): MousePosition {
    const box = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * scene.width * layoutWidthInSlots() / box.width,
      y: (event.clientY - box.top) * scene.height / box.height,
    };
  }

  function hitTestHead(path: Path2D | undefined, point: MousePosition, area = headHitArea): boolean {
    if (!area || !path) return false;
    ctx.save();
    ctx.setTransform(area.transform);
    const hit = ctx.isPointInPath(path, point.x * slotWidth() / scene.width, point.y * canvas.height / scene.height);
    ctx.restore();
    return hit;
  }

  function isOnHead(point: MousePosition): boolean {
    return hitTestHead(headHitArea?.path, point);
  }

  function isOnCheek(point: MousePosition): boolean {
    return hitTestHead(headHitArea?.cheek, point);
  }

  function stopHeadRub(): boolean {
    if (!headRubGesture) return false;
    const { pointerId } = headRubGesture;
    headRubGesture = null;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    canvas.classList.remove('head-rubbing');
    status.textContent = '';
    return true;
  }

  function stopCheekPinch(immediate = false): boolean {
    const hadGesture = cheekPinchGesture !== null;
    if (cheekPinchGesture) {
      const { pointerId } = cheekPinchGesture;
      cheekPinchGesture = null;
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      canvas.classList.remove('head-rubbing');
      if (status.textContent === `正在捏${character}的脸`) status.textContent = '';
    }
    if (immediate) {
      const wasActive = cheekPinch.amount > 0;
      cheekPinch.x = 0;
      cheekPinch.y = 0;
      cheekPinch.amount = 0;
      cheekPinch.returning = false;
      if (wasActive || hadGesture) updateSceneLabel();
      return wasActive || hadGesture;
    }
    if (hadGesture) {
      cheekPinch.returning = true;
      updateSceneLabel();
    }
    return hadGesture;
  }

  function movedPastTap(event: MouseEvent, start: MousePosition): boolean {
    return Math.hypot(event.clientX - start.x, event.clientY - start.y) >= windowDragThreshold;
  }

  function finishRemoteDrag() {
    const drag = pendingRemoteDrag;
    pendingRemoteDrag = null;
    if (drag && canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
  }

  function finishKeyTap(tapped: boolean): void {
    if (!pendingKeyTap) return;
    const { pointerId, key } = pendingKeyTap;
    pendingKeyTap = null;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    if (tapped) {
      const source = `pointer:${pointerId}`;
      hold(source, key);
      release(source);
    }
  }

  if (!petWindow) canvas.addEventListener('pointerleave', () => canvas.classList.remove('head-rub-hover'));

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || (event.ctrlKey && navigator.platform.startsWith('Mac')) || exitStartedAt !== null) return;
    if (!remoteTools.hidden) closeRemoteTools();
    if (isRemotePoint(event)) {
      if (event.isPrimary && event.pointerType === 'mouse' && remoteHit && remotePeer) {
        const point = scenePoint(event);
        const action = hitTestHead(remoteHit.cheek, point, remoteHit) ? 'pinch_cheek'
          : hitTestHead(remoteHit.path, point, remoteHit) ? 'pat_head' : null;
        if (action) {
          remotePreview = { action, pointerId: event.pointerId, start: point, x: 0, y: 0, amount: 0 };
          canvas.setPointerCapture(event.pointerId);
          return;
        }
      }
      if (displayMode === 'remote' && event.isPrimary && event.pointerType === 'mouse') {
        pendingRemoteDrag = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY } };
        canvas.setPointerCapture(event.pointerId);
      }
      return;
    }
    if (clearIncomingRemoteTouch()) scheduleMotion();
    if (!inputEnabled || isManualInteractionActive()) {
      if (event.isPrimary) startPetDragging();
      return;
    }
    const point = scenePoint(event);
    const key = fishingFrameVisible || characterSwitch || entranceStartedAt !== null
      ? undefined : keyAtPoint(point.x, point.y, workstation.devicesFacePet, workstation.keyboardLayout);
    if (!key) {
      if (event.isPrimary && event.pointerType === 'mouse' && !activeIdle && !idleExit && isOnCheek(point)) {
        canvas.setPointerCapture(event.pointerId);
        cheekPinchGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        cheekPinch.returning = false;
        resetPointer();
        resetMouseButtons();
        clearMouseClickEffects(80);
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        status.textContent = `正在捏${character}的脸`;
        updateSceneLabel();
        scheduleMotion();
      } else if (event.isPrimary && event.pointerType === 'mouse' && isOnHead(point)) {
        canvas.setPointerCapture(event.pointerId);
        headRubGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        resetPointer();
        resetMouseButtons();
        clearMouseClickEffects(80);
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        status.textContent = `正在揉${character}的头`;
        scheduleMotion();
      } else if (event.isPrimary) {
        resetMouseButtons();
        clearMouseClickEffects(80);
        startPetDragging();
      }
      return;
    }
    clearMouseClickEffects(80);
    canvas.setPointerCapture(event.pointerId);
    if (petWindow && event.isPrimary && event.pointerType === 'mouse') {
      pendingKeyTap = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, key };
    } else {
      hold(`pointer:${event.pointerId}`, key);
    }
  });
  const endPointer = (event: PointerEvent) => {
    if (pendingRemoteDrag?.pointerId === event.pointerId) {
      finishRemoteDrag();
      return;
    }
    const preview = remotePreview;
    if (preview?.pointerId === event.pointerId && preview.releasedAt === undefined) {
      // 实时手势已在移动时发出；取消捕获也要结束。旧版本才在松开时发送一次动作。
      if (preview.delivery) remoteClickSuppressedUntil = performance.now() + 450;
      if (preview.delivery === 'live') remoteClient.finishGesture();
      if (preview.delivery === 'legacy' && event.type === 'pointerup' && event.button === 0) {
        const error = remoteClient.sendAction(preview.action);
        if (error) showRemoteNotice(error);
      }
      if (preview.amount > 0) preview.releasedAt = performance.now();
      else remotePreview = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      invalidateRemote();
      return;
    }
    if (cheekPinchGesture?.pointerId === event.pointerId && stopCheekPinch()) scheduleMotion();
    if (headRubGesture?.pointerId === event.pointerId && stopHeadRub()) scheduleMotion();
    if (pendingKeyTap?.pointerId === event.pointerId) {
      finishKeyTap(event.type === 'pointerup' && event.button === 0 && !movedPastTap(event, pendingKeyTap.start));
    }
    release(`pointer:${event.pointerId}`);
    if (!nativeMouse && event.pointerType === 'mouse') {
      const button = mouseButtonFromDom(event.button);
      if (button) setMouseButton(button, false);
    }
  };
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);
  window.addEventListener('pointerdown', (event) => {
    if (event.target instanceof Node && remoteTools.contains(event.target)) return;
    if (event.target === canvas && isRemotePoint(event)) return;
    recordActivity();
    if (nativeMouse || event.pointerType !== 'mouse' || !inputEnabled || exitStartedAt !== null || isManualInteractionActive()) return;
    if (event.target instanceof Element && header.contains(event.target)) return;
    if (cheekPinchGesture || headRubGesture || pendingKeyTap || inputs.has(`pointer:${event.pointerId}`)) return;
    if (petWindow && event.button === 0 && event.target === canvas) return;
    const button = mouseButtonFromDom(event.button);
    if (!button) return;
    if (button === 'middle' && event.target === canvas) event.preventDefault();
    setMouseButton(button, true);
  });
  window.addEventListener('pointerup', recordActivity);
  window.addEventListener('wheel', recordActivity, { passive: true });
  canvas.addEventListener('lostpointercapture', (event) => {
    const isGesture = cheekPinchGesture?.pointerId === event.pointerId || headRubGesture?.pointerId === event.pointerId || pendingKeyTap?.pointerId === event.pointerId;
    if (!isGesture || (event.buttons & 1) === 0) endPointer(event);
  });
  window.addEventListener('mouseup', (event) => {
    if (event.button !== 0) return;
    if (stopCheekPinch()) scheduleMotion();
    if (stopHeadRub()) scheduleMotion();
    if (pendingKeyTap) finishKeyTap(!movedPastTap(event, pendingKeyTap.start));
  });

  function clearInput(cancelGestures: boolean, resetNativeMouse: boolean): void {
    // 失焦或进入独占动作时清空输入来源，避免按键一直停在按下的状态。
    inputs.clear();
    motions.clear();
    typingStartedAt = -Infinity;
    lastKeyPressAt = -Infinity;
    clearSweat();
    clearTypingIdle();
    if (cancelGestures) {
      stopCheekPinch();
      stopHeadRub();
      finishKeyTap(false);
    }
    canvas.classList.remove('head-rub-hover');
    if (!nativeMouse || resetNativeMouse) {
      resetPointer();
      resetMouseButtons(true);
    }
  }

  function resetInput(cancelGestures = true, resetNativeMouse = false): void {
    clearInput(cancelGestures, resetNativeMouse);
    if (headRubGesture || cheekPinchGesture || cheekPinch.amount > 0) {
      scheduleMotion();
    } else {
      if (activeIdle === null) status.textContent = '';
      finishMotion();
    }
  }

  window.addEventListener('blur', () => resetInput());
  if (petWindow) {
    void petWindow.listen<RemoteSettings>('remote-settings', ({ payload }) => applyRemoteSettings(payload)).catch(console.error);
    void petWindow.listen<boolean>('pet-input-enabled', ({ payload }) => {
      if (inputEnabled === payload) return;
      inputEnabled = payload;
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
    });
    void petWindow.listen<PetPreferences>('pet-preferences', ({ payload }) => {
      setBaseOpacity(payload.opacity);
      if (workstation.devicesFacePet !== payload.devicesFacePet) {
        workstation.devicesFacePet = payload.devicesFacePet;
        const home = mouseHomeFor(workstation.keyboardLayout);
        mouse.x = 2 * home.x - mouse.x;
        mouse.y = 2 * home.y - mouse.y;
        finishKeyTap(false);
        clearKeyProjections();
        clearMouseClickEffects();
        if (left.target === 'mouse') left.from = null;
        else updateHand(left, null, 0);
        updateHand(right, null, 0);
        clearTypingIdle();
        scheduleMotion();
      }
      if (isKeyboardLayout(payload.keyboardLayout)) {
        setKeyboardLayout(payload.keyboardLayout);
      }
      setProjectionEnabled(payload.keyProjection);
      selectCharacter(payload.character);
      setRestPreferences(payload.restReminder);
    });
    void petWindow.listen<PassThroughCursor | null>('pet-pass-through-cursor', ({ payload }) => {
      passThroughCursor = payload;
      syncPassThroughHover(true);
    });
    void petWindow.listen<boolean>('pet-visible', ({ payload }) => {
      if (windowVisible === payload) return;
      windowVisible = payload;
      syncVisibility();
    });
    void petWindow.listen<PetAction>('pet-input', ({ payload }) => {
      if (payload.kind === 'reset') nativeMouse = false;
      if (!inputEnabled || isHidden() || exitStartedAt !== null) return;
      if (payload.kind !== 'reset') recordActivity();
      if (isManualInteractionActive()) return;
      if (payload.kind === 'mouse') {
        nativeMouse = true;
        moveMouse(payload.dx, payload.dy);
      } else if (payload.kind === 'mouseButton') {
        nativeMouse = true;
        setMouseButton(payload.button, payload.down);
      } else if (payload.kind === 'reset') {
        resetInput(true, true);
      } else if (payload.kind === 'key' || payload.kind === 'backgroundKey') {
        const source = `background:${payload.code}`;
        if (!payload.down) {
          // 松开前可能已经把焦点切回桌宠。
          release(source);
        } else if (payload.kind === 'backgroundKey' || !document.hasFocus()) {
          const key = keyForCode(payload.code, workstation.keyboardLayout);
          if (key) hold(source, key, true);
        }
      }
    });
    void petWindow.listen<string>('pet-interact', ({ payload }) => {
      if (isShortIdle(payload)) triggerInteraction(payload);
    });
    void petWindow.listen('pet-exit', () => {
      if (exitStartedAt !== null) return;
      windowVisible = true;
      endEntrance();
      finishRestReminder(performance.now());
      wakeFromIdle(true);
      stopCheekPinch(true);
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
      exitStartedAt = performance.now();
      closeRemoteTools();
      remoteClient.configure(remoteSettings, false);
      clearRestTimer();
      syncPassThroughHover();
      updateSceneLabel();
      scheduleMotion();
    });
    window.addEventListener('focus', () => resetInput(false));
  }
  function syncVisibility(): void {
    if (tauri) remoteClient.configure(remoteSettings, !isHidden() && exitStartedAt === null);
    if (isHidden()) {
      closeRemoteTools();
      window.clearTimeout(remoteTimer);
      remoteTimer = undefined;
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
      previousTime = 0;
      if (restReminder) {
        const now = performance.now();
        beginIdleExit(now);
        idleExit = null;
        finishRestReminder(now);
      }
      clearRestTimer();
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
      idleTimerAt = Infinity;
      window.clearTimeout(nativeFrameTimer);
      nativeFrameTimer = undefined;
      nativeFrameDirty = false;
      endEntrance();
      stopCheekPinch(true);
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
      releaseExitBuffer();
      return;
    }
    armRestTimer(restDueAt);
    render();
    updateIdleScene();
    if (characterSwitch || idleExit || pendingSleep || exitStartedAt !== null) scheduleMotion();
  }
  document.addEventListener('visibilitychange', syncVisibility);
  new ResizeObserver(resizeCanvas).observe(canvas);
  window.addEventListener('resize', resizeCanvas);
  redrawWhenExitLoads(render);
  restartRestTimer(performance.now());
  applyRemoteSettings(remoteSettings);
  updateSceneLabel();
  resizeCanvas();
  if (entranceStartedAt !== null) scheduleMotion();
  updateIdleScene();
}
