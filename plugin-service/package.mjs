export const maxPackageBytes = 8 * 1024 * 1024;
const maxAssetBytes = 1024 * 1024;
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

export const isPluginId = value => typeof value === 'string' && value.length <= 72
  && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(value);

export function versionParts(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,9})(?:\.(0|[1-9]\d{0,9})){2}$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(part => part <= 0xffffffff) ? parts : null;
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const lengthIn = (value, min, max) => typeof value === 'string' && value.isWellFormed()
  && [...value].length >= min && [...value].length <= max;
const integerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const hexColor = value => typeof value === 'string' && /^#(?:[a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i.test(value);

function relativeFile(name) {
  return lengthIn(name, 1, 160) && !/[\\:<>"|?*\x00-\x1f\x7f]/.test(name)
    && name.split('/').every(part => part && !/[. ]$/.test(part)
      && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part));
}

function readObject(bytes, message) {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
    if (object(value)) return value;
  } catch {
    // 无效 UTF-8 和 JSON 统一拒绝，避免客户端和服务端解读成不同的包。
  }
  throw new Error(message);
}

function validCharacterAppearance(appearance) {
  const rgb = value => typeof value === 'string' && value.length === 7 && hexColor(value);
  const outline = path => Array.isArray(path) && path.length === 9
    && path.every((segment, index) => Array.isArray(segment) && segment.length === (index === 0 ? 2 : 6)
      && segment.every(value => Number.isFinite(value) && value >= 0 && value <= 240))
    && path[0][0] === path[8][4] && path[0][1] === path[8][5];
  // 与桌面端使用相同的轮廓拓扑，保证脸颊变形与命中区域可复用。
  return fields(appearance, ['palette', 'sideHead', 'frontHead'])
    && fields(appearance.palette, ['fur', 'blush'])
    && rgb(appearance.palette.fur) && rgb(appearance.palette.blush)
    && outline(appearance.sideHead) && outline(appearance.frontHead);
}

function validPlacement(placement) {
  return fields(placement, ['dx', 'dy', 'scale', 'rotationDeg'])
    && integerIn(placement.dx, -80, 80) && integerIn(placement.dy, -60, 60)
    && integerIn(placement.scale, 50, 150) && integerIn(placement.rotationDeg, -45, 45);
}

function validImage(image, assets) {
  if (!fields(image, ['src', 'width', 'height']) || !relativeFile(image.src) || !image.src.endsWith('.png')
    || !integerIn(image.width, 1, 600) || !integerIn(image.height, 1, 500)) return false;
  const bytes = assets.get(image.src);
  return bytes && bytes.length >= 33 && bytes.subarray(0, 16).equals(pngHeader)
    && integerIn(bytes.readUInt32BE(16), 1, 2048) && integerIn(bytes.readUInt32BE(20), 1, 2048);
}

function validVector(path) {
  return fields(path, ['d', 'fill', 'stroke', 'strokeWidth'])
    && typeof path.d === 'string' && Buffer.byteLength(path.d) >= 1 && Buffer.byteLength(path.d) <= 4096
    && (hexColor(path.fill) || hexColor(path.stroke))
    && (path.fill == null || hexColor(path.fill))
    && (path.stroke == null || hexColor(path.stroke))
    && (path.strokeWidth == null || integerIn(path.strokeWidth, 1, 16));
}

function validProp(prop, assets) {
  if (!fields(prop, ['id', 'when', 'anchor', 'layer', 'characters', 'paths', 'image'])
    || !lengthIn(prop.id, 1, 48) || !/^[a-z0-9-]+$/.test(prop.id)
    || prop.when !== 'sleeping' || prop.anchor !== 'sleep_spot'
    || !['behindWorkstation', 'overWorkstation'].includes(prop.layer)
    || !object(prop.characters)
    || Object.keys(prop.characters).some(key => key !== 'bubu' && key !== 'yier')) return false;
  const placements = Object.values(prop.characters).filter(value => value !== null);
  if (!placements.length || !placements.every(validPlacement)) return false;
  const paths = Object.hasOwn(prop, 'paths') ? prop.paths : [];
  if (!Array.isArray(paths)) return false;
  return prop.image == null
    ? paths.length >= 1 && paths.length <= 8 && paths.every(validVector)
    : paths.length === 0 && validImage(prop.image, assets);
}

