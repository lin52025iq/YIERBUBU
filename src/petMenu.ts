import './petMenu.css';
import type { ActionCategory, Character, InstalledAction } from '@yierbubu/plugin-sdk';
import { tauri, type PetPreferences } from './desktopApi';

interface PetMenuState {
  paused: boolean;
  character: Character;
  nextCharacterName: string | null;
  expandLeft?: boolean;
  actions: InstalledAction[];
}

type MenuActionPayload = string | { pluginAction: string };
type CategoryId = ActionCategory;

const stage = document.querySelector<HTMLDivElement>('#menu-stage')!;
const rootMenu = document.querySelector<HTMLDivElement>('#menu-root')!;
const interactTrigger = document.querySelector<HTMLButtonElement>('#interact-trigger')!;
const interactMenu = document.querySelector<HTMLDivElement>('#submenu-interact')!;
const categoryList = interactMenu.querySelector<HTMLElement>('.menu-scroll')!;
const switchCharacter = document.querySelector<HTMLButtonElement>('#switch-character')!;
const pause = document.querySelector<HTMLButtonElement>('#pause')!;

let categoryTriggers: HTMLButtonElement[] = [];
const categoryPanels = new Map<CategoryId, HTMLDivElement>();

const stageMargin = 5;
const panelHeaderOffset = 5;
const closeDelayMs = 140;
const switchCategoryDelayMs = 90;

let expandLeft = false;
let activeCategory: CategoryId | null = null;
let closeTimer: number | undefined;
let switchTimer: number | undefined;

function clearTimers() {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
}

