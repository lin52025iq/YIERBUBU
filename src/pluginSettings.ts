import { tauri } from './desktopApi';
import { registerPluginPanels } from './pluginPanels';

interface PluginVersion {
  id: string;
  name: string;
  description: string;
  version: string;
}

interface InstalledPlugin extends PluginVersion {
  availableVersion?: string | null;
  author?: string | null;
  builtin: boolean;
  installed: boolean;
  enabled: boolean;
}

type PluginAction = 'install' | 'enable' | 'disable' | 'reload' | 'update' | 'uninstall';

const actionLabels: Record<PluginAction, string> = {
  install: '安装', enable: '启用', disable: '禁用', reload: '重载素材', update: '更新', uninstall: '卸载',
};
const catalogPageSize = 50;
const builtinCharacterIds = new Set(['yierbubu.character-yier', 'yierbubu.character-bubu']);
const catalogUrl = new URL('/api/v1/plugins', 'https://pets.lin52025i.top');

function isCatalogPlugin(value: unknown): value is PluginVersion {
  if (typeof value !== 'object' || !value) return false;
  const plugin = value as Record<string, unknown>;
  return typeof plugin.id === 'string' && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(plugin.id)
    && plugin.id.length <= 72 && typeof plugin.name === 'string' && plugin.name.length <= 128
    && typeof plugin.description === 'string' && plugin.description.length <= 500
    && typeof plugin.version === 'string' && /^(0|[1-9]\d{0,9})(?:\.(0|[1-9]\d{0,9})){2}$/.test(plugin.version);
}

function actionButton(label: string, callback: () => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', callback);
  return button;
}

function row(plugin: PluginVersion, status: string) {
  const item = document.createElement('li');
  const summary = document.createElement('div');
  const name = document.createElement('strong');
  const state = document.createElement('small');
  const actions = document.createElement('div');
  summary.className = 'plugin-row-summary';
  actions.className = 'plugin-row-actions';
  name.textContent = plugin.name;
  state.textContent = status;
  summary.append(name, state);
  item.append(summary, actions);
  return { item, actions };
}

function localStatus(plugin: InstalledPlugin) {
  if (!plugin.installed) return '可安装';
  return plugin.enabled ? '已启用' : '已禁用';
}

function downloadLink(plugin: PluginVersion) {
  const link = document.createElement('a');
  // 下载地址只使用校验过的 ID 和版本，目录无法让客户端打开任意链接。
  link.href = new URL(`/api/v1/plugins/${plugin.id}/${plugin.version}/download`, catalogUrl).href;
  link.download = `${plugin.id}-${plugin.version}.yierplugin`;
  link.textContent = '下载';
  return link;
}

function showMessage(target: HTMLElement, message: string) {
  target.textContent = message;
  target.hidden = !message;
}

