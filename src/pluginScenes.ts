import type { SceneContribution, SceneHost } from '@yierbubu/plugin-sdk';
import { createCompanion } from '../plugins/builtin/remote-companion/src/controller';
import type { RemoteSettings } from '../plugins/builtin/remote-companion/src/protocol';
import { tauri } from './desktopApi';

export function registerScenePlugins(host: SceneHost) {
  // 可执行贡献由应用注册。插件拿到宿主能力接口和自己的服务，不接触宿主内部模块。
  const platform = tauri;
  const parts: SceneContribution[] = [
    createCompanion(host, platform && {
      read: async () => (await platform.core.invoke<{ remote?: RemoteSettings }>('get_pet_settings')).remote,
      onSettings: handler => platform.window.getCurrentWindow().listen<RemoteSettings>('remote-settings', ({ payload }) => handler(payload)),
      setStatus: status => platform.core.invoke('set_remote_status', { status }),
      save: remote => platform.core.invoke('set_remote_settings', { remote }),
      openSettings: () => platform.core.invoke('open_pet_settings'),
    }),
  ];
  return {
    start: () => parts.forEach(part => part.start?.()),
    syncRemoteConnection: () => parts.forEach(part => part.syncRemoteConnection?.()),
    cancelFrame: () => parts.forEach(part => part.cancelFrame?.()),
    publish: () => parts.forEach(part => part.publish?.()),
    get touchAction() { return parts.find(part => part.touchAction)?.touchAction; },
    sampleTouch(now: number) {
      for (const part of parts) {
        const touch = part.sampleTouch?.(now);
        if (touch) return touch;
      }
      return null;
    },
    get toolsVisible() { return parts.some(part => part.toolsVisible); },
    ownsTarget: (target: EventTarget | null) => parts.some(part => part.ownsTarget?.(target)),
    pointerDown: (event: PointerEvent) => parts.some(part => part.pointerDown?.(event)),
    pointerMove: (event: PointerEvent) => parts.some(part => part.pointerMove?.(event)),
    pointerEnd: (event: PointerEvent) => parts.some(part => part.pointerEnd?.(event)),
    contextMenu: (event: MouseEvent) => parts.some(part => part.contextMenu?.(event)),
    isScenePoint: (event: MouseEvent) => parts.some(part => part.isScenePoint?.(event)),
    closeTools: () => parts.forEach(part => part.closeTools?.()),
    clearTouch() {
      let cleared = false;
      for (const part of parts) if (part.clearTouch?.()) cleared = true;
      return cleared;
    },
    render: (ctx: CanvasRenderingContext2D, now: number) => parts.forEach(part => part.render?.(ctx, now)),
  };
}