function menuItems(panel: HTMLElement): HTMLButtonElement[] {
  return [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
}

function positionPanel(panel: HTMLDivElement, trigger: HTMLButtonElement) {
  const stageRect = stage.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const panelHeight = panel.offsetHeight;
  const maxTop = Math.max(stageMargin, stageRect.height - stageMargin - panelHeight);
  const desiredTop = triggerRect.top - stageRect.top - panelHeaderOffset;
  const top = Math.min(maxTop, Math.max(stageMargin, desiredTop));
  panel.style.top = `${Math.round(top)}px`;
}

function closeCategoryMenu() {
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
  activeCategory = null;
  for (const trigger of categoryTriggers) {
    trigger.setAttribute('aria-expanded', 'false');
  }
  for (const panel of categoryPanels.values()) {
    panel.hidden = true;
  }
}

function closeSubmenus() {
  clearTimers();
  closeCategoryMenu();
  interactMenu.hidden = true;
  interactTrigger.setAttribute('aria-expanded', 'false');
}

function openInteractMenu() {
  clearTimers();
  if (interactMenu.hidden) {
    interactMenu.hidden = false;
    interactTrigger.setAttribute('aria-expanded', 'true');
    positionPanel(interactMenu, interactTrigger);
  }
}

function openCategoryMenu(category: CategoryId) {
  openInteractMenu();
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
  if (activeCategory === category) return;
  closeCategoryMenu();
  const trigger = categoryTriggers.find(item => item.dataset.category === category);
  const panel = categoryPanels.get(category);
  if (!trigger || !panel) return;
  activeCategory = category;
  trigger.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
  positionPanel(panel, trigger);
}

function scheduleCloseSubmenus() {
  if (interactMenu.hidden) return;
  window.clearTimeout(closeTimer);
  closeTimer = window.setTimeout(closeSubmenus, closeDelayMs);
}

function scheduleCategorySwitch(category: CategoryId) {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
  if (!activeCategory) {
    openCategoryMenu(category);
    return;
  }
  if (activeCategory === category) {
    window.clearTimeout(switchTimer);
    switchTimer = undefined;
    return;
  }
  window.clearTimeout(switchTimer);
  switchTimer = window.setTimeout(() => {
    switchTimer = undefined;
    openCategoryMenu(category);
  }, switchCategoryDelayMs);
}

function applyCharacter(character: Character, nextCharacterName: string | null) {
  document.documentElement.dataset.character = character;
  switchCharacter.textContent = nextCharacterName ? `让${nextCharacterName}交班` : '切换角色';
  switchCharacter.disabled = nextCharacterName === null;
}

function applyActions(actions: InstalledAction[]) {
  closeSubmenus();
  for (const panel of categoryPanels.values()) panel.remove();
  categoryPanels.clear();
  categoryTriggers = [];
  categoryList.replaceChildren();
  const groups = new Map<string, InstalledAction[]>();
  for (const action of actions) {
    const key = `${action.pluginId}/${action.category}`;
    const items = groups.get(key) ?? [];
    items.push(action);
    groups.set(key, items);
  }
  for (const [key, items] of groups) {
    const label = items[0].groupLabel;
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'has-submenu';
    trigger.dataset.category = key;
    trigger.setAttribute('role', 'menuitem');
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    const name = document.createElement('span');
    name.textContent = label;
    const arrow = document.createElement('span');
    arrow.className = 'submenu-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '▸';
    trigger.append(name, arrow);

    const panel = document.createElement('div');
    panel.className = 'menu-panel menu-level-3';
    panel.dataset.categoryPanel = key;
    panel.hidden = true;
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', label);
    panel.addEventListener('pointerenter', clearTimers);
    const itemList = document.createElement('div');
    itemList.className = 'menu-scroll';
    panel.append(itemList);
    for (const action of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.textContent = action.label;
      button.addEventListener('click', () => dismiss({ pluginAction: action.commandId }));
      itemList.append(button);
    }
    trigger.addEventListener('pointerenter', () => scheduleCategorySwitch(key));
    trigger.addEventListener('click', event => {
      openCategoryMenu(key);
      if (event.detail === 0) menuItems(panel)[0]?.focus();
    });
    categoryTriggers.push(trigger);
    categoryPanels.set(key, panel);
    categoryList.append(trigger);
    stage.append(panel);
  }
  interactTrigger.hidden = actions.length === 0;
}

function applyExpand(left: boolean) {
  expandLeft = left;
  document.documentElement.dataset.expand = left ? 'left' : 'right';
}

let closing = false;
let refreshRevision = 0;
if (tauri) stage.style.visibility = 'hidden';

async function refresh() {
  if (!tauri) return;
  const revision = ++refreshRevision;
  try {
    const { paused, character, nextCharacterName, expandLeft: left, actions } = await tauri.core.invoke<PetMenuState>('pet_menu_state');
    if (revision !== refreshRevision) return;
    applyCharacter(character, nextCharacterName);
    applyActions(actions);
    if (left !== undefined) applyExpand(left);
    pause.textContent = paused ? '恢复键鼠响应' : '暂停键鼠响应';
    pause.dataset.action = paused ? 'resume' : 'pause';
  } finally {
    if (revision === refreshRevision) stage.style.visibility = '';
  }
}

function opened() {
  closing = false;
  closeSubmenus();
  menuItems(rootMenu)[0]?.focus({ preventScroll: true });
  void refresh().catch(console.error);
}

function dismiss(action?: MenuActionPayload) {
  if (closing) return;
  closing = true;
  closeSubmenus();
  void tauri?.core.invoke('close_pet_menu', { action: action ?? null }).catch(console.error);
}

for (const item of rootMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')) {
  if (item === interactTrigger) {
    item.addEventListener('pointerenter', () => openInteractMenu());
    item.addEventListener('click', event => {
      openInteractMenu();
      if (event.detail === 0) menuItems(interactMenu)[0]?.focus();
    });
  } else {
    item.addEventListener('pointerenter', () => scheduleCloseSubmenus());
    item.addEventListener('click', () => dismiss(item.dataset.action));
  }
}

interactMenu.addEventListener('pointerenter', () => {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
});

document.addEventListener('pointerdown', event => {
  if (!(event.target instanceof Element) || !event.target.closest('[role="menu"]')) {
    dismiss();
  }
});

document.addEventListener('keydown', event => {
  const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  const activePanel = active?.closest<HTMLDivElement>('[role="menu"]') ?? rootMenu;
  const panelItems = menuItems(activePanel);
  const current = active ? panelItems.indexOf(active) : -1;
  const openKey = expandLeft ? 'ArrowLeft' : 'ArrowRight';
  const closeKey = expandLeft ? 'ArrowRight' : 'ArrowLeft';

  switch (event.key) {
    case 'Tab':
      event.preventDefault();
      dismiss();
      return;
    case 'Escape':
      event.preventDefault();
      if (activePanel.dataset.categoryPanel) {
        const trigger = categoryTriggers.find(item => item.dataset.category === activeCategory);
        closeCategoryMenu();
        trigger?.focus();
      } else if (activePanel === interactMenu) {
        closeSubmenus();
        interactTrigger.focus();
      } else {
        dismiss();
      }
      return;
    case openKey:
      if (active === interactTrigger) {
        event.preventDefault();
        openInteractMenu();
        menuItems(interactMenu)[0]?.focus();
        return;
      }
      if (active?.dataset.category) {
        const category = active.dataset.category as CategoryId;
        event.preventDefault();
        openCategoryMenu(category);
        const panel = categoryPanels.get(category);
        if (panel) menuItems(panel)[0]?.focus();
        return;
      }
      return;
    case closeKey:
      if (activePanel.dataset.categoryPanel) {
        const trigger = categoryTriggers.find(item => item.dataset.category === activeCategory);
        event.preventDefault();
        closeCategoryMenu();
        trigger?.focus();
        return;
      }
      if (activePanel === interactMenu) {
        event.preventDefault();
        closeSubmenus();
        interactTrigger.focus();
        return;
      }
      return;
    case 'Home':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[0].focus();
      return;
    case 'End':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[panelItems.length - 1].focus();
      return;
    case 'ArrowDown':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[(current + 1) % panelItems.length].focus();
      return;
    case 'ArrowUp':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[(current - 1 + panelItems.length) % panelItems.length].focus();
      return;
    default:
      return;
  }
});

document.addEventListener('contextmenu', event => {
  event.preventDefault();
  if (!(event.target instanceof Element) || !event.target.closest('[role="menu"]')) {
    dismiss();
  }
});

const currentWindow = tauri?.window.getCurrentWindow();
void currentWindow?.listen('pet-character-selection', () => refresh()).catch(console.error);
void currentWindow?.listen('pet-plugins', () => refresh()).catch(console.error);
void currentWindow?.listen<boolean>('pet-menu-layout', ({ payload }) => {
  applyExpand(payload);
}).catch(console.error);

window.addEventListener('focus', opened);
window.addEventListener('blur', closeSubmenus);
if (document.hasFocus()) opened();
else void refresh().catch(console.error);