function validActionPack(pack, assets, entryName) {
  const id = value => typeof value === 'string' && /^[a-z0-9-]{1,48}$/.test(value);
  const label = value => typeof value === 'string' && lengthIn(value.trim(), 1, 32)
    && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
  const animations = ['noodle', 'drumstick', 'tea', 'boba', 'cheekRub', 'stretch', 'whistle', 'makeup', 'nosePick'];
  const supported = (animation, character) => character === '一二' ? animation !== 'nosePick'
    : character === '布布' && animation !== 'makeup';
  const schema = pack.schemaVersion;
  if (!fields(pack, ['schemaVersion', 'groups', 'items']) || ![1, 2].includes(schema)
    || !Array.isArray(pack.groups) || !integerIn(pack.groups.length, 1, 8)
    || !pack.groups.every(group => fields(group, ['id', 'label']) && id(group.id) && label(group.label))) return false;

  let items = pack.items;
  if (schema === 2) {
    if (items !== undefined && (!Array.isArray(items) || items.length !== 0)) return false;
    const prefix = entryName.slice(0, entryName.lastIndexOf('/') + 1) + 'actions/';
    // 与本机安装器使用同一目录范围和文件名约定。
    items = [];
    for (const [name, bytes] of assets) {
      if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
      const stem = name.slice(prefix.length, -5);
      if (stem.includes('/')) continue;
      if (!id(stem) || bytes.length > 64 * 1024) return false;
      const item = readObject(bytes, '无法读取动作文件。');
      if (item.id !== stem) return false;
      items.push(item);
    }
  }
  if (!Array.isArray(items) || !integerIn(items.length, 1, 32)) return false;

  const positions = ['headX', 'headY', 'bodyX', 'bodyY'];
  const rotations = ['headRotation', 'bodyRotation'];
  const pawX = ['leftPawX', 'rightPawX'];
  const pawY = ['leftPawY', 'rightPawY'];
  const normalized = ['leftPawReach', 'rightPawReach', 'eyeOpen', 'eyesOpacity', 'mouthOpacity', 'headOpacity', 'bodyOpacity'];
  const easing = value => value == null || ['smooth', 'linear', 'step'].includes(value);
  const facing = value => value == null || ['left', 'center', 'right'].includes(value);
  const trackBounds = new Map([
    ...positions.map(key => [key, [-24, 24]]), ...rotations.map(key => [key, [-30, 30]]),
    ...pawX.map(key => [key, [0, 600]]), ...pawY.map(key => [key, [0, 500]]),
    ...normalized.map(key => [key, [0, 1]]),
  ]);
  function validTrack(points, duration, min, max) {
    return Array.isArray(points) && integerIn(points.length, 1, 64)
      && points.every((point, index) => Array.isArray(point) && integerIn(point.length, 2, 3)
        && integerIn(point[0], 0, duration) && (index === 0 || points[index - 1][0] < point[0])
        && Number.isFinite(point[1]) && point[1] >= min && point[1] <= max && easing(point[2]));
  }
  function validTracks(tracks, duration) {
    return object(tracks) && Object.keys(tracks).length > 0 && Object.entries(tracks).every(([key, points]) => {
      const range = trackBounds.get(key);
      return range && validTrack(points, duration, ...range);
    });
  }
  function validMotion(motion, duration) {
    if (!fields(motion, ['renderer', 'tracks', 'bubu', 'loop']) || !animations.includes(motion.renderer)) return false;
    const loop = motion.loop;
    if (loop != null && (!fields(loop, ['startMs', 'durationMs']) || !integerIn(loop.startMs, 0, duration)
      || !integerIn(loop.durationMs, 16, duration - loop.startMs))) return false;
    const limit = loop == null ? duration : loop.startMs + loop.durationMs;
    function motionTracks(tracks) {
      return object(tracks) && integerIn(Object.keys(tracks).length, 1, 64)
        && Object.entries(tracks).every(([name, track]) => /^[A-Za-z][A-Za-z0-9]{0,39}(\.[A-Za-z][A-Za-z0-9]{0,39})?$/.test(name)
          && !name.split('.').some(part => part === 'constructor' || part === 'prototype')
          && Array.isArray(track) && integerIn(track.length, 1, 2048) && track[0]?.[0] === 0
          && track.every((point, index) => Array.isArray(point) && integerIn(point.length, 2, 3)
            && integerIn(point[0], 0, limit) && (index === 0 || track[index - 1][0] < point[0])
            && (point[1] === null || typeof point[1] === 'boolean'
              || (typeof point[1] === 'string' && /^[A-Za-z0-9]{1,32}$/.test(point[1]))
              || (Number.isFinite(point[1]) && Math.abs(point[1]) <= 30000))
            && easing(point[2])));
    }
    return motionTracks(motion.tracks) && (motion.bubu == null
      || (motionTracks(motion.bubu) && Object.keys(motion.bubu).every(key => Object.hasOwn(motion.tracks, key))));
  }
  const inRange = (item, keys, min, max) => keys.every(key => item[key] == null
    || (Number.isFinite(item[key]) && item[key] >= min && item[key] <= max));
  const vectorPath = value => typeof value === 'string' && value.length <= 1024
    && /^[\x09-\x0d ]*[Mm]/.test(value) && /^[0-9MmZzLlHhVvCcSsQqTtAa,+.\-\x09-\x0d ]+$/.test(value)
    && value.split(/[MmZzLlHhVvCcSsQqTtAa,+\-\x09-\x0d ]+/).filter(Boolean)
      .every(part => Number.isFinite(Number(part)) && Number(part) <= 2048);
  function visualLayers(item) {
    const { shapes, layers, durationMs } = item;
    if (shapes == null && layers == null) return true;
    if (!object(shapes) || !integerIn(Object.keys(shapes).length, 1, 16)
      || !Array.isArray(layers) || !integerIn(layers.length, 1, 24)) return false;
    return Object.entries(shapes).every(([name, paths]) => id(name) && Array.isArray(paths)
      && integerIn(paths.length, 1, 8) && paths.every(path =>
        fields(path, ['d', 'fill', 'stroke', 'strokeWidth', 'clip'])
        && vectorPath(path.d) && (path.clip == null || vectorPath(path.clip))
        && (hexColor(path.fill) || path.fill === 'character-fur' || hexColor(path.stroke))
        && (path.fill == null || path.fill === 'character-fur' || hexColor(path.fill)) && (path.stroke == null || hexColor(path.stroke))
        && inRange(path, ['strokeWidth'], 0.1, 16)))
      && layers.every(layer => fields(layer, ['anchor', 'shape', 'keyframes'])
        && ['head', 'scene', 'body', 'leftPaw', 'rightPaw'].includes(layer.anchor)
        && typeof layer.shape === 'string' && Object.hasOwn(shapes, layer.shape)
        && Array.isArray(layer.keyframes) && integerIn(layer.keyframes.length, 2, 64)
        && layer.keyframes.every((frame, index) =>
          fields(frame, ['atMs', 'x', 'y', 'rotation', 'scaleX', 'scaleY', 'opacity', 'easing'])
          && integerIn(frame.atMs, 0, durationMs) && (index === 0 || frame.atMs > layer.keyframes[index - 1].atMs)
          && inRange(frame, ['x', 'y'], -800, 800) && inRange(frame, ['rotation'], -360, 360)
          && inRange(frame, ['scaleX', 'scaleY'], 0.05, 4) && inRange(frame, ['opacity'], 0, 1)
          && easing(frame.easing)));
  }
  function playback(item) {
    if (schema === 1) return animations.includes(item.animation);
    if (!integerIn(item.durationMs, 100, 30000)
      || (item.order != null && !integerIn(item.order, 0, 65535))
      || (item.idleWeight != null && !integerIn(item.idleWeight, 0, 10))
      || (item.statusText != null && !label(item.statusText))
      || !facing(item.facing)
      || !visualLayers(item)) return false;
    const overlay = item.overlay;
    if (overlay != null && (!fields(overlay, ['fromMs', 'untilMs', 'x', 'y', 'text', 'image'])
      || !integerIn(overlay.fromMs, 0, item.durationMs) || !integerIn(overlay.untilMs, 0, item.durationMs)
      || overlay.fromMs >= overlay.untilMs
      || (Object.hasOwn(overlay, 'x') && !integerIn(overlay.x, -96, 96))
      || (Object.hasOwn(overlay, 'y') && !integerIn(overlay.y, -96, 96))
      || (overlay.image == null ? !label(overlay.text) : overlay.text != null || !validImage(overlay.image, assets)))) return false;
    if (item.motion != null) return item.animation == null && item.keyframes == null && item.tracks == null
      && item.exitMs == null && validMotion(item.motion, item.durationMs);
    if (item.tracks != null) return item.animation == null && item.keyframes == null
      && integerIn(item.exitMs, 80, 1000) && validTracks(item.tracks, item.durationMs);
    if (item.animation != null) return animations.includes(item.animation) && item.keyframes == null && item.exitMs == null;
    const frames = item.keyframes;
    return integerIn(item.exitMs, 80, 1000) && Array.isArray(frames) && integerIn(frames.length, 2, 64)
      && frames.every((frame, index) => fields(frame, ['atMs', 'easing', ...positions, ...rotations, ...pawX, ...pawY, ...normalized])
        && integerIn(frame.atMs, 0, item.durationMs) && (index === 0 || frame.atMs > frames[index - 1].atMs)
        && easing(frame.easing) && inRange(frame, pawX, 0, 600) && inRange(frame, pawY, 0, 500)
        && inRange(frame, normalized, 0, 1) && positions.every(key => !Object.hasOwn(frame, key)
          || (Number.isFinite(frame[key]) && Math.abs(frame[key]) <= 24))
        && rotations.every(key => !Object.hasOwn(frame, key)
          || (Number.isFinite(frame[key]) && Math.abs(frame[key]) <= 30)))
      && frames[0].atMs === 0 && frames.at(-1).atMs === item.durationMs;
  }

  const actionFields = ['id', 'label', 'category', 'animation', 'characters'];
  if (schema === 2) actionFields.push('durationMs', 'idleWeight', 'statusText', 'exitMs', 'keyframes', 'tracks', 'motion', 'order', 'overlay', 'facing', 'shapes', 'layers');
  const groups = new Set(pack.groups.map(group => group.id));
  return groups.size === pack.groups.length
    && items.every(item => fields(item, actionFields)
      && id(item.id) && label(item.label) && groups.has(item.category) && playback(item)
      && (item.characters == null || (Array.isArray(item.characters) && integerIn(item.characters.length, 1, 2)
        && new Set(item.characters).size === item.characters.length
        && item.characters.every(character => supported(item.motion?.renderer ?? item.animation, character)))))
    && new Set(items.map(item => item.id)).size === items.length;
}

