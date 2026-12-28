import { CONFIG } from '../config/index.js';
import type { AnimalKind, WorldPlacedTotem } from '../models/types.js';

export interface TotemLevelTier {
  level: number;
  sizeTiles: number;
  requirements: Partial<Record<AnimalKind, number>>;
}

export const TOTEM_LEVEL_TIERS: readonly TotemLevelTier[] = [
  { level: 1, sizeTiles: CONFIG.TOTEM_SIZE_TILES, requirements: {} }
];

export interface TotemBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export class TotemService {
  public createEmptyHuntCounts(): Record<AnimalKind, number> {
    return {
      pig: 0,
      cow: 0,
      chicken: 0,
      duck: 0,
      sheep: 0,
      wolf: 0,
      lion: 0,
      sparrow: 0,
      crow: 0,
      crab: 0,
      starfish: 0,
      turtle: 0,
      urchin: 0,
      seagull: 0,
      sandpiper: 0,
      polar_bear: 0,
      polar_bear_cub: 0,
      snow_leopard: 0,
      arctic_owl: 0,
      arctic_fox: 0,
      penguin: 0,
      arctic_rabbit: 0,
      arctic_tern: 0,
      wolverine: 0,
      reindeer: 0,
      walrus: 0,
      crocodile: 0,
      ant_mound: 0,
      ant_swarm: 0,
      cobra: 0,
      rabbit: 0,
      horse: 0,
      peacock: 0,
      tiger: 0,
      deer: 0,
      panther: 0,
      bear: 0
    };
  }

  public getSizeTilesForLevel(_level = 1): number {
    return CONFIG.TOTEM_SIZE_TILES;
  }

  public getNextLevelRequirements(
    _currentLevel: number
  ): Partial<Record<AnimalKind, number>> | null {
    return null;
  }

