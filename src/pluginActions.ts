/// <reference types="vite/client" />

import type { ActionDefinition, ActionPack, Character } from '@yierbubu/plugin-sdk';
import { idleDescriptions, shortIdleActions } from '../plugins/builtin/interactions/src/behavior';
import builtinActions from '../plugins/builtin/interactions/actions.json';

const files = import.meta.glob<ActionDefinition>('../plugins/builtin/interactions/actions/*.json', {
  eager: true, import: 'default',
});
const items = Object.values(files).sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.id.localeCompare(b.id));
export const builtinActionPack: ActionPack = { ...builtinActions, schemaVersion: 2, items };

export function actionRenderer(action: ActionDefinition) {
  return action.motion?.renderer ?? action.animation;
}

export function supportsAction(action: ActionDefinition, character: Character) {
  if (action.characters && !action.characters.includes(character)) return false;
  const renderer = actionRenderer(action);
  const animation = renderer ? shortIdleActions[renderer] : undefined;
  return !animation || !('ready' in animation) || typeof animation.ready !== 'function' || animation.ready(character);
}

export function actionDuration(action: ActionDefinition) {
  const renderer = actionRenderer(action);
  return action.durationMs ?? (renderer ? shortIdleActions[renderer].durationMs : 0);
}

export function actionStatus(action: ActionDefinition) {
  const renderer = actionRenderer(action);
  return action.statusText ?? (renderer ? idleDescriptions[renderer] : action.label);
}

export function chooseIdleAction(actions: ActionDefinition[], character: Character) {
  const weightFor = (action: ActionDefinition) => {
    const renderer = actionRenderer(action);
    return action.idleWeight ?? (renderer ? shortIdleActions[renderer].weight : 0);
  };
  const available = actions.filter(action => supportsAction(action, character) && weightFor(action) > 0);
  let draw = Math.random() * available.reduce((sum, action) => sum + weightFor(action), 0);
  for (const action of available) {
    draw -= weightFor(action);
    if (draw < 0) return action;
  }
  return available.at(-1);
}

export function createActionImage(
  readImage: (id: string) => Promise<ArrayBuffer>,
  redraw: () => void,
) {
  let current: { id: string; bitmap?: ImageBitmap } | undefined;

  function invalidate() {
    current?.bitmap?.close();
    current = undefined;
  }

  return {
    invalidate,
    prepare(action?: ActionDefinition & { commandId?: string }) {
      const id = action?.overlay?.image ? action.commandId : undefined;
      if (current?.id === id) return;
      invalidate();
      if (!id) return;
      const request: { id: string; bitmap?: ImageBitmap } = { id };
      current = request;
      void readImage(id).then(bytes => createImageBitmap(new Blob([bytes], { type: 'image/png' }))).then(bitmap => {
        // 解码完成前可能已经切换动作或重载插件，旧素材不能覆盖新状态。
        if (current !== request) {
          bitmap.close();
          return;
        }
        request.bitmap = bitmap;
        redraw();
      }).catch(console.error);
    },
    get bitmap() { return current?.bitmap; },
  };
}
