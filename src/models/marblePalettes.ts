export type MarblePaletteId =
  | 'crimson'
  | 'sapphire'
  | 'emerald'
  | 'amber'
  | 'amethyst'
  | 'topaz'
  | 'obsidian'
  | 'citrine'
  | 'white';

export const MARBLE_PALETTE_ORDER: readonly MarblePaletteId[] = [
  'emerald',
  'crimson',
  'sapphire',
  'amber',
  'amethyst',
  'topaz',
  'obsidian',
  'citrine',
  'white'
];

export const PUBLIC_MARBLE_PALETTE_COUNT = 8;
export const ADMIN_WHITE_MARBLE_INDEX = 8;

/**
 * Zero-trust server-authoritative marble palette resolver:
 * - Admins (`isAdmin === true`) auto-default to White Marble (index 8) when unspecified,
 *   and may select any palette index `0..8`.
 * - Non-admins (`isAdmin === false`) can NEVER equip or auto-roll index 8; any out-of-range
 *   or spoofed request falls back cleanly to `(shortId - 1) % 8` (`0..7`).
 */
export function resolveAuthorizedMarbleColorIndex(
  isAdmin: boolean,
  preferredColorIndex: number | undefined,
  shortId: number
): number {
  if (isAdmin) {
    if (
      typeof preferredColorIndex === 'number' &&
      Number.isInteger(preferredColorIndex) &&
      preferredColorIndex >= 0 &&
      preferredColorIndex < MARBLE_PALETTE_ORDER.length
    ) {
      return preferredColorIndex;
    }
    return ADMIN_WHITE_MARBLE_INDEX;
  }

  if (
    typeof preferredColorIndex === 'number' &&
    Number.isInteger(preferredColorIndex) &&
    preferredColorIndex >= 0 &&
    preferredColorIndex < PUBLIC_MARBLE_PALETTE_COUNT
  ) {
    return preferredColorIndex;
  }
  return Math.max(0, shortId - 1) % PUBLIC_MARBLE_PALETTE_COUNT;
}
