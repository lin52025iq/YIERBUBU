import './settings.css';
import {
  defaultRestReminder,
  formatVersion,
  tauri,
  type AutostartState,
  type LinuxInputStatus,
  type MacosInputStatus,
  type ManualCheckResult,
  type PetPreferences,
  type PetSettings,
  type PreferenceChange,
  type RestReminderPreferences,
  type UpdateMode,
} from './desktopApi';
import { defaultKeyboardLayout, isKeyboardLayout } from './keyboard';
import { remoteStatusLabel, type RemoteStatus } from './remote/client';
import { connectionUrl, emptyRemoteSettings, preferredRemoteDisplay, roomIdPattern, secretPattern, type RemoteSettings } from './remote/protocol';

const form = document.querySelector<HTMLFormElement>('#settings')!;
const fields = document.querySelector<HTMLFieldSetElement>('#settings-fields')!;
const status = document.querySelector<HTMLParagraphElement>('#settings-status')!;
const appVersionLabel = document.querySelector<HTMLSpanElement>('#app-version')!;
const updateCheckAction = document.querySelector<HTMLButtonElement>('#update-check-action')!;
const updateCheckLatest = document.querySelector<HTMLSpanElement>('#update-check-latest')!;
const updateMessage = document.querySelector<HTMLParagraphElement>('#update-message')!;
const updateModeSelect = document.querySelector<HTMLSelectElement>('#update-mode')!;
const ranges = (['scale', 'opacity'] as const).map((kind) => ({
  kind,
  input: document.querySelector<HTMLInputElement>(`#pet-${kind}`)!,
  output: document.querySelector<HTMLOutputElement>(`#${kind}-value`)!,
}));
const deviceDirection = document.querySelector<HTMLSelectElement>('#device-direction')!;
const keyboardLayout = document.querySelector<HTMLSelectElement>('#keyboard-layout')!;
const autostartInput = document.querySelector<HTMLInputElement>('#autostart')!;
const autostartGameModeRow = document.querySelector<HTMLDivElement>('#autostart-game-mode-row')!;
const autostartGameModeInput = document.querySelector<HTMLInputElement>('#autostart-game-mode')!;
const autostartStatus = document.querySelector<HTMLParagraphElement>('#autostart-status')!;
const gameMode = document.querySelector<HTMLElement>('#game-mode')!;
const gameModeAction = document.querySelector<HTMLButtonElement>('#game-mode-action')!;
const gameModeActive = document.querySelector<HTMLSpanElement>('#game-mode-active')!;
const gameModeStatus = document.querySelector<HTMLParagraphElement>('#game-mode-status')!;
const gameModeDialog = document.querySelector<HTMLDialogElement>('#game-mode-dialog')!;
const macosInput = document.querySelector<HTMLDivElement>('#macos-input')!;
const macosInputAction = document.querySelector<HTMLButtonElement>('#macos-input-action')!;
const macosInputStatus = document.querySelector<HTMLParagraphElement>('#macos-input-status')!;
const macosOverFullscreen = document.querySelector<HTMLDivElement>('#macos-over-fullscreen')!;
const linuxInputStatus = document.querySelector<HTMLParagraphElement>('#linux-input-status')!;
const restReminderEnabled = document.querySelector<HTMLInputElement>('#rest-reminder-enabled')!;
const restReminderOptions = document.querySelector<HTMLFieldSetElement>('#rest-reminder-options')!;
const restReminderMinutes = document.querySelector<HTMLInputElement>('#rest-reminder-minutes')!;
const restReminderCondition = document.querySelector<HTMLSelectElement>('#rest-reminder-condition')!;
const restReminderRule = document.querySelector<HTMLParagraphElement>('#rest-reminder-rule')!;
const remoteEnabled = document.querySelector<HTMLInputElement>('#remote-enabled')!;
const remoteServer = document.querySelector<HTMLInputElement>('#remote-server')!;
const remoteInvite = document.querySelector<HTMLInputElement>('#remote-invite')!;
const remoteDisplay = document.querySelector<HTMLSelectElement>('#remote-display')!;
const remoteGap = document.querySelector<HTMLInputElement>('#remote-character-gap')!;
const remoteGapValue = document.querySelector<HTMLOutputElement>('#remote-character-gap-value')!;
const remoteBadge = document.querySelector<HTMLInputElement>('#remote-badge')!;
const remoteDnd = document.querySelector<HTMLInputElement>('#remote-dnd')!;
const remoteSave = document.querySelector<HTMLButtonElement>('#remote-save')!;
const remoteStatus = document.querySelector<HTMLParagraphElement>('#remote-status')!;
const remoteSaveFeedback = document.querySelector<HTMLParagraphElement>('#remote-save-feedback')!;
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

