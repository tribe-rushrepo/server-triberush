import type { ActiveWorldPlayer } from '../../../models/types.js';
import type { WorldRoomContext } from '../roomContext.js';

export type LimitlessAbilityKey = 'blue' | 'red' | 'purple' | 'infinity' | 'domain';

export const LIMITLESS_GRANT_KEY = 'limitless_gojo';
export const BLUE_LEASH_RADIUS = 480;
export const RED_FLASH_MAX_RANGE = 760;
export const DOMAIN_RADIUS = 540;

export const ABILITY_COOLDOWNS_MS: Record<
  Exclude<LimitlessAbilityKey, 'infinity'> | 'redflash' | 'unlimited_purple',
  number
> = {
  blue: 7000,
  red: 6000,
  purple: 22000,
  unlimited_purple: 20000,
  domain: 45000,
  redflash: 25000
};

export interface ActiveBlueOrb {
  id: number;
  ownerId: string;
  ownerShortId: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  vx: number;
  vy: number;
  bornAt: number;
  igniteAt: number;
  endAt: number;
  lastTickAt: number;
  lastBroadcastAt: number;
}

export interface ActiveRedBlast {
  id: number;
  ownerId: string;
  ownerShortId: number;
  stage: 'charge' | 'fly';
  angle: number;
  x: number;
  y: number;
  bornAt: number;
  fireAt: number;
  travelDist: number;
  maxDist: number;
}

export interface ActivePurpleCast {
  id: number;
  ownerId: string;
  ownerShortId: number;
  angle: number;
  bornAt: number;
  releaseAt: number;
  released: boolean;
  orbX: number;
  orbY: number;
  travelDist: number;
  maxDist: number;
  lastDestructAt: number;
  implodingAt?: number;
  detonateAt?: number;
}

export interface ActiveUnlimitedNuke {
  id: number;
  ownerId: string;
  ownerShortId: number;
  x: number;
  y: number;
  bornAt: number;
  detonateAt: number;
}

export interface ActiveDomainExpansion {
  id: number;
  ownerId: string;
  ownerShortId: number;
  originX: number;
  originY: number;
  bornAt: number;
  activeAt: number;
  endAt: number;
  lastTickAt: number;
}

export interface ActiveRedFlashSeq {
  id: number;
  ownerId: string;
  ownerShortId: number;
  targetKind: 'player' | 'animal';
  targetId: string | number;
  tStartX: number;
  tStartY: number;
  ux: number;
  uy: number;
  p3x: number;
  p3y: number;
  meetX: number;
  meetY: number;
  impactX: number;
  impactY: number;
  bornAt: number;
  gojoMoved: boolean;
  detonatedBack: boolean;
  executedKill: boolean;
}

export interface LimitlessRoomState {
  seqId: number;
  cooldownsByPlayer: Map<string, Record<string, number>>;
  blueOrbs: ActiveBlueOrb[];
  redBlasts: ActiveRedBlast[];
  purpleCasts: ActivePurpleCast[];
  unlimitedNukes: ActiveUnlimitedNuke[];
  domains: ActiveDomainExpansion[];
  redFlashes: ActiveRedFlashSeq[];
}

const roomStates = new WeakMap<WorldRoomContext, LimitlessRoomState>();

export function getLimitlessState(ctx: WorldRoomContext): LimitlessRoomState {
  let st = roomStates.get(ctx);
  if (!st) {
    st = {
      seqId: 1,
      cooldownsByPlayer: new Map(),
      blueOrbs: [],
      redBlasts: [],
      purpleCasts: [],
      unlimitedNukes: [],
      domains: [],
      redFlashes: []
    };
    roomStates.set(ctx, st);
  }
  return st;
}

export function getLimitlessCooldownMap(
  st: LimitlessRoomState,
  playerId: string
): Record<string, number> {
  let m = st.cooldownsByPlayer.get(playerId);
  if (!m) {
    m = {};
    st.cooldownsByPlayer.set(playerId, m);
  }
  return m;
}

export function canPlayerUseLimitlessFast(player: ActiveWorldPlayer): boolean {
  return Boolean(player.isAdmin && player.hasLimitless);
}

export function normalizeLimitlessAngle(angle?: number, fallback = 0): number {
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return fallback;
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function segDistToPt(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}
