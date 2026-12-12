import {
  characterNames, defaultPillowPlacement, type AppearanceSettings, type CharacterId, type PillowPlacement, type PillowSettings,
} from '@yierbubu/plugin-sdk';

export interface PillowPanelServices {
  read(): Promise<AppearanceSettings>;
  save(character: CharacterId, pillow: PillowSettings): Promise<AppearanceSettings>;
  loadProps(): Promise<void>;
  hasPillow(character: CharacterId): boolean;
  draw(ctx: CanvasRenderingContext2D, character: CharacterId, pillow: PillowSettings): void;
  onPropsChanged(handler: () => void): Promise<() => void>;
}

export async function loadPillowSettings(panel: HTMLElement, services: PillowPanelServices) {
  const controls = panel.querySelector<HTMLFieldSetElement>('#pillow-controls')!;
  const select = panel.querySelector<HTMLSelectElement>('#pillow-character')!;
  const enabled = panel.querySelector<HTMLInputElement>('#pillow-enabled')!;
  const reset = panel.querySelector<HTMLButtonElement>('#pillow-reset')!;
  const save = panel.querySelector<HTMLButtonElement>('#pillow-save')!;
  const feedback = panel.querySelector<HTMLParagraphElement>('#pillow-feedback')!;
  const canvas = panel.querySelector<HTMLCanvasElement>('#pillow-preview')!;
  const ctx = canvas.getContext('2d');
  const inputs = (['dx', 'dy', 'scale', 'rotationDeg'] as const).map((key) => ({
    key, field: panel.querySelector<HTMLInputElement>(`#pillow-${key}`)!,
  }));
  let saved: AppearanceSettings;
  // 切换预览角色时保留各自的未保存微调，保存仅提交当前角色。
  const drafts = new Map<CharacterId, PillowSettings>();
  const selected = () => select.value === 'bubu' ? 'bubu' : 'yier';

  function showFeedback(message: string) {
    feedback.textContent = message;
    feedback.hidden = message === '';
  }

  function renderPreview() {
    const id = selected();
    const pillow = drafts.get(id) ?? saved.pillows[id];
    const configured = services.hasPillow(id);
    enabled.disabled = reset.disabled = !configured;
    for (const { field } of inputs) field.disabled = !configured;
    save.disabled = !configured || !drafts.has(id)
      || inputs.some(({ field }) => !field.validity.valid || !Number.isFinite(field.valueAsNumber));
    if (!configured) showFeedback('此角色当前没有可用的枕头。');
    if (!ctx) return;
    canvas.setAttribute('aria-label', `${characterNames[id]}打盹，枕头${configured && pillow.enabled ? '已启用' : '未启用'}`);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    services.draw(ctx, id, pillow);
  }

  function showDraft() {
    const id = selected();
    const pillow = drafts.get(id) ?? saved.pillows[id];
    enabled.checked = pillow.enabled;
    const placement = pillow.placement ?? defaultPillowPlacement;
    for (const { key, field } of inputs) field.value = String(placement[key]);
    renderPreview();
  }

  function updateDraft() {
    showFeedback('');
    const id = selected();
    const previous = drafts.get(id) ?? saved.pillows[id];
    let placement = previous.placement;
    if (inputs.every(({ field }) => field.validity.valid && Number.isFinite(field.valueAsNumber))) {
      const next: PillowPlacement = { ...defaultPillowPlacement };
      for (const { key, field } of inputs) next[key] = field.valueAsNumber;
      placement = inputs.every(({ key }) => next[key] === defaultPillowPlacement[key]) ? null : next;
    }
    const value = { enabled: enabled.checked, placement };
    if (JSON.stringify(value) === JSON.stringify(saved.pillows[id])) drafts.delete(id);
    else drafts.set(id, value);
    renderPreview();
  }

  try {
    saved = await services.read();
  } catch {
    showFeedback('无法读取枕头设置。');
    return;
  }

  let revision = 0;
  async function refreshPreview() {
    const requested = ++revision;
    controls.disabled = true;
    showFeedback('正在加载枕头预览…');
    try {
      await services.loadProps();
      if (requested !== revision || panel.hidden) return;
      showFeedback('');
      showDraft();
    } catch {
      if (requested === revision) showFeedback('无法读取插件道具。');
    } finally {
      if (requested === revision) controls.disabled = false;
    }
  }

  panel.addEventListener('plugin-settings-open', () => void refreshPreview());
  await services.onPropsChanged(() => {
    revision++;
    if (!panel.hidden) void refreshPreview();
  }).catch(console.error);
  // 设置页初始化可能慢于点开详情，补一次已打开的预览。
  if (!panel.hidden && revision === 0) void refreshPreview();
  select.addEventListener('change', () => {
    showFeedback('');
    showDraft();
  });
  controls.addEventListener('input', (event) => {
    if (event.target === enabled || inputs.some(({ field }) => event.target === field)) updateDraft();
  });
  reset.addEventListener('click', () => {
    for (const { key, field } of inputs) field.value = String(defaultPillowPlacement[key]);
    updateDraft();
  });
  save.addEventListener('click', async () => {
    const character = selected();
    const pillow = drafts.get(character);
    if (!pillow || save.disabled) return;
    controls.disabled = true;
    try {
      saved = await services.save(character, pillow);
      drafts.delete(character);
      showDraft();
      showFeedback('枕头设置已保存。');
    } catch (error) {
      showFeedback(typeof error === 'string' ? error : '保存枕头设置失败。');
    } finally {
      controls.disabled = false;
    }
  });
}
