import type { Character } from './bearScene';

export const characterProfiles = {
  yier: { name: '一二' },
  bubu: { name: '布布' },
} as const;

export type CharacterId = keyof typeof characterProfiles;

const characterIds = { 一二: 'yier', 布布: 'bubu' } as const satisfies Record<Character, CharacterId>;

export function characterIdFor(character: Character) {
  return characterIds[character];
}

export interface CharacterAppearance {
  palette: { fur: string; blush: string };
  sideHead: number[][];
  frontHead: number[][];
}

export interface CharacterProfile {
  id: string;
  name: string;
  renderer: Character;
  appearance?: CharacterAppearance;
}

export interface CharacterSelection {
  active: CharacterProfile;
  profiles: CharacterProfile[];
}
