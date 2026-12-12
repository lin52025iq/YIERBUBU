export type CharacterId = 'yier' | 'bubu';
export type Character = '一二' | '布布';
export type KeyboardLayout = '87' | '98' | '104' | '108';
export type SlotDisplayMode = 'both' | 'local' | 'remote';

export interface Point {
  x: number;
  y: number;
}

export interface HeadHitArea {
  path: Path2D;
  cheek?: Path2D;
  transform: DOMMatrix;
  actionAnchors?: Partial<Record<ActionBodyAnchor, DOMMatrix>>;
}

export interface SceneSlots {
  width: number;
  local: { visible: boolean; offset: number };
  peer: { visible: boolean; offset: number };
  peerBoundary: number;
}

export interface Devices {
  devicesFacePet: boolean;
  keyboardLayout: KeyboardLayout;
}

export type AvatarActivity = 'idle' | 'typing' | 'mouse' | 'slacking' | 'sleeping';
export type ActivityIntensity = 'low' | 'medium' | 'high';

export interface HeadMotion extends Point {
  action: 'pat_head' | 'pinch_cheek';
  amount: number;
}

export interface AvatarFrame {
  character: Character;
  devices: Devices;
  elapsedMs: number;
  activity: AvatarActivity;
  intensity?: ActivityIntensity;
  headMotion?: HeadMotion | null;
  stretchElapsedMs?: number | null;
  actionPose?: ActionPose;
  action?: { definition: ActionDefinition; elapsedMs: number; exitElapsedMs?: number };
  facing?: ActionDefinition['facing'];
}

export interface AvatarTools {
  readonly size: Readonly<{ width: number; height: number }>;
  readonly stretchDurationMs: number;
  readonly characterSwitchDurationMs: number;
  drawCharacterSwitch(ctx: CanvasRenderingContext2D, elapsed: number,
    from: Character, to: Character, devices: Devices): boolean;
  draw(ctx: CanvasRenderingContext2D, frame: AvatarFrame): HeadHitArea;
  drawActionLayers(ctx: CanvasRenderingContext2D, action: ActionDefinition, hit: HeadHitArea,
    elapsed: number, opacity: number, character: Character): void;
  sampleAction(action: Pick<ActionDefinition, 'tracks' | 'keyframes'>, elapsed: number): ActionPose;
  headTop(base: DOMMatrix, head: DOMMatrix): Point;
}

export interface PluginSettingsContext {
  readConfiguration(): Promise<unknown>;
}

export interface SceneHost {
  canvas: HTMLCanvasElement;
  reducedMotion: MediaQueryList;
  readonly displayMode: SlotDisplayMode;
  readonly slots: SceneSlots;
  readonly character: Character;
  readonly publishedCharacter: Character;
  readonly workstation: Devices;
  actions(): readonly InstalledAction[];
  avatar: AvatarTools;
  snapshot(): { activity: AvatarActivity; intensity: ActivityIntensity; resting?: true };
  isHidden(): boolean;
  isRemoteSessionActive(): boolean;
  isExiting(): boolean;
  canReceiveAction(): boolean;
  triggerInteraction(kind: string): boolean;
  activeInteraction(): string | undefined;
  scheduleMotion(): void;
  updateSceneLabel(): void;
  requestFrame(): void;
  clearOverlay(): void;
  scenePoint(event: MouseEvent): Point;
  hitTestHead(path: Path2D | undefined, point: Point, area: HeadHitArea): boolean;
  movedPastTap(event: MouseEvent, start: Point): boolean;
  startDragging(): void;
  setLayout(mode: SlotDisplayMode, gapPercent: number): { modeChanged: boolean; widthChanged: boolean };
}

export interface SceneContribution {
  start?(): void;
  syncRemoteConnection?(): void;
  cancelFrame?(): void;
  publish?(): void;
  readonly touchAction?: HeadMotion['action'] | undefined;
  sampleTouch?(now: number): { action: HeadMotion['action']; pose: Point & { amount: number; returning: boolean } } | null;
  readonly toolsVisible?: boolean;
  ownsTarget?(target: EventTarget | null): boolean;
  pointerDown?(event: PointerEvent): boolean;
  pointerMove?(event: PointerEvent): boolean;
  pointerEnd?(event: PointerEvent): boolean;
  contextMenu?(event: MouseEvent): boolean;
  isScenePoint?(event: MouseEvent): boolean;
  closeTools?(): void;
  clearTouch?(): boolean;
  render?(ctx: CanvasRenderingContext2D, now: number): void;
}

export const characterNames: Readonly<Record<CharacterId, Character>> = { yier: '一二', bubu: '布布' };

