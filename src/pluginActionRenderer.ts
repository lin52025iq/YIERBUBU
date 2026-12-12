import { createActionPresenter } from '../plugins/builtin/interactions/src/presenter';
import {
  bearToScene, characterPalette, collar, drawBearScene, drawSceneChair, drawWorkstation,
  ink, outlineWidth, sideHead, smile, type Workstation,
} from './bearScene';
import { keyboardCenterX } from './keyboard';

export const actionPresenter = createActionPresenter<Workstation>({
  bearToScene, characterPalette, collar, drawSceneChair, drawWorkstation,
  ink, outlineWidth, sideHead, smile, keyboardCenterX,
  drawRestingAvatar: (ctx, workstation, character, chair) =>
    drawBearScene(ctx, null, null, workstation, character, 'left', { x: 0, y: 0, amount: 0 },
      null, chair, 1, null, true),
});