document.querySelector<HTMLButtonElement>('#remote-generate')!.addEventListener('click', () => {
  remoteInvite.value = `${randomRemoteToken(12)}.${randomRemoteToken(24)}`;
  remoteInvite.focus();
  remoteInvite.select();
  remoteEdits = true;
  showRemoteSaveFeedback('配对码已生成，请复制发给伙伴，然后保存。');
});

remoteSave.addEventListener('click', async () => {
  if (!tauri || remoteSave.disabled) return;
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
    await tauri.core.invoke('set_remote_settings', { remote: next });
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
  if (!tauri) return;
  const mode = remoteDisplay.value;
  if (mode !== 'both' && mode !== 'local' && mode !== 'remote') return;
  // 只保存显示方式，表单里还未保存的配对信息不参与这次更新。
  remoteDisplay.disabled = true;
  remoteSaveFeedback.hidden = true;
  try {
    await tauri.core.invoke('set_remote_display_mode', { mode });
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
  if (!tauri) return;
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
      await tauri.core.invoke('set_remote_character_gap', { percent });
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

const settingsWindow = tauri?.window.getCurrentWindow();
void settingsWindow?.listen<RemoteStatus>('remote-status', ({ payload }) => {
  remoteStatus.textContent = remoteStatusLabel[payload];
}).catch(console.error);
void settingsWindow?.listen<RemoteSettings>('remote-settings', ({ payload }) => showRemoteSettings(payload)).catch(console.error);

const linuxInputLabels: Record<LinuxInputStatus, string> = {
  running: 'X11 全局键鼠同步已就绪，可通过桌宠右键菜单暂停。',
  wayland: '当前为 Wayland 会话，仅响应桌宠窗口内的键鼠。要在其他应用输入时同步动作，请注销后在登录界面选择「Ubuntu on Xorg」。窗口置顶和位置恢复也可能受 Wayland 限制。',
  unavailable: '无法启动全局键鼠同步。请确认使用「Ubuntu on Xorg」会话，并已安装 libx11-6 和 libxi6，然后重新打开应用。',
};
const macosInputLabels: Record<MacosInputStatus, { action?: string; detail: string }> = {
  running: { action: '暂停', detail: '桌宠可在后台响应键鼠。' },
  paused: { action: '恢复', detail: '全局键鼠同步已暂停。' },
  needsPermission: {
    action: '请求授权',
    detail: '请在系统设置的「隐私与安全性 → 输入监控」中允许 YIERBUBU。若系统提示，请重新打开应用。',
  },
  unavailable: { action: '重试', detail: '暂时无法开启键鼠同步，请重试或重新打开应用。' },
  unsupported: { detail: '全局键鼠同步需要 macOS 10.15 或更高版本。' },
};
let macosInputState: MacosInputStatus | undefined;
let macosInputUpdating = false;
let macosInputRefreshPending = false;
let autostartEnabled = false;
let autostartGameMode: boolean | undefined;
let autostartUpdating = false;
let currentGameMode = false;
let updateChecking = false;
let saving = Promise.resolve();
let savedRestReminder = defaultRestReminder;
let restReminderRevision = 0;

function isUpdateMode(value: string): value is UpdateMode {
  return value === 'manual' || value === 'auto';
}

function showUpdateMessage(text: string, tone: 'info' | 'error'): void {
  updateMessage.textContent = text;
  updateMessage.dataset.tone = tone;
  updateMessage.hidden = false;
}

function clearUpdateMessage(): void {
  updateMessage.textContent = '';
  delete updateMessage.dataset.tone;
  updateMessage.hidden = true;
}

function resetUpdateCheckButton(): void {
  updateCheckLatest.hidden = true;
  updateCheckAction.hidden = false;
  updateCheckAction.disabled = false;
  updateCheckAction.textContent = '检查更新';
}

async function runUpdateCheck(): Promise<void> {
  if (!tauri || updateChecking) return;
  updateChecking = true;
  clearUpdateMessage();
  updateCheckLatest.hidden = true;
  updateCheckAction.hidden = false;
  updateCheckAction.disabled = true;
  updateCheckAction.textContent = '检查中…';
  try {
    const result = await tauri.core.invoke<ManualCheckResult>('check_for_updates');
    if (result.status === 'upToDate') {
      updateCheckAction.hidden = true;
      updateCheckLatest.hidden = false;
      clearUpdateMessage();
    } else if (result.status === 'available') {
      resetUpdateCheckButton();
      showUpdateMessage(`发现新版本 ${formatVersion(result.version)}`, 'info');
    } else {
      resetUpdateCheckButton();
      showUpdateMessage(result.message || '检查更新失败，请检查网络后重试', 'error');
    }
  } catch (error) {
    console.error('failed to check for updates', error);
    resetUpdateCheckButton();
    showUpdateMessage('检查更新失败，请检查网络后重试', 'error');
  } finally {
    updateChecking = false;
  }
}

function displayPercentage(input: HTMLInputElement, output: HTMLOutputElement): void {
  const label = `${input.value}%`;
  output.value = label;
  input.setAttribute('aria-valuetext', label);
}

function displayAutostart(enabled: boolean, gameModeState: boolean | undefined): void {
  autostartEnabled = enabled;
  autostartGameMode = gameModeState;
  autostartInput.checked = enabled;
  autostartGameModeRow.hidden = gameModeState === undefined || !enabled;
  autostartGameModeInput.checked = gameModeState === true;
}

function showAutostartStatus(message: string, tone?: 'error'): void {
  autostartStatus.textContent = message;
  if (tone) {
    autostartStatus.dataset.tone = tone;
  } else {
    delete autostartStatus.dataset.tone;
  }
}

function updateRestReminderOptions(): void {
  restReminderOptions.disabled = !restReminderEnabled.checked;
  restReminderRule.textContent = restReminderCondition.value === 'interval'
    ? '按设定间隔提醒，摸鱼时继续计时。'
    : '转椅摸鱼或偷偷玩手机时，重新计时。';
}

function displayRestReminder(preferences: RestReminderPreferences): void {
  restReminderEnabled.checked = preferences.enabled;
  restReminderMinutes.value = String(preferences.minutes);
  restReminderCondition.value = preferences.condition;
  updateRestReminderOptions();
}

function displayPreferences(preferences: PetPreferences, overFullscreen?: boolean): void {
  for (const { kind, input, output } of ranges) {
    input.value = String(preferences[kind]);
    displayPercentage(input, output);
  }
  deviceDirection.value = String(preferences.devicesFacePet);
  keyboardLayout.value = isKeyboardLayout(preferences.keyboardLayout)
    ? preferences.keyboardLayout : defaultKeyboardLayout;
  updateModeSelect.value = isUpdateMode(preferences.updateMode) ? preferences.updateMode : 'manual';
  macosOverFullscreen.hidden = overFullscreen === undefined;
  for (const input of form.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]')) {
    if (input === autostartInput || input === autostartGameModeInput || input === restReminderEnabled) {
      continue;
    }
    if (input.name === 'overFullscreen') {
      input.checked = overFullscreen === true;
      continue;
    }
    const value = preferences[input.name as keyof PetPreferences];
    input.checked = input.type === 'radio' ? input.value === String(value) : value === true;
  }
  savedRestReminder = preferences.restReminder ?? defaultRestReminder;
  displayRestReminder(savedRestReminder);
}

function showError(message: string, error?: unknown): void {
  if (error) console.error(message, error);
  status.textContent = message;
  status.hidden = false;
}

async function loadSettings(): Promise<void> {
  if (!tauri) {
    showError('请从桌宠打开设置。');
    return;
  }
  try {
    const {
      appVersion,
      preferences,
      remote,
      remoteStatus: connection,
      autostart,
      autostartGameMode: autostartGameModeEnabled,
      gameMode: gameModeEnabled,
      macosInput,
      overFullscreen,
      linuxInput,
    } = await tauri.core.invoke<PetSettings>('get_pet_settings');
    appVersionLabel.textContent = `当前版本 ${formatVersion(appVersion)}`;
    currentGameMode = gameModeEnabled === true;
    displayPreferences(preferences, overFullscreen);
    showRemoteSettings(remote ?? emptyRemoteSettings);
    remoteStatus.textContent = remoteStatusLabel[connection ?? 'off'];
    displayAutostart(autostart, autostartGameModeEnabled);
    displayMacosInput(macosInput);
    gameMode.hidden = gameModeEnabled === undefined;
    gameModeAction.hidden = gameModeEnabled === true;
    gameModeActive.hidden = gameModeEnabled !== true;
    linuxInputStatus.hidden = linuxInput === undefined;
    linuxInputStatus.textContent = linuxInput === undefined ? '' : linuxInputLabels[linuxInput];
    fields.disabled = false;
  } catch (error) {
    showError('读取设置失败。', error);
  }
}

gameModeAction.addEventListener('click', () => {
  gameModeStatus.textContent = '';
  gameModeDialog.showModal();
});

gameModeDialog.addEventListener('submit', async (event) => {
  if (!tauri || event.submitter?.getAttribute('value') !== 'restart') return;
  event.preventDefault();
  fields.disabled = true;
  gameModeDialog.close();
  gameModeStatus.textContent = '正在请求 Windows 管理员权限…';
  try {
    await saving;
    await tauri.core.invoke('restart_in_game_mode');
  } catch (error) {
    gameModeStatus.textContent = typeof error === 'string' ? error : '无法重启 YIERBUBU，请重试。';
    fields.disabled = false;
    gameModeAction.focus();
  }
});

function displayMacosInput(state: MacosInputStatus | undefined): void {
  macosInputState = state;
  macosInput.hidden = state === undefined;
  if (state === undefined) return;
  const { action, detail } = macosInputLabels[state];
  macosInputAction.hidden = action === undefined;
  macosInputAction.textContent = action ?? '';
  macosInputStatus.textContent = detail;
}

async function updateMacosInput(enabled?: boolean): Promise<void> {
  if (!tauri || macosInputState === undefined) return;
  const refreshing = enabled === undefined;
  if (macosInputUpdating) {
    if (refreshing) macosInputRefreshPending = true;
    return;
  }
  macosInputUpdating = true;
  macosInputAction.disabled = true;
  try {
    if (refreshing) {
      const settings = await tauri.core.invoke<PetSettings>('get_pet_settings');
      displayMacosInput(settings.macosInput);
    } else {
      displayMacosInput(await tauri.core.invoke<MacosInputStatus>('set_macos_input', { enabled }));
      status.hidden = true;
    }
  } catch (error) {
    showError(refreshing ? '读取键鼠同步状态失败。' : '更新键鼠同步状态失败。', error);
  } finally {
    macosInputUpdating = false;
    macosInputAction.disabled = false;
    if (macosInputRefreshPending) {
      macosInputRefreshPending = false;
      void updateMacosInput();
    }
  }
}

window.addEventListener('focus', () => {
  void updateMacosInput();
});

macosInputAction.addEventListener('click', () => {
  void updateMacosInput(macosInputState !== 'running');
});

function preferenceFor(input: EventTarget | null): PreferenceChange | undefined {
  if (input === updateModeSelect && isUpdateMode(updateModeSelect.value)) {
    return { kind: 'updateMode', value: updateModeSelect.value };
  }
  if (input === deviceDirection) return { kind: 'devicesFacePet', value: deviceDirection.value === 'true' };
  if (input === keyboardLayout && isKeyboardLayout(keyboardLayout.value)) {
    return { kind: 'keyboardLayout', value: keyboardLayout.value };
  }
  if (!(input instanceof HTMLInputElement)) return;
  switch (input.name) {
    case 'character':
      return { kind: 'character', value: input.value === '布布' ? '布布' : '一二' };
    case 'alwaysOnTop':
      return { kind: 'alwaysOnTop', value: input.checked };
    case 'keyProjection':
      return { kind: 'keyProjection', value: input.checked };
    case 'overFullscreen':
      return { kind: input.name, value: input.checked };
  }
}

async function updateAutostart(enabled: boolean, gameModeRequested: boolean): Promise<void> {
  if (!tauri || autostartUpdating) {
    displayAutostart(autostartEnabled, autostartGameMode);
    return;
  }
  autostartUpdating = true;
  autostartInput.disabled = true;
  autostartGameModeInput.disabled = true;
  const mayRequestElevation =
    autostartGameMode !== undefined &&
    !currentGameMode &&
    (gameModeRequested || autostartGameMode === true);
  showAutostartStatus(mayRequestElevation ? '正在请求 Windows 管理员权限…' : '');
  try {
    const result = await tauri.core.invoke<AutostartState>('set_autostart', {
      enabled,
      gameMode: gameModeRequested,
    });
    displayAutostart(result.enabled, result.gameMode);
    showAutostartStatus('');
    status.hidden = true;
  } catch (error) {
    displayAutostart(autostartEnabled, autostartGameMode);
    showAutostartStatus(
      typeof error === 'string' ? error : '更新开机自启动失败，请重试。',
      'error',
    );
  } finally {
    autostartUpdating = false;
    autostartInput.disabled = false;
    autostartGameModeInput.disabled = false;
  }
}

autostartInput.addEventListener('change', () => {
  void updateAutostart(autostartInput.checked, false);
});

autostartGameModeInput.addEventListener('change', () => {
  void updateAutostart(true, autostartGameModeInput.checked);
});

async function savePreference(change: PreferenceChange): Promise<boolean> {
  try {
    await tauri?.core.invoke('set_pet_preference', { change });
    status.hidden = true;
    return true;
  } catch (error) {
    showError('保存设置失败。', error);
    return false;
  }
}

for (const { kind, input, output } of ranges) {
  let pending: number | undefined;
  let queued = false;
  input.addEventListener('input', () => {
    displayPercentage(input, output);
    pending = input.valueAsNumber;
    if (queued) return;
    queued = true;
    saving = saving.then(async () => {
      // 拖动快于设置更新时，跳过中间值，保留最后一次选择。
      while (pending !== undefined) {
        const value = pending;
        pending = undefined;
        await savePreference({ kind, value });
      }
      queued = false;
    });
  });
}

updateCheckAction.addEventListener('click', () => {
  void runUpdateCheck();
});

form.addEventListener('submit', (event) => event.preventDefault());
form.addEventListener('change', (event) => {
  if (event.target === restReminderEnabled || event.target === restReminderMinutes || event.target === restReminderCondition) {
    if (event.target === restReminderMinutes && !restReminderMinutes.reportValidity()) {
      restReminderMinutes.value = String(savedRestReminder.minutes);
      return;
    }
    updateRestReminderOptions();
    const revision = ++restReminderRevision;
    const value: RestReminderPreferences = {
      enabled: restReminderEnabled.checked,
      minutes: Number.isInteger(restReminderMinutes.valueAsNumber) ? restReminderMinutes.valueAsNumber : savedRestReminder.minutes,
      condition: restReminderCondition.value === 'interval' ? 'interval' : 'noFishing',
    };
    saving = saving.then(async () => {
      if (await savePreference({ kind: 'restReminder', value })) savedRestReminder = value;
      else if (revision === restReminderRevision) displayRestReminder(savedRestReminder);
    });
    return;
  }
  const change = preferenceFor(event.target);
  if (!change) return;
  saving = saving.then(async () => {
    const ok = await savePreference(change);
    if (ok && change.kind === 'updateMode' && change.value === 'auto') {
      void runUpdateCheck();
    }
  });
});

void tauri?.window.getCurrentWindow().listen<PetPreferences>('pet-preferences', ({ payload }) => {
  for (const input of form.querySelectorAll<HTMLInputElement>('input[type="radio"][name="character"]')) {
    input.checked = input.value === payload.character;
  }
}).catch(console.error);

void loadSettings();
