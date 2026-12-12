import { characterNames, smoothStep, type Character, type HeadHitArea, type HeadMotion,
  type Point, type SceneHost } from '@yierbubu/plugin-sdk';
import { RemoteClient, remoteStatusLabel, type RemoteStatus } from './client';
import { drawRemoteScene } from './scene';
import {
  emptyRemoteSettings, gestureRadius, gestureTimeoutMs, isAction, preferredRemoteDisplay, remoteConfigured,
  type ActionPlayback, type Activity, type ActivitySnapshot, type GesturePose,
  type PlaybackAction, type RemoteSettings,
} from './protocol';

const remoteMenuActions = { drink_boba: 'boba', eat_noodles: 'noodle', stretch: 'stretch' } as const;
const remoteConnectionLabels: Partial<Record<RemoteStatus, string>> = {
  waiting: '等待伙伴加入', online: '伙伴来了', reconnecting: '正在重连',
};
const remoteActivityLabels: Record<Activity, string> = {
  idle: '空闲', typing: '敲键中', mouse: '忙碌中', slacking: '摸鱼中', sleeping: '打盹中',
};
const remoteHintMs = 2_400;
const remoteHintFadeMs = 420;
const remotePresenceFadeMs = 280;
const remoteOfflineOpacity = 0.48;
export interface CompanionSceneServices {
  read(): Promise<RemoteSettings | undefined>;
  onSettings(handler: (settings: RemoteSettings) => void): Promise<() => void>;
  setStatus(status: RemoteStatus): Promise<void>;
  save(settings: RemoteSettings): Promise<void>;
  openSettings(): Promise<void>;
}

