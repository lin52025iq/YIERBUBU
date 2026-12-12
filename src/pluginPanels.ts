/// <reference types="vite/client" />

import { characterNames, type AppearanceSettings, type PluginSettingsContext } from '@yierbubu/plugin-sdk';
import pillowMarkup from '../plugins/builtin/sleep-pillow/src/settings.html?raw';
import companionMarkup from '../plugins/builtin/remote-companion/src/settings.html?raw';
import { loadPillowSettings, type PillowPanelServices } from '../plugins/builtin/sleep-pillow/src/settings';
import { loadCompanionSettings } from '../plugins/builtin/remote-companion/src/settings';
import type { RemoteSettings } from '../plugins/builtin/remote-companion/src/protocol';
import type { RemoteStatus } from '../plugins/builtin/remote-companion/src/client';
import { createSleepPropResources, pillowPropId } from './appearance';
import { drawBearScene, type Workstation } from './bearScene';
import { tauri } from './desktopApi';
import { deskIdlePoseAt } from '../plugins/builtin/interactions/src/idleActions';
import { defaultKeyboardLayout } from './keyboard';
import { mouseHomeFor } from './mouse';

interface PluginPanel {
  id: string;
  markup: string;
  mount(panel: HTMLElement, context: PluginSettingsContext): Promise<void>;
  settingsShortcut?: boolean;
  reloadLabel?: string;
}

function builtinPanels(platform: NonNullable<typeof tauri>): PluginPanel[] {
  const { core } = platform;
  const nativeWindow = platform.window.getCurrentWindow();
  return [
    {
      id: 'yierbubu.sleep-pillow', markup: pillowMarkup,
      mount(panel) {
        const resources = createSleepPropResources(core);
        const workstation: Workstation = {
          pressDepths: new Map(), mouse: mouseHomeFor(defaultKeyboardLayout),
          devicesFacePet: false, keyboardLayout: defaultKeyboardLayout,
        };
        const services: PillowPanelServices = {
          read: () => core.invoke<AppearanceSettings>('get_appearance'),
          save: (character, pillow) => core.invoke<AppearanceSettings>('save_pillow', { character, pillow }),
          loadProps: async () => { await resources.load(); },
          hasPillow: id => resources.props.some(prop => prop.id === pillowPropId && prop.characters[id]),
          draw(ctx, id, pillow) {
            const character = characterNames[id];
            const pose = deskIdlePoseAt('sleep', 2400, character);
            ctx.save();
            ctx.translate(45, -35);
            ctx.scale(0.85, 0.85);
            drawBearScene(ctx, null, null, workstation, character, 'left', { x: 0, y: 0, amount: 0 },
              null, undefined, 1, pose?.kind === 'sleep' ? pose : null, false, undefined, 0, { props: resources.props, pillow });
            ctx.restore();
          },
          onPropsChanged: handler => nativeWindow.listen('pet-plugins', () => {
            resources.invalidate();
            handler();
          }),
        };
        return loadPillowSettings(panel, services);
      },
    },
    {
      id: 'yierbubu.remote-companion', markup: companionMarkup, settingsShortcut: true, reloadLabel: '重载配置',
      mount: (panel, context) => loadCompanionSettings(panel, context, {
        read: () => core.invoke('get_pet_settings'),
        save: remote => core.invoke('set_remote_settings', { remote }),
        setDisplay: mode => core.invoke('set_remote_display_mode', { mode }),
        setGap: percent => core.invoke('set_remote_character_gap', { percent }),
        onSettings: handler => nativeWindow.listen<RemoteSettings>('remote-settings', ({ payload }) => handler(payload)),
        onStatus: handler => nativeWindow.listen<RemoteStatus>('remote-status', ({ payload }) => handler(payload)),
      }),
    },
  ];
}

// 只有随应用编译的面板可以挂载 DOM，安装包与在线目录只提供数据。
export function registerPluginPanels(container: HTMLElement, platform: NonNullable<typeof tauri>) {
  return new Map(builtinPanels(platform).map(({ id, markup, mount, ...options }) => {
    const template = document.createElement('template');
    template.innerHTML = markup.trim();
    const panel = template.content.firstElementChild as HTMLElement;
    container.append(panel);
    void mount(panel, { readConfiguration: () => platform.core.invoke('get_plugin_config', { id }) }).catch(error => {
      const feedback = document.createElement('p');
      feedback.setAttribute('role', 'status');
      feedback.textContent = '无法加载插件设置。';
      panel.append(feedback);
      console.error(error);
    });
    return [id, { panel, ...options }] as const;
  }));
}