export function validatePackage(bytes) {
  const { manifest, files, ...extra } = readObject(bytes, '插件安装包不是有效的 UTF-8 JSON。');
  const identity = ['schemaVersion', 'id', 'name', 'description', 'version', 'apiVersion'];
  // 兼容已发布的 v1 包。新版必须显式声明触发条件和权限，服务端与桌宠按同样的契约校验。
  const remoteId = 'yierbubu.remote-companion';
  const actionsId = 'yierbubu.interactions';
  const legacy = manifest?.schemaVersion === 1 && ![remoteId, actionsId].includes(manifest.id)
    && fields(manifest, [...identity, 'sleepProps']);
  const builtinIds = ['yierbubu.sleep-pillow', 'yierbubu.character-yier', 'yierbubu.character-bubu', remoteId, actionsId];
  const contribution = manifest?.contributes;
  const sleepProps = contribution?.sleepProps;
  const character = contribution?.character;
  const remoteCompanion = contribution?.remoteCompanion;
  const configuration = contribution?.configuration ?? remoteCompanion;
  const actions = contribution?.actions;
  const hasCharacter = typeof character === 'string';
  const isRemote = manifest?.id === remoteId;
  const current = manifest?.schemaVersion === 2
    && fields(manifest, [...identity, 'author', 'kind', 'activationEvents', 'contributes', 'permissions'])
    && typeof manifest.author === 'string' && lengthIn(manifest.author.trim(), 1, 64)
    && ['builtin', 'extension', 'user'].includes(manifest.kind)
    && builtinIds.includes(manifest.id) === (manifest.kind === 'builtin')
    && fields(contribution, ['sleepProps', 'character', 'remoteCompanion', 'configuration', 'actions'])
    && [sleepProps, character, remoteCompanion, contribution.configuration, actions].filter(value => value != null).length === 1
    && (remoteCompanion == null || isRemote)
    && (!isRemote || typeof configuration === 'string')
    && (manifest.id !== actionsId || typeof actions === 'string')
    && Array.isArray(manifest.activationEvents) && manifest.activationEvents.length === 1
    && manifest.activationEvents[0] === (isRemote ? 'onRemoteEnabled' : sleepProps == null ? 'onStartup' : 'onState:sleeping')
    && Array.isArray(manifest.permissions)
    && (isRemote ? manifest.permissions.length === 1 && manifest.permissions[0] === 'network:companion'
      : manifest.permissions.length === 0);
  const entryName = current ? configuration ?? character ?? sleepProps ?? actions : manifest?.sleepProps;
  if (Object.keys(extra).length || !object(files) || (!legacy && !current)
    || manifest.apiVersion !== 1
    || !isPluginId(manifest.id) || !versionParts(manifest.version)
    || !lengthIn(manifest.name, 1, 64) || !lengthIn(manifest.description, 0, 240)
    || !relativeFile(entryName) || !entryName.endsWith('.json')) {
    throw new Error('插件清单格式不正确，或声明了宿主暂不支持的贡献与权限。');
  }

  const assets = new Map();
  const names = new Set();
  let total = 0;
  for (const [name, contents] of Object.entries(files)) {
    // 拒绝目录穿越和文件名冲突，让同一安装包在大小写不敏感的文件系统上也能安装。
    if (!relativeFile(name) || !/\.(json|png)$/.test(name) || name.toLowerCase() === 'plugin.json'
      || names.has(name.toLowerCase()) || !Array.isArray(contents) || contents.length > maxAssetBytes
      || assets.size >= 24 || (total += contents.length) > 2 * maxAssetBytes
      || !contents.every(byte => integerIn(byte, 0, 255))) {
      throw new Error('安装包中的文件路径、数量、大小或内容不符合要求。');
    }
    const folded = name.toLowerCase();
    if ([...names].some(existing => existing.startsWith(`${folded}/`) || folded.startsWith(`${existing}/`))) {
      throw new Error('安装包中的文件与目录重名。');
    }
    names.add(folded);
    assets.set(name, Buffer.from(contents));
  }
  const entry = assets.get(entryName);
  if (!entry || entry.length > 64 * 1024) throw new Error('安装包缺少贡献配置或配置过大。');
  if (current && isRemote) {
    const config = readObject(entry, '无法读取远程陪伴配置。');
    const endpoint = (value, scheme) => {
      if (typeof value !== 'string' || value.length > 2048) return false;
      try {
        const url = new URL(value);
        return url.protocol === scheme && Boolean(url.hostname)
          && !url.username && !url.password && !url.href.includes('?') && !url.href.includes('#');
      } catch {
        return false;
      }
    };
    if (!fields(config, ['schemaVersion', 'defaultServerUrl', 'configurationUrl'])
      || config.schemaVersion !== 1 || !endpoint(config.defaultServerUrl, 'wss:')
      || !endpoint(config.configurationUrl, 'https:')) throw new Error('远程陪伴配置无效。');
    return manifest;
  }
  if (current && hasCharacter) {
    const profile = readObject(entry, '无法读取角色配置。');
    const supported = (profile.schemaVersion === 1 && profile.appearance == null)
      || (profile.schemaVersion === 2 && validCharacterAppearance(profile.appearance));
    if (!fields(profile, ['schemaVersion', 'name', 'renderer', 'appearance']) || !supported
      || typeof profile.name !== 'string' || !lengthIn(profile.name.trim(), 1, 32)
      || !['yier', 'bubu'].includes(profile.renderer)
      || (manifest.id === 'yierbubu.character-yier' && profile.renderer !== 'yier')
      || (manifest.id === 'yierbubu.character-bubu' && profile.renderer !== 'bubu')) {
      throw new Error('角色配置无效或渲染模板不受支持。');
    }
    return manifest;
  }
  if (current && actions != null) {
    const pack = readObject(entry, '无法读取动作配置。');
    if (!validActionPack(pack, assets, entryName)) throw new Error('动作或分组配置无效。');
    return manifest;
  }
  if (current && configuration != null) {
    readObject(entry, '无法读取插件配置。');
    return manifest;
  }
  const props = readObject(entry, '无法读取道具清单。');
  if (props.schemaVersion !== 1 || !Array.isArray(props.items) || !props.items.length || props.items.length > 16
    || !props.items.every(prop => validProp(prop, assets))
    || new Set(props.items.map(prop => prop.id)).size !== props.items.length) {
    throw new Error('道具清单含无效绑定、重复 ID 或不可用的素材。');
  }
  return manifest;
}