export function createCompanion(host: SceneHost, services?: CompanionSceneServices) {
  const { canvas, reducedMotion } = host;
  let remoteSettings = emptyRemoteSettings;
  const remoteTools = document.querySelector<HTMLDivElement>('#remote-tools')!;
  const remoteMenu = document.querySelector<HTMLDivElement>('#remote-menu')!;
  const remoteMenuStatus = document.querySelector<HTMLParagraphElement>('#remote-menu-status')!;
  const remoteCompose = document.querySelector<HTMLFormElement>('#remote-compose')!;
  const remoteMessage = document.querySelector<HTMLInputElement>('#remote-message')!;
  const remoteFeedback = document.querySelector<HTMLParagraphElement>('#remote-feedback')!;

  let remotePeer: ActivitySnapshot | null = null;
  let peerHandoff: { from: Character; to: Character; startedAt: number } | null = null;
  let remoteStatus: RemoteStatus = 'off';
  let remoteConnectionHint: { text: string; until: number } | null = null;
  let remotePresence: { from: number; startedAt: number } | null = null;
  let remotePoseAt = performance.now();
  let remoteRestAt: number | null = null;
  let localPlayback: ActionPlayback | undefined;
  let playbackSequence = 0;
  let peerPlayback: { action: PlaybackAction; startedAt: number; sequence?: number; endedAt?: number } | undefined;
  let remoteHit: HeadHitArea | null = null;
  let pendingRemoteDrag: { pointerId: number; start: Point } | null = null;
  let remoteTimer: number | undefined;
  let remoteTimerAt = Infinity;
  let remotePreview: (HeadMotion & {
    pointerId: number;
    start: Point;
    delivery?: ReturnType<RemoteClient['startGesture']>;
    releasedAt?: number;
  }) | null = null;
  let incomingTouch: (
    | { mode: 'legacy'; action: HeadMotion['action']; startedAt: number }
    | { mode: 'live'; id: string; action: HeadMotion['action']; pose: GesturePose; target: GesturePose;
        updatedAt: number; drawnAt: number; releasedAt?: number }
  ) | null = null;
  let bubble: { text: string; until: number } | null = null;
  const queuedBubbles: { text: string; duration: number }[] = [];
  let notice: { text: string; until: number } | null = null;
  let remoteClickSuppressedUntil = 0;

  function remotePresenceOpacity(now: number) {
    const target = remotePeer ? 1 : remoteOfflineOpacity;
    if (!remotePresence || reducedMotion.matches) return target;
    const progress = Math.min(1, Math.max(0, (now - remotePresence.startedAt) / remotePresenceFadeMs));
    return remotePresence.from + (target - remotePresence.from) * progress;
  }

  function remoteStatusDescription() {
    if (!remotePeer) return remoteStatusLabel[remoteStatus];
    const activity = remotePeer.resting ? '休息中' : remoteActivityLabels[remotePeer.activity];
    return [remoteStatusLabel.online, activity, remotePeer.dnd ? '免打扰中' : ''].filter(Boolean).join(' · ');
  }

  const remoteClient = new RemoteClient({
    getState() {
      if (localPlayback && host.activeInteraction() !== remoteMenuActions[localPlayback.action]) localPlayback = undefined;
      return {
        ...host.snapshot(), characterId: host.publishedCharacter === '一二' ? 'yier' : 'bubu', dnd: remoteSettings.dnd,
        ...(!remoteSettings.dnd && localPlayback ? { playback: localPlayback } : {}),
      };
    },
    status(next) {
      remoteStatus = next;
      // 提示只跟随连接状态变化，心跳和伙伴活动更新不延长显示时间。
      const hint = remoteConnectionLabels[next];
      remoteConnectionHint = hint && host.slots.peer.visible && remoteSettings.showRemoteBadge && !host.isHidden()
        ? { text: hint, until: performance.now() + remoteHintMs } : null;
      void services?.setStatus(next).catch(console.error);
      invalidateRemote();
    },
    peer(next) {
      if (Boolean(remotePeer) !== Boolean(next)) {
        const now = performance.now();
        // 在淡入淡出中途反转时，从当前透明度接续。
        remotePresence = { from: remotePresenceOpacity(now), startedAt: now };
      }
      if (remotePeer?.activity !== next?.activity || remotePeer?.characterId !== next?.characterId) {
        remotePoseAt = performance.now();
      }
      if (next?.resting && (!remotePeer?.resting || remotePeer.characterId !== next.characterId)) {
        remoteRestAt = performance.now();
      } else if (!next?.resting) {
        remoteRestAt = null;
      }
      if (!next || next.dnd || next.characterId !== remotePeer?.characterId) peerPlayback = undefined;
      if (next && remotePeer && next.characterId !== remotePeer.characterId && host.slots.peer.visible) {
        if (!peerHandoff) {
          peerHandoff = {
            from: characterNames[remotePeer.characterId], to: characterNames[next.characterId], startedAt: performance.now(),
          };
        }
        stopRemotePreview();
        remoteHit = null;
      }
      if (next?.playback && !next.dnd) {
        if (peerPlayback?.sequence !== next.playback.sequence) {
          peerPlayback = { ...next.playback, startedAt: performance.now() };
        }
      } else if (peerPlayback?.sequence !== undefined) {
        peerPlayback.endedAt ??= performance.now();
      }
      remotePeer = next;
      if (!next) {
        peerHandoff = null;
        resetRemotePresentation();
        if (clearIncomingRemoteTouch()) host.scheduleMotion();
      }
      invalidateRemote();
    },
    action(action) {
      if (incomingTouch || !host.canReceiveAction()) return;
      if (action === 'pat_head' || action === 'pinch_cheek') {
        incomingTouch = { mode: 'legacy', action, startedAt: performance.now() };
        host.updateSceneLabel();
        invalidateRemote();
      } else if (host.triggerInteraction(remoteMenuActions[action])) {
        // 只有接收方已开始播放，才向支持新协议的发送方报告动作。
        localPlayback = { action, sequence: ++playbackSequence };
        remoteClient.publish();
      }
    },
    gesture(frame) {
      const now = performance.now();
      if (frame.phase === 'start') {
        // 已结束的长手势可能还在回弹，新手势可以接过这一帧。
        const previous = incomingTouch;
        const finished = previous?.mode === 'live'
          && (previous.releasedAt !== undefined || now - previous.updatedAt >= gestureTimeoutMs);
        if (!host.canReceiveAction() || (previous && !finished)) return;
        const { x, y, amount } = frame;
        incomingTouch = {
          mode: 'live', id: frame.id, action: frame.action, pose: { x, y, amount }, target: { x, y, amount },
          updatedAt: now, drawnAt: now,
        };
        host.updateSceneLabel();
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
      if (host.displayMode === 'local' || host.isHidden()) return;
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
    host.updateSceneLabel();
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
    peerPlayback = undefined;
    localPlayback = undefined;
    bubble = null;
    queuedBubbles.length = 0;
    notice = null;
  }

  function invalidateRemote(delay = 0) {
    if (host.isHidden() || (host.displayMode === 'local' && !incomingTouch)) return;
    const due = performance.now() + delay;
    if (remoteTimer !== undefined && remoteTimerAt <= due) return;
    window.clearTimeout(remoteTimer);
    remoteTimerAt = due;
    remoteTimer = window.setTimeout(() => {
      remoteTimer = undefined;
      remoteTimerAt = Infinity;
      if (!host.isHidden()) host.requestFrame();
    }, delay);
  }

  function renderRemote(ctx: CanvasRenderingContext2D, now: number) {
    const { slots, character, workstation, avatar } = host;
    const scene = avatar.size;
    const { stretchDurationMs } = avatar;
    const slotWidth = canvas.width / slots.width;
    if (!slots.peer.visible || host.isExiting()) {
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
    if (remoteConnectionHint && now >= remoteConnectionHint.until) remoteConnectionHint = null;
    if (remotePresence && (reducedMotion.matches || now - remotePresence.startedAt >= remotePresenceFadeMs)) {
      remotePresence = null;
    }
    const restElapsed = remoteRestAt === null ? null : now - remoteRestAt;
    const current = characterNames[remotePeer?.characterId ?? (character === '一二' ? 'bubu' : 'yier')];
    if (peerHandoff && now - peerHandoff.startedAt >= avatar.characterSwitchDurationMs) {
      // 连续换班先走完当前交接，再接上已经收到的新目标，避免迟到帧让角色跳变。
      const arrived = peerHandoff.to;
      peerHandoff = arrived === current ? null : { from: arrived, to: current, startedAt: now };
    }
    const peerAction = peerPlayback;
    const playbackDefinition = peerAction && host.actions().find(item =>
      item.pluginId === 'yierbubu.interactions' && item.id === remoteMenuActions[peerAction.action]
      && (!item.characters || item.characters.includes(current)));
    const duration = playbackDefinition?.durationMs ?? 0;
    // 收到结束状态或跑满时长后，从停下的姿势回位。
    const endedAt = peerAction ? Math.min(peerAction.startedAt + duration, peerAction.endedAt ?? Infinity) : 0;
    const exitElapsedMs = now >= endedAt ? now - endedAt : undefined;
    const exitDuration = playbackDefinition?.animation || playbackDefinition?.motion ? 1_000 : (playbackDefinition?.exitMs ?? 180);
    const playback = peerAction && playbackDefinition && duration > 0
      && (exitElapsedMs === undefined || exitElapsedMs < exitDuration)
      ? { definition: playbackDefinition, elapsedMs: Math.max(0, Math.min(now, endedAt) - peerAction.startedAt), exitElapsedMs }
      : undefined;
    if (host.displayMode === 'remote') {
      canvas.setAttribute('aria-label', `${current}，${remoteStatusDescription()}`);
    }
    if (!remoteTools.hidden && !remoteMenu.hidden) {
      const detail = remoteStatusDescription();
      if (remoteMenuStatus.textContent !== detail) remoteMenuStatus.textContent = detail;
    }
    // 伙伴发来的短句与操作反馈使用同一位置，优先于连接提示。
    const overlay = notice ? { text: notice.text, opacity: 1 }
      : bubble ? { text: bubble.text, opacity: Math.min(1, (bubble.until - now) / 400) }
      : remoteConnectionHint ? {
        text: remoteConnectionHint.text,
        opacity: reducedMotion.matches ? 1 : Math.min(1, (remoteConnectionHint.until - now) / remoteHintFadeMs),
      } : null;
    ctx.save();
    ctx.setTransform(slotWidth / scene.width, 0, 0, canvas.height / scene.height,
      slotWidth * slots.peer.offset, 0);
    remoteHit = drawRemoteScene(avatar, ctx, now - remotePoseAt, remotePeer, current, remotePreview, workstation, {
      overlay, opacity: remotePresenceOpacity(now), restElapsed, playback,
      handoff: peerHandoff ? { ...peerHandoff, elapsed: Math.max(0, now - peerHandoff.startedAt) } : undefined,
      showDnd: remoteSettings.showRemoteBadge && remotePeer?.dnd === true,
    });
    ctx.restore();
    if (peerHandoff) {
      invalidateRemote(16);
    } else if (remotePreview?.releasedAt !== undefined || (remotePeer && remotePeer.activity !== 'idle')
      || (restElapsed !== null && restElapsed < stretchDurationMs) || playback || remotePresence) {
      invalidateRemote(33);
    } else {
      // 文字静止时等到淡出或到期，无需持续请求动画帧。
      const nextBubbleFrame = bubble ? Math.max(33, bubble.until - now - 400) : Infinity;
      const nextHintFrame = remoteConnectionHint
        ? Math.max(33, remoteConnectionHint.until - now - (reducedMotion.matches ? 0 : remoteHintFadeMs)) : Infinity;
      const nextFrame = Math.min(nextBubbleFrame, nextHintFrame, notice ? notice.until - now : Infinity);
      if (Number.isFinite(nextFrame)) invalidateRemote(nextFrame);
    }
  }

  function isRemotePoint(event: MouseEvent) {
    if (host.displayMode !== 'both') return host.displayMode === 'remote';
    const box = canvas.getBoundingClientRect();
    return event.clientX >= box.left + box.width * host.slots.peerBoundary / host.slots.width;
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
    if (host.displayMode === 'local') return;
    remoteTools.hidden = false;
    remoteMenu.hidden = compose;
    remoteCompose.hidden = !compose;
    remoteFeedback.hidden = true;
    if (!compose) remoteMenuStatus.textContent = remoteStatusDescription();
    // X11 的原生帧覆盖 WebView，操作菜单期间临时呈现 WebView 自己的画面。
    host.clearOverlay();
    // 右键打开时焦点原先留在画布，移入面板才能直接用 Esc 关闭。
    remoteTools.scrollTop = 0;
    (compose ? remoteMessage : remoteMenu).focus({ preventScroll: true });
  }

  function closeRemoteTools() {
    if (remoteTools.hidden) return;
    const restoreFocus = remoteTools.contains(document.activeElement) && document.hasFocus();
    remoteTools.hidden = true;
    remoteMessage.value = '';
    if (restoreFocus) canvas.focus({ preventScroll: true });
    invalidateRemote();
  }

  remoteTools.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (!button) return;
    const action = button.dataset.action;
    if (isAction(action)) {
      const error = remoteClient.sendAction(action);
      if (error) showRemoteNotice(error);
      else {
        // 旧中继没有播放回执，保留本地预览。已知免打扰时不显示预览。
        if (action !== 'pat_head' && action !== 'pinch_cheek' && remotePeer && !remotePeer.dnd
          && !remoteClient.peerReportsPlayback() && (action !== 'stretch' || !remoteClient.peerReportsRestState())) {
          peerPlayback = { action, startedAt: performance.now() };
          invalidateRemote();
        }
        closeRemoteTools();
      }
    } else if (button.dataset.command === 'compose') {
      showRemoteTools(true);
    } else if (button.dataset.command === 'close') {
      closeRemoteTools();
    } else if (button.dataset.command === 'settings') {
      closeRemoteTools();
      void services?.openSettings().catch(() => showRemoteNotice('打开设置失败'));
    } else if (button.dataset.command === 'reconnect') {
      remoteClient.reconnect();
      closeRemoteTools();
    } else if (button.dataset.command === 'dnd') {
      void services?.save({ ...remoteSettings, dnd: !remoteSettings.dnd })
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

  function finishRemoteDrag() {
    const drag = pendingRemoteDrag;
    pendingRemoteDrag = null;
    if (drag && canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
  }

  function pointerMove(event: PointerEvent) {
    if (pendingRemoteDrag?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) finishRemoteDrag();
      else if (host.movedPastTap(event, pendingRemoteDrag.start)) {
        finishRemoteDrag();
        host.startDragging();
      }
      return true;
    }
    if (remotePreview?.pointerId === event.pointerId && remotePreview.releasedAt === undefined) {
      const point = host.scenePoint(event);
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
      return true;
    }
    return false;
  }

  function pointerDown(event: PointerEvent) {
    if (!remoteTools.hidden) closeRemoteTools();
    if (isRemotePoint(event)) {
      if (event.isPrimary && event.pointerType === 'mouse' && remoteHit && remotePeer) {
        const point = host.scenePoint(event);
        const action = host.hitTestHead(remoteHit.cheek, point, remoteHit) ? 'pinch_cheek'
          : host.hitTestHead(remoteHit.path, point, remoteHit) ? 'pat_head' : null;
        if (action) {
          remotePreview = { action, pointerId: event.pointerId, start: point, x: 0, y: 0, amount: 0 };
          canvas.setPointerCapture(event.pointerId);
          return true;
        }
      }
      if (host.displayMode === 'remote' && event.isPrimary && event.pointerType === 'mouse') {
        pendingRemoteDrag = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY } };
        canvas.setPointerCapture(event.pointerId);
      }
      return true;
    }
    return false;
  }

  function pointerEnd(event: PointerEvent) {
    if (pendingRemoteDrag?.pointerId === event.pointerId) {
      finishRemoteDrag();
      return true;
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
      return true;
    }
    return false;
  }

  function configure(next: RemoteSettings) {
    remoteSettings = next;
    const mode = remoteConfigured(next) ? preferredRemoteDisplay(next) : 'local';
    const { modeChanged, widthChanged } = host.setLayout(mode, next.characterGapPercent ?? 0);
    if (!host.slots.peer.visible) peerHandoff = null;
    if (!host.slots.peer.visible || !next.showRemoteBadge) remoteConnectionHint = null;
    if (modeChanged) {
      resetRemotePresentation();
      closeRemoteTools();
    } else if (widthChanged) {
      // 旧手势基于前一份命中坐标，保留气泡和连接即可。
      stopRemotePreview();
    }
    if (next.dnd) {
      localPlayback = undefined;
      if (clearIncomingRemoteTouch()) host.scheduleMotion();
      bubble = null;
      queuedBubbles.length = 0;
    }
    const button = remoteMenu.querySelector<HTMLButtonElement>('[data-command="dnd"]')!;
    button.textContent = next.dnd ? '关闭免打扰' : '开启免打扰';
    syncRemoteConnection();
    invalidateRemote();
  }

  function syncRemoteConnection() {
    if (services) remoteClient.configure(remoteSettings, host.isRemoteSessionActive());
  }

  return {
    start() {
      if (!services) return;
      let changed = false;
      void services.onSettings(settings => {
        changed = true;
        configure(settings);
      }).then(async () => {
        const current = await services.read();
        if (!changed) configure(current ?? emptyRemoteSettings);
      }).catch(console.error);
    },
    syncRemoteConnection,
    cancelFrame() {
      window.clearTimeout(remoteTimer);
      remoteTimer = undefined;
      remoteTimerAt = Infinity;
    },
    publish() {
      if (remoteSettings.enabled) remoteClient.publish();
    },
    get touchAction() { return incomingTouch?.action; },
    sampleTouch(now: number) {
      if (!incomingTouch) return null;
      const action = incomingTouch.action;
      const pose = incomingTouchPose(incomingTouch, now);
      if (!pose) {
        clearIncomingRemoteTouch();
        return null;
      }
      return { action, pose };
    },
    get toolsVisible() { return !remoteTools.hidden; },
    ownsTarget(target: EventTarget | null) {
      return target instanceof Node && remoteTools.contains(target);
    },
    pointerDown, pointerMove, pointerEnd,
    isScenePoint: isRemotePoint,
    contextMenu(event: MouseEvent) {
      if (!isRemotePoint(event)) return false;
      showRemoteTools(false);
      return true;
    },
    closeTools: closeRemoteTools,
    clearTouch: clearIncomingRemoteTouch,
    render: renderRemote,
  };
}