  public getTotemBounds(
    totem: Pick<WorldPlacedTotem, 'x' | 'y' | 'claimX' | 'claimY' | 'sizeTiles'>
  ): TotemBounds {
    const cx = typeof totem.claimX === 'number' ? totem.claimX : totem.x;
    const cy = typeof totem.claimY === 'number' ? totem.claimY : totem.y;
    const halfPx = (totem.sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;
    return {
      minX: cx - halfPx,
      maxX: cx + halfPx,
      minY: cy - halfPx,
      maxY: cy + halfPx
    };
  }

  public isPointInsideTotem(
    totem: Pick<WorldPlacedTotem, 'x' | 'y' | 'claimX' | 'claimY' | 'sizeTiles'>,
    x: number,
    y: number,
    inset = 0
  ): boolean {
    const b = this.getTotemBounds(totem);
    return (
      x >= b.minX + inset &&
      x <= b.maxX - inset &&
      y >= b.minY + inset &&
      y <= b.maxY - inset
    );
  }

  public isRectInsideTotem(
    totem: Pick<WorldPlacedTotem, 'x' | 'y' | 'claimX' | 'claimY' | 'sizeTiles'>,
    cx: number,
    cy: number,
    halfW: number,
    halfH: number
  ): boolean {
    const b = this.getTotemBounds(totem);
    return (
      cx - halfW >= b.minX - 0.5 &&
      cx + halfW <= b.maxX + 0.5 &&
      cy - halfH >= b.minY - 0.5 &&
      cy + halfH <= b.maxY + 0.5
    );
  }

  public doesClaimOverlapOtherTotem(
    x: number,
    y: number,
    sizeTiles: number,
    totems: Iterable<WorldPlacedTotem>,
    ignoreTribeId?: string | null
  ): boolean {
    const halfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;
    const buf = CONFIG.TOTEM_NEUTRAL_BUFFER;
    const aMinX = x - halfPx - buf;
    const aMaxX = x + halfPx + buf;
    const aMinY = y - halfPx - buf;
    const aMaxY = y + halfPx + buf;

    for (const other of totems) {
      if (ignoreTribeId && other.tribeId === ignoreTribeId) continue;
      const b = this.getTotemBounds(other);
      const overlaps =
        aMinX < b.maxX && aMaxX > b.minX && aMinY < b.maxY && aMaxY > b.minY;
      if (overlaps) return true;
    }
    return false;
  }

  public findTotemForTribe(
    tribeId: string | null | undefined,
    totems: Iterable<WorldPlacedTotem>
  ): WorldPlacedTotem | null {
    if (!tribeId) return null;
    for (const t of totems) {
      if (t.tribeId === tribeId && t.kind !== 'banner') return t;
    }
    return null;
  }

  public findClaimsForTribe(
    tribeId: string | null | undefined,
    totems: Iterable<WorldPlacedTotem>
  ): WorldPlacedTotem[] {
    if (!tribeId) return [];
    const out: WorldPlacedTotem[] = [];
    for (const t of totems) {
      if (t.tribeId === tribeId) out.push(t);
    }
    return out;
  }

  public countBannersForTribe(
    tribeId: string | null | undefined,
    totems: Iterable<WorldPlacedTotem>
  ): number {
    if (!tribeId) return 0;
    let count = 0;
    for (const t of totems) {
      if (t.tribeId === tribeId && t.kind === 'banner') count += 1;
    }
    return count;
  }

  public findCoveringTribeClaim(
    tribeId: string | null | undefined,
    cx: number,
    cy: number,
    halfW: number,
    halfH: number,
    totems: Iterable<WorldPlacedTotem>
  ): WorldPlacedTotem | null {
    if (!tribeId) return null;
    let bannerMatch: WorldPlacedTotem | null = null;
    for (const t of totems) {
      if (t.tribeId !== tribeId) continue;
      if (!this.isRectInsideTotem(t, cx, cy, halfW, halfH)) continue;
      if (t.kind !== 'banner') return t;
      if (!bannerMatch) bannerMatch = t;
    }
    return bannerMatch;
  }

  public findCoveringTribeClaimPoint(
    tribeId: string | null | undefined,
    x: number,
    y: number,
    inset: number,
    totems: Iterable<WorldPlacedTotem>
  ): WorldPlacedTotem | null {
    if (!tribeId) return null;
    let bannerMatch: WorldPlacedTotem | null = null;
    for (const t of totems) {
      if (t.tribeId !== tribeId) continue;
      if (!this.isPointInsideTotem(t, x, y, inset)) continue;
      if (t.kind !== 'banner') return t;
      if (!bannerMatch) bannerMatch = t;
    }
    return bannerMatch;
  }

  public doesBannerOverlapOtherClaims(
    x: number,
    y: number,
    sizeTiles: number,
    totems: Iterable<WorldPlacedTotem>,
    ownTribeId: string,
    ignoreTotemId?: number
  ): boolean {
    const halfPx = (sizeTiles * CONFIG.BUILD_GRID_SIZE) / 2;
    const enemyBuf = CONFIG.TOTEM_NEUTRAL_BUFFER;
    for (const other of totems) {
      if (typeof ignoreTotemId === 'number' && other.id === ignoreTotemId) continue;
      const isOwn = other.tribeId === ownTribeId;
      if (isOwn && other.kind !== 'banner') continue;
      const buf = isOwn ? 0 : enemyBuf;
      const b = this.getTotemBounds(other);
      const overlaps =
        x - halfPx - buf < b.maxX &&
        x + halfPx + buf > b.minX &&
        y - halfPx - buf < b.maxY &&
        y + halfPx + buf > b.minY;
      if (overlaps) return true;
    }
    return false;
  }

  public findClaimCoveringPoint(
    x: number,
    y: number,
    totems: Iterable<WorldPlacedTotem>
  ): WorldPlacedTotem | null {
    for (const t of totems) {
      if (this.isPointInsideTotem(t, x, y, 0)) {
        return t;
      }
    }
    return null;
  }

  public recordAnimalKillForTribe(
    _tribeId: string | null | undefined,
    _kind: AnimalKind,
    _totems: Iterable<WorldPlacedTotem>
  ): WorldPlacedTotem | null {
    // Tribe Totem leveling removed: fixed 20x20 territory
    return null;
  }

  public canUpgradeTotem(
    _totem: WorldPlacedTotem,
    _allTotems: Iterable<WorldPlacedTotem>
  ): { ok: boolean; reason?: string; nextLevel?: number; nextSizeTiles?: number } {
    return { ok: false, reason: 'Tribe Totem territory is fixed at 30x30 squares.' };
  }

  public applyUpgrade(totem: WorldPlacedTotem): void {
    totem.level = 1;
    totem.sizeTiles = CONFIG.TOTEM_SIZE_TILES;
    totem.huntCounts = this.createEmptyHuntCounts();
  }

  public findTotemForOwner(
    ownerId: string | null | undefined,
    totems: Iterable<WorldPlacedTotem>
  ): WorldPlacedTotem | null {
    if (!ownerId) return null;
    for (const t of totems) {
      if (t.kind === 'banner') continue;
      if (t.ownerId === ownerId || t.dormantOwnerId === ownerId) return t;
    }
    return null;
  }

  public serializeTotem(totem: WorldPlacedTotem) {
    const isBanner = totem.kind === 'banner';
    const resolvedSize =
      typeof totem.sizeTiles === 'number' && totem.sizeTiles > 0
        ? totem.sizeTiles
        : isBanner
          ? CONFIG.POLE_BANNER_SIZE_TILES
          : CONFIG.TOTEM_SIZE_TILES;
    return {
      id: totem.id,
      kind: isBanner ? ('banner' as const) : ('totem' as const),
      tribeId: totem.tribeId,
      tribeTag: totem.tribeTag,
      tribeName: totem.tribeName,
      ownerId: totem.ownerId,
      x: totem.x,
      y: totem.y,
      claimX: typeof totem.claimX === 'number' ? totem.claimX : totem.x,
      claimY: typeof totem.claimY === 'number' ? totem.claimY : totem.y,
      radius: totem.radius,
      level: 1,
      sizeTiles: resolvedSize,
      hp: totem.hp,
      maxHp: totem.maxHp,
      huntCounts: { ...totem.huntCounts },
      nextRequirements: null,
      nextSizeTiles: null,
      dormantOwnerId: totem.dormantOwnerId ?? null,
      dormantExpiresAt: totem.dormantExpiresAt ?? null,
      ...(totem.isNpcTribe ? { isNpcTribe: true, npcClanId: totem.npcClanId ?? 'fang' } : {}),
      ...(totem.spawnProtectedUntil ? { spawnProtectedUntil: totem.spawnProtectedUntil } : {}),
      ...(totem.isHidden ? { isHidden: true } : {})
    };
  }
}