export async function loadPluginSettings() {
  if (!tauri) return;
  const { core } = tauri;
  const general = document.querySelector<HTMLButtonElement>('#show-general-settings')!;
  const plugins = document.querySelector<HTMLButtonElement>('#show-plugin-settings')!;
  const generalView = document.querySelector<HTMLElement>('#general-settings-view')!;
  const pluginView = document.querySelector<HTMLElement>('#plugin-settings-view')!;
  const pluginList = document.querySelector<HTMLElement>('#plugin-list-view')!;
  const detailView = document.querySelector<HTMLElement>('#plugin-detail-view')!;
  const detailTitle = document.querySelector<HTMLElement>('#plugin-detail-title')!;
  const detailDescription = document.querySelector<HTMLElement>('#plugin-detail-description')!;
  const detailMetadata = document.querySelector<HTMLElement>('#plugin-detail-metadata')!;
  const detailActions = document.querySelector<HTMLElement>('#plugin-detail-actions')!;
  const detailFeedback = document.querySelector<HTMLElement>('#plugin-detail-feedback')!;
  const back = document.querySelector<HTMLButtonElement>('#plugin-back')!;
  const installed = document.querySelector<HTMLUListElement>('#plugin-installed')!;
  const catalog = document.querySelector<HTMLUListElement>('#plugin-catalog')!;
  const feedback = document.querySelector<HTMLElement>('#plugin-feedback')!;
  const catalogFeedback = document.querySelector<HTMLElement>('#plugin-catalog-feedback')!;
  const importButton = document.querySelector<HTMLButtonElement>('#plugin-import')!;
  const fileInput = document.querySelector<HTMLInputElement>('#plugin-file')!;
  const refresh = document.querySelector<HTMLButtonElement>('#plugin-catalog-refresh')!;
  const catalogPagination = document.querySelector<HTMLElement>('#plugin-catalog-pagination')!;
  const catalogPrev = document.querySelector<HTMLButtonElement>('#plugin-catalog-prev')!;
  const catalogNext = document.querySelector<HTMLButtonElement>('#plugin-catalog-next')!;
  const shortcuts = document.querySelector<HTMLElement>('#plugin-settings-shortcuts')!;
  const panels = registerPluginPanels(document.querySelector<HTMLElement>('#plugin-settings-content')!, tauri);
  let activePanel: HTMLElement | undefined;
  const confirm = document.querySelector<HTMLDialogElement>('#plugin-uninstall-dialog')!;
  const confirmDescription = document.querySelector<HTMLElement>('#plugin-uninstall-description')!;

  let entries: InstalledPlugin[] = [];
  let busy = false;
  let pendingUninstall: InstalledPlugin | undefined;
  let catalogOffset = 0;
  let nextCatalogOffset: number | null = null;
  type Detail = { source: 'local'; id: string } | { source: 'catalog'; plugin: PluginVersion };
  let detail: Detail | undefined;
  let detailTrigger: HTMLButtonElement | undefined;
  let listScroll = 0;
  const localDetailButtons = new Map<string, HTMLButtonElement>();

  function showPluginList(restoreFocus: boolean) {
    if (!detail) return;
    const target = detail.source === 'local'
      ? localDetailButtons.get(detail.id) ?? importButton
      : detailTrigger?.isConnected ? detailTrigger : refresh;
    detail = undefined;
    detailTrigger = undefined;
    detailView.hidden = true;
    showSettingsPanel();
    pluginList.hidden = false;
    if (restoreFocus) {
      // 插件操作会重绘列表，按 ID 找回新一行上的入口。
      target?.focus({ preventScroll: true });
      window.scrollTo(0, listScroll);
    }
  }

  function openDetail(next: Detail, trigger: HTMLButtonElement) {
    detail = next;
    detailTrigger = trigger;
    listScroll = window.scrollY;
    pluginList.hidden = true;
    detailView.hidden = false;
    showMessage(detailFeedback, '');
    renderDetail();
    window.scrollTo(0, 0);
    back.focus({ preventScroll: true });
  }

  function showPanel(showPlugins: boolean) {
    general.setAttribute('aria-pressed', String(!showPlugins));
    plugins.setAttribute('aria-pressed', String(showPlugins));
    generalView.hidden = showPlugins;
    pluginView.hidden = !showPlugins;
    if (!showPlugins) showPluginList(false);
  }

  async function update(task: () => Promise<InstalledPlugin[]>, message: string) {
    if (busy) return;
    busy = true;
    const focused = document.activeElement instanceof HTMLButtonElement
      ? document.activeElement : null;
    const focusedAction = focused?.dataset.pluginAction;
    importButton.disabled = true;
    for (const button of pluginView.querySelectorAll<HTMLButtonElement>('button[data-plugin-action]')) {
      button.disabled = true;
    }
    showMessage(feedback, '');
    showMessage(detailFeedback, '');
    try {
      entries = await task();
    } catch (error) {
      message = typeof error === 'string' ? error : '插件操作失败。';
    } finally {
      busy = false;
      importButton.disabled = false;
      render();
      showMessage(detail ? detailFeedback : feedback, message);
      if (focusedAction && !pluginView.hidden && document.activeElement === document.body) {
        const section = detail ? detailActions : installed;
        const replacement = [...section.querySelectorAll<HTMLButtonElement>('button[data-plugin-action]')]
          .find(button => button.dataset.pluginAction === focusedAction);
        (replacement ?? (detail ? back : importButton)).focus({ preventScroll: true });
      }
    }
  }

  function labelFor(plugin: InstalledPlugin, action: PluginAction) {
    return action === 'reload' ? panels.get(plugin.id)?.reloadLabel ?? actionLabels[action] : actionLabels[action];
  }

  function showSettingsPanel(id?: string) {
    const next = id ? panels.get(id)?.panel : undefined;
    if (activePanel === next) return;
    if (activePanel) activePanel.hidden = true;
    activePanel = next;
    if (next) {
      next.hidden = false;
      // 保留已经挂载的面板和用户草稿，只有重新进入时才通知预览刷新。
      next.dispatchEvent(new Event('plugin-settings-open'));
    }
  }

  function change(plugin: InstalledPlugin, action: PluginAction) {
    return update(
      () => core.invoke<InstalledPlugin[]>('change_plugin', { id: plugin.id, action }),
      `已${labelFor(plugin, action)}「${plugin.name}」。`,
    );
  }

  function localAction(plugin: InstalledPlugin, action: PluginAction) {
    const label = labelFor(plugin, action);
    const button = actionButton(label, () => {
      if (busy) return;
      if (action !== 'uninstall') {
        void change(plugin, action);
        return;
      }
      pendingUninstall = plugin;
      confirm.returnValue = '';
      confirmDescription.textContent = `卸载「${plugin.name}」？已保存的插件设置将保留。`;
      confirm.showModal();
    });
    button.disabled = busy;
    const key = action === 'enable' || action === 'disable' ? 'toggle' : action;
    button.dataset.pluginAction = `${plugin.id}:${key}`;
    button.setAttribute('aria-label', `${label}「${plugin.name}」`);
    return button;
  }

  function detailButton(plugin: PluginVersion, next: Detail) {
    const button = actionButton('详情', () => openDetail(next, button));
    button.setAttribute('aria-label', `查看「${plugin.name}」详情`);
    button.setAttribute('aria-controls', detailView.id);
    return button;
  }

  function renderDetail() {
    if (!detail) return;
    const selected = detail;
    const local = selected.source === 'local' ? entries.find(plugin => plugin.id === selected.id) : undefined;
    const plugin = selected.source === 'catalog' ? selected.plugin : local;
    if (!plugin) {
      showPluginList(!pluginView.hidden);
      return;
    }
    detailTitle.textContent = plugin.name;
    showMessage(detailDescription, plugin.description);
    const metadata = [
      ['版本', plugin.version],
      ['状态', local ? localStatus(local) : '可下载'],
      ['插件 ID', plugin.id],
      ['来源', local ? (local.builtin ? '内置' : '本地安装包') : '在线目录'],
    ];
    if (local?.author) metadata.push(['作者', local.author]);
    if (local?.availableVersion) metadata.push(['可用更新', local.availableVersion]);
    detailMetadata.replaceChildren();
    for (const [label, value] of metadata) {
      const term = document.createElement('dt');
      const definition = document.createElement('dd');
      term.textContent = label;
      definition.textContent = value;
      detailMetadata.append(term, definition);
    }
    detailActions.replaceChildren();
    if (!local) {
      detailActions.append(downloadLink(plugin));
    } else if (!local.installed) {
      detailActions.append(localAction(local, 'install'));
    } else {
      detailActions.append(localAction(local, local.enabled ? 'disable' : 'enable'));
      if (local.availableVersion) detailActions.append(localAction(local, 'update'));
      if (local.enabled) detailActions.append(localAction(local, 'reload'));
      detailActions.append(localAction(local, 'uninstall'));
    }
    showSettingsPanel(local?.installed && local.enabled ? local.id : undefined);
  }

  function render() {
    localDetailButtons.clear();
    installed.replaceChildren();
    for (const plugin of entries) {
      const { item, actions } = row(plugin, localStatus(plugin));
      const button = detailButton(plugin, { source: 'local', id: plugin.id });
      localDetailButtons.set(plugin.id, button);
      actions.append(button, localAction(plugin, plugin.installed ? (plugin.enabled ? 'disable' : 'enable') : 'install'));
      installed.append(item);
    }
    shortcuts.replaceChildren();
    for (const plugin of entries) {
      if (!panels.get(plugin.id)?.settingsShortcut) continue;
      const section = document.createElement('section');
      section.className = 'plugin-list-header';
      const heading = document.createElement('h2');
      heading.textContent = plugin.name;
      const button = actionButton('打开插件', () => {
        showPanel(true);
        localDetailButtons.get(plugin.id)?.click();
      });
      button.setAttribute('aria-controls', detailView.id);
      section.append(heading, button);
      shortcuts.append(section);
    }
    renderDetail();
  }

  general.addEventListener('click', () => showPanel(false));
  plugins.addEventListener('click', () => showPanel(true));
  back.addEventListener('click', () => showPluginList(true));
  confirm.addEventListener('close', () => {
    if (confirm.returnValue === 'uninstall' && pendingUninstall) void change(pendingUninstall, 'uninstall');
    pendingUninstall = undefined;
  });
  importButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (!file.name.endsWith('.yierplugin') || file.size > 8 * 1024 * 1024) {
      showMessage(feedback, '请选择 8 MB 以内的 .yierplugin 安装包。');
      return;
    }
    void update(async () => core.invoke<InstalledPlugin[]>('install_plugin_file', { contents: await file.text() }), '已安装插件。');
  });

  async function loadCatalog(offset: number) {
    refresh.disabled = catalogPrev.disabled = catalogNext.disabled = true;
    showMessage(catalogFeedback, '正在读取插件目录…');
    try {
      const url = new URL(catalogUrl);
      url.searchParams.set('offset', String(offset));
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json();
      const next = data?.nextOffset ?? null;
      if (data?.schemaVersion !== 1 || !Array.isArray(data.plugins) || data.plugins.length > 200
        || !data.plugins.every(isCatalogPlugin)
        || (next !== null && (!Number.isSafeInteger(next) || next !== offset + catalogPageSize))) {
        throw new Error('目录格式无效');
      }
      // 兼容仍在运行的旧目录，隐藏曾发布的内置角色包。
      const plugins: PluginVersion[] = data.plugins.filter((plugin: PluginVersion) => !builtinCharacterIds.has(plugin.id));
      catalog.replaceChildren(...plugins.map(plugin => {
        const { item, actions } = row(plugin, '可下载');
        actions.append(detailButton(plugin, { source: 'catalog', plugin }), downloadLink(plugin));
        return item;
      }));
      catalogOffset = offset;
      nextCatalogOffset = next;
      catalogPagination.hidden = offset === 0 && next === null;
      showMessage(catalogFeedback, plugins.length ? '' : '此页暂无插件。');
    } catch {
      showMessage(catalogFeedback, '在线目录暂不可用。');
    } finally {
      refresh.disabled = false;
      catalogPrev.disabled = catalogOffset === 0;
      catalogNext.disabled = nextCatalogOffset === null;
    }
  }

  refresh.addEventListener('click', () => void loadCatalog(0));
  catalogPrev.addEventListener('click', () => void loadCatalog(Math.max(0, catalogOffset - catalogPageSize)));
  catalogNext.addEventListener('click', () => {
    if (nextCatalogOffset !== null) void loadCatalog(nextCatalogOffset);
  });

  await update(() => core.invoke<InstalledPlugin[]>('list_plugins'), '');
}
