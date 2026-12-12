import type { PluginSettingsContext } from '@yierbubu/plugin-sdk';
import { remoteStatusLabel, type RemoteStatus } from './client';
import { connectionUrl, emptyRemoteSettings, preferredRemoteDisplay, roomIdPattern, secretPattern, type RemoteDisplayMode, type RemoteSettings } from './protocol';

export interface CompanionPanelServices {
  read(): Promise<{ remote?: RemoteSettings; remoteStatus?: RemoteStatus }>;
  save(settings: RemoteSettings): Promise<void>;
  setDisplay(mode: RemoteDisplayMode): Promise<void>;
  setGap(percent: number): Promise<void>;
  onStatus(handler: (value: RemoteStatus) => void): Promise<() => void>;
  onSettings(handler: (value: RemoteSettings) => void): Promise<() => void>;
}

export async function loadCompanionSettings(panel: HTMLElement, context: PluginSettingsContext, services: CompanionPanelServices) {
  const remoteEnabled = panel.querySelector<HTMLInputElement>('#remote-enabled')!;
  const remoteServer = panel.querySelector<HTMLInputElement>('#remote-server')!;
  const remoteInvite = panel.querySelector<HTMLInputElement>('#remote-invite')!;
  const remoteDisplay = panel.querySelector<HTMLSelectElement>('#remote-display')!;
  const remoteGap = panel.querySelector<HTMLInputElement>('#remote-character-gap')!;
  const remoteGapValue = panel.querySelector<HTMLOutputElement>('#remote-character-gap-value')!;
  const remoteBadge = panel.querySelector<HTMLInputElement>('#remote-badge')!;
  const remoteDnd = panel.querySelector<HTMLInputElement>('#remote-dnd')!;
  const remoteSave = panel.querySelector<HTMLButtonElement>('#remote-save')!;
  const remoteStatus = panel.querySelector<HTMLParagraphElement>('#remote-status')!;
  const remoteSaveFeedback = panel.querySelector<HTMLParagraphElement>('#remote-save-feedback')!;
  let savedRemote = emptyRemoteSettings;
  let remoteEdits = false;
  let savingRemoteGap = false;
  let pendingRemoteGap: number | undefined;
  for (const field of [remoteEnabled, remoteServer, remoteInvite, remoteBadge, remoteDnd]) {
    field.addEventListener('input', () => {
      remoteEdits = true;
      remoteSaveFeedback.hidden = true;
    });
  }

  function showRemoteSettings(remote: RemoteSettings) {
    savedRemote = remote;
    remoteDisplay.value = preferredRemoteDisplay(remote);
    remoteGap.disabled = preferredRemoteDisplay(remote) !== 'both';
    if (!savingRemoteGap) {
      remoteGap.value = String(remote.characterGapPercent ?? 0);
      displayRemoteGap();
    }
    // 从菜单切换免打扰时，保留正在编辑的服务器和配对码。
    if (remoteEdits) return;
    remoteEnabled.checked = remote.enabled;
    remoteServer.value = remote.serverUrl;
    remoteInvite.value = remote.roomId && remote.roomKey ? `${remote.roomId}.${remote.roomKey}` : '';
    remoteBadge.checked = remote.showRemoteBadge;
    remoteDnd.checked = remote.dnd;
  }

  function randomRemoteToken(bytes: number) {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), value => value.toString(16).padStart(2, '0')).join('');
  }

  function showRemoteSaveFeedback(message: string) {
    remoteSaveFeedback.textContent = message;
    remoteSaveFeedback.hidden = false;
  }

  const remoteDefaults = panel.querySelector<HTMLButtonElement>('#remote-use-default')!;

  remoteDefaults.addEventListener('click', async () => {
    if (remoteDefaults.disabled) return;
    const previous = remoteServer.value;
    remoteDefaults.disabled = true;
    try {
      const defaults = await context.readConfiguration();
      if (!defaults || typeof defaults !== 'object'
        || !('defaultServerUrl' in defaults) || !('configurationUrl' in defaults)
        || typeof defaults.defaultServerUrl !== 'string' || typeof defaults.configurationUrl !== 'string') {
        throw new Error('中继配置无效');
      }
      let serverUrl = defaults.defaultServerUrl;
      try {
        // 只读取运营方的中继地址，不把配对码或设备信息交给配置服务。
        const response = await fetch(defaults.configurationUrl, {
          credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000),
        });
        if (response.ok) {
          const config = await response.json();
          const configured = config?.schemaVersion === 1 && typeof config.serverUrl === 'string'
            ? connectionUrl(config.serverUrl) : null;
          if (configured?.startsWith('wss:')) serverUrl = configured;
        }
      } catch {
        // 配置服务尚未部署或暂不可用时，仍可使用安装包里的官方中继。
      }
      if (panel.hidden || remoteServer.value !== previous) return;
      remoteServer.value = serverUrl;
      remoteEdits = true;
      showRemoteSaveFeedback('已填入官方中继地址，保存后生效。');
    } catch {
      if (!panel.hidden) showRemoteSaveFeedback('无法读取远程陪伴插件配置。');
    } finally {
      remoteDefaults.disabled = false;
    }
  });

  panel.querySelector<HTMLButtonElement>('#remote-generate')!.addEventListener('click', () => {
    remoteInvite.value = `${randomRemoteToken(12)}.${randomRemoteToken(24)}`;
    remoteInvite.focus();
    remoteInvite.select();
    remoteEdits = true;
    showRemoteSaveFeedback('配对码已生成，请复制发给伙伴，然后保存。');
  });

  remoteSave.addEventListener('click', async () => {
    if (remoteSave.disabled) return;
    const address = remoteServer.value.trim();
    const serverUrl = connectionUrl(address);
    const invite = remoteInvite.value.trim();
    const [roomId = '', roomKey = '', ...extra] = invite.split('.');
    if (!serverUrl && (address || remoteEnabled.checked)) {
      showRemoteSaveFeedback('请输入 WSS 服务器地址。本机联调可以使用 ws://127.0.0.1。');
      return;
    }
    if ((invite || remoteEnabled.checked) && (extra.length || !roomIdPattern.test(roomId) || !secretPattern.test(roomKey))) {
      showRemoteSaveFeedback('配对码无效，请重新生成或向伙伴确认。');
      return;
    }
    const next: RemoteSettings = {
      ...savedRemote,
      enabled: remoteEnabled.checked, serverUrl: serverUrl ?? '', roomId, roomKey,
      clientId: savedRemote.clientId || (remoteEnabled.checked ? randomRemoteToken(20) : ''),
      showRemoteBadge: remoteBadge.checked, dnd: remoteDnd.checked,
    };
    remoteSave.disabled = true;
    remoteEdits = false;
    try {
      await services.save(next);
      showRemoteSettings(next);
      showRemoteSaveFeedback(next.enabled ? '联机设置已保存' : '远程陪伴已关闭');
    } catch {
      remoteEdits = true;
      showRemoteSaveFeedback('保存失败，请重试');
    } finally {
      remoteSave.disabled = false;
    }
  });

  remoteDisplay.addEventListener('change', async () => {
    const mode = remoteDisplay.value;
    if (mode !== 'both' && mode !== 'local' && mode !== 'remote') return;
    // 只保存显示方式，表单里还未保存的配对信息不参与这次更新。
    remoteDisplay.disabled = true;
    remoteSaveFeedback.hidden = true;
    try {
      await services.setDisplay(mode);
      showRemoteSaveFeedback(savedRemote.enabled ? '显示方式已更新' : '已保存，开启远程陪伴后生效');
    } catch {
      remoteDisplay.value = preferredRemoteDisplay(savedRemote);
      showRemoteSaveFeedback('显示方式保存失败，请重试');
    } finally {
      remoteDisplay.disabled = false;
    }
  });

  function displayRemoteGap() {
    const percent = remoteGap.valueAsNumber;
    const label = percent === 0 ? '默认' : `${percent > 0 ? '+' : ''}${percent}%`;
    remoteGapValue.value = label;
    remoteGap.setAttribute('aria-valuetext', label);
  }

  remoteGap.addEventListener('input', async () => {
    displayRemoteGap();
    pendingRemoteGap = remoteGap.valueAsNumber;
    if (savingRemoteGap) return;
    savingRemoteGap = true;
    remoteSaveFeedback.hidden = true;
    try {
      // 一个调整未返回时只保留最新位置，避免排队执行过时的窗口尺寸。
      while (pendingRemoteGap !== undefined) {
        const percent = pendingRemoteGap;
        pendingRemoteGap = undefined;
        await services.setGap(percent);
      }
    } catch {
      pendingRemoteGap = undefined;
      remoteGap.value = String(savedRemote.characterGapPercent ?? 0);
      displayRemoteGap();
      showRemoteSaveFeedback('角色间距保存失败，请重试');
    } finally {
      savingRemoteGap = false;
    }
  });

  function showStatus(status: RemoteStatus) {
    remoteStatus.textContent = remoteStatusLabel[status];
  }

  let settingsChanged = false;
  let statusChanged = false;
  // 先订阅后读取，避免把已收到的新状态覆盖成打开面板前的快照。
  await Promise.all([
    services.onStatus(payload => {
      statusChanged = true;
      showStatus(payload);
    }),
    services.onSettings(payload => {
      settingsChanged = true;
      showRemoteSettings(payload);
    }),
  ]);
  const current = await services.read();
  if (!settingsChanged) showRemoteSettings(current.remote ?? emptyRemoteSettings);
  if (!statusChanged) showStatus(current.remoteStatus ?? 'off');
}