export { smoothStep } from './drawing.js';

export interface PillowPlacement {
  dx: number;
  dy: number;
  scale: number;
  rotationDeg: number;
}

export interface PillowSettings {
  enabled: boolean;
  // 空值表示使用外部配置的预设，角色切换和设置页复位共用同一套位置。
  placement: PillowPlacement | null;
}

export interface AppearanceSettings {
  schemaVersion: 1;
  pillows: Record<CharacterId, PillowSettings>;
}

export const defaultPillowPlacement: Readonly<PillowPlacement> = { dx: 0, dy: 0, scale: 100, rotationDeg: 0 };

export type ActionCategory = string;
export type ActionAnimation = 'noodle' | 'drumstick' | 'tea' | 'boba' | 'cheekRub' | 'stretch' | 'whistle' | 'makeup' | 'nosePick';

export interface ActionPose {
  headX: number;
  headY: number;
  headRotation: number;
  bodyX: number;
  bodyY: number;
  bodyRotation: number;
  leftPawX: number;
  leftPawY: number;
  leftPawReach: number;
  rightPawX: number;
  rightPawY: number;
  rightPawReach: number;
  eyeOpen: number;
  eyesOpacity: number;
  mouthOpacity: number;
  headOpacity: number;
  bodyOpacity: number;
}

export type ActionEasing = 'smooth' | 'linear' | 'step';
export type ActionKeyframe = Partial<ActionPose> & { atMs: number; easing?: ActionEasing };
export type ActionTrack = Array<[atMs: number, value: number, easing?: ActionEasing]>;
export type ActionTracks = Partial<Record<keyof ActionPose, ActionTrack>>;

export type MotionValue = number | boolean | string | null;
export type MotionTracks = Record<string, Array<[atMs: number, value: MotionValue, easing?: ActionEasing]>>;

export interface ActionMotion {
  renderer: ActionAnimation;
  tracks: MotionTracks;
  bubu?: MotionTracks;
  loop?: { startMs: number; durationMs: number };
}

export interface ActionVectorPath {
  d: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  clip?: string;
}

export interface ActionLayerFrame {
  atMs: number;
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  opacity?: number;
  easing?: ActionEasing;
}

export type ActionBodyAnchor = 'body' | 'leftPaw' | 'rightPaw';

export interface ActionLayer {
  anchor: 'head' | 'scene' | ActionBodyAnchor;
  shape: string;
  keyframes: ActionLayerFrame[];
}

export interface ActionDefinition {
  id: string;
  label: string;
  category: ActionCategory;
  animation?: ActionAnimation;
  motion?: ActionMotion;
  characters?: Character[];
  durationMs?: number;
  idleWeight?: number;
  statusText?: string;
  exitMs?: number;
  keyframes?: ActionKeyframe[];
  tracks?: ActionTracks;
  facing?: 'left' | 'center' | 'right';
  shapes?: Record<string, ActionVectorPath[]>;
  layers?: ActionLayer[];
  overlay?: {
    fromMs: number;
    untilMs: number;
    x?: number;
    y?: number;
  } & ({ text: string; image?: never } | { image: { src: string; width: number; height: number }; text?: never });
  order?: number;
}

export interface ActionPack {
  schemaVersion: 1 | 2;
  groups: Array<{ id: ActionCategory; label: string }>;
  items: ActionDefinition[];
}

export type InstalledAction = ActionDefinition & {
  pluginId: string;
  commandId: string;
  groupLabel: string;
};

export interface ChairMotion {
  camera: DOMMatrix;
  swivel: number;
  headAlign: number;
  scoop: number;
  feet: readonly [number, number];
  weightShift: number;
  hipsForward: number;
  tableReach: number;
  seatBlend: number;
  bodyScale: number;
  desk: number;
}

export interface ActionDrawingTools<Workstation> {
  readonly bearToScene: DOMMatrix;
  readonly keyboardCenterX: number;
  readonly ink: string;
  readonly outlineWidth: number;
  readonly collar: Path2D;
  readonly sideHead: { outline: Path2D };
  readonly smile: Path2D;
  characterPalette(ctx: CanvasRenderingContext2D, character: Character): { fur: string; blush: string };
  drawSceneChair(ctx: CanvasRenderingContext2D, character: Character, chair?: ChairMotion): void;
  drawWorkstation(ctx: CanvasRenderingContext2D, workstation: Workstation, character: Character, opacity?: number): void;
  drawRestingAvatar(ctx: CanvasRenderingContext2D, workstation: Workstation, character: Character, chair: ChairMotion): HeadHitArea;
}
