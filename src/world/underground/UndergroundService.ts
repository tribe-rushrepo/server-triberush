import { generateCaveFormations, findCaveFormation, type CaveFormation } from './caveDetailMining.js';
import { CONFIG } from '../../config/index.js';
import type {
  ActiveWorldPlayer,
  ItemId,
  WorldGroundDrop,
  WorldLayerKind,
  WorldRockNode
} from '../../models/types.js';
import type { WorldRoomContext } from '../handlers/roomContext.js';
import {
  CAVE_CHUNK_SIZE,
  generateCaveChunkRocks,
  getCaveMovementSpeedMultiplier,
  getCaveUndergroundExits,
  getSurfaceCaveEntrances,
  isPointInCaveWater,
  resolveCaveWallCollision,
  type CaveUndergroundExitTarget,
  type SurfaceCaveEntrance
} from './caveGeography.js';
import {
  MINESHAFT_RESET_INTERVAL_DAYS,
  generateMineshaftInstance,
  getSurfaceMineshaftPortals,
  resolveMineshaftWallCollision,
  serializeMineshaftLayout,
  type MineshaftInstanceState,
  type MineshaftLootChest,
  type SerializedMineshaftLayout,
  type SurfaceMineshaftPortal
} from './mineshaftGenerator.js';

interface CaveChunkRecord {
  formations?: CaveFormation[];
  readonly key: string;
  readonly cx: number;
  readonly cy: number;
  readonly rocks: WorldRockNode[];
  readonly rocksById: Map<number, WorldRockNode>;
  lastTouchedAt: number;
}

const MAX_CACHED_CAVE_CHUNKS = 64;
const CAVE_ROCK_RESPAWN_MS = 95_000;
const MINESHAFT_ROCK_RESPAWN_MS = 180_000;

export function getPlayerWorldLayer(p: Pick<ActiveWorldPlayer, 'worldLayer' | 'worldLayerInstanceId'>): {
  layer: WorldLayerKind;
  instanceId: number;
} {
  return {
    layer: p.worldLayer || 'surface',
    instanceId: p.worldLayer === 'mineshaft' ? (p.worldLayerInstanceId || 0) : 0
  };
}

export function isSameWorldLayer(
  a: Pick<ActiveWorldPlayer, 'worldLayer' | 'worldLayerInstanceId'>,
  b: Pick<ActiveWorldPlayer, 'worldLayer' | 'worldLayerInstanceId'>
): boolean {
  const la = getPlayerWorldLayer(a);
  const lb = getPlayerWorldLayer(b);
  return la.layer === lb.layer && la.instanceId === lb.instanceId;
}

export function isDropOnPlayerLayer(
  drop: Pick<WorldGroundDrop, 'worldLayer' | 'worldLayerInstanceId'>,
  player: Pick<ActiveWorldPlayer, 'worldLayer' | 'worldLayerInstanceId'>
): boolean {
  const dl: WorldLayerKind = drop.worldLayer || 'surface';
  const di = dl === 'mineshaft' ? (drop.worldLayerInstanceId || 0) : 0;
  const pl = getPlayerWorldLayer(player);
  return dl === pl.layer && di === pl.instanceId;
}

export class UndergroundService {
  public worldSeed: number;
  public readonly worldSize: number;
  private readonly caveChunks = new Map<string, CaveChunkRecord>();
  private readonly alteredCaveRocks = new Map<number, WorldRockNode>();
  private readonly mineshafts = new Map<number, MineshaftInstanceState>();
  private readonly serverBootEntropy: number;
  private mineshaftResetEpoch = 1;
  private lastMineshaftResetDay = 1;

  constructor(worldSeed: number, worldSize: number, bootEntropyOverride?: number) {
    this.worldSeed = worldSeed;
    this.worldSize = worldSize;
    this.serverBootEntropy =
      typeof bootEntropyOverride === 'number'
        ? bootEntropyOverride >>> 0
        : ((Math.floor(Math.random() * 0x7fffffff) ^ Date.now()) >>> 0) || 1337;
  }

  public getSurfaceCaveEntrances(): readonly SurfaceCaveEntrance[] {
    return getSurfaceCaveEntrances(this.worldSeed, this.worldSize);
  }

  public getCaveExits(): readonly CaveUndergroundExitTarget[] {
    return getCaveUndergroundExits(this.worldSeed, this.worldSize);
  }

  public getSurfaceMineshaftPortals(): readonly SurfaceMineshaftPortal[] {
    return getSurfaceMineshaftPortals(this.worldSeed, this.worldSize);
  }

  public getMineshaftResetEpoch(): number {
    return this.mineshaftResetEpoch;
  }

  public getLastMineshaftResetDay(): number {
    return this.lastMineshaftResetDay;
  }

  public getCachedCaveChunkCount(): number {
    return this.caveChunks.size;
  }

  public resetToDayOne(nextWorldSeed?: number): void {
    if (typeof nextWorldSeed === 'number' && Number.isFinite(nextWorldSeed) && nextWorldSeed > 0) {
      this.worldSeed = Math.floor(nextWorldSeed);
    }
    this.caveChunks.clear();
    this.alteredCaveRocks.clear();
    this.mineshafts.clear();
    this.lastMineshaftResetDay = 1;
    this.mineshaftResetEpoch += 1;
  }

  private getOrLoadCaveChunk(cx: number, cy: number, now: number): CaveChunkRecord {
    const key = `${cx}:${cy}`;
    const existing = this.caveChunks.get(key);
    if (existing) {
      existing.lastTouchedAt = now;
      return existing;
    }

    const rocks = generateCaveChunkRocks(this.worldSeed, cx, cy, this.worldSize);
    const rocksById = new Map<number, WorldRockNode>();
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i];
      // Preserve any damaged/destroyed state if rock is awaiting respawn
      const altered = this.alteredCaveRocks.get(r.id);
      const activeNode = altered || r;
      rocks[i] = activeNode;
      rocksById.set(activeNode.id, activeNode);
    }

    const record: CaveChunkRecord = { key, cx, cy, rocks, rocksById, lastTouchedAt: now };
    this.caveChunks.set(key, record);
    this.evictStaleCaveChunksIfNeeded();
    return record;
  }

  private evictStaleCaveChunksIfNeeded(): void {
    if (this.caveChunks.size <= MAX_CACHED_CAVE_CHUNKS) return;
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, rec] of this.caveChunks.entries()) {
      let hasAltered = false;
      for (let i = 0; i < rec.rocks.length; i++) {
        if (this.alteredCaveRocks.has(rec.rocks[i].id)) {
          hasAltered = true;
          break;
        }
      }
      if (!hasAltered && rec.lastTouchedAt < oldestTs) {
        oldestTs = rec.lastTouchedAt;
        oldestKey = k;
      }
    }
    if (oldestKey) this.caveChunks.delete(oldestKey);
  }

  public getOrCreateMineshaftInstance(shaftId: number, currentDay: number): MineshaftInstanceState {
    const existing = this.mineshafts.get(shaftId);
    if (existing) return existing;
    const layoutSeed =
      (Math.imul(this.worldSeed ^ this.serverBootEntropy, 2654435761) ^
        Math.imul(shaftId, 2246822519) ^
        Math.imul(this.mineshaftResetEpoch, 3266489917)) >>> 0;
    const inst = generateMineshaftInstance(shaftId, layoutSeed, currentDay);
    this.mineshafts.set(shaftId, inst);
    return inst;
  }

  public serializeMineshaftForClient(shaftId: number, currentDay: number): SerializedMineshaftLayout {
    return serializeMineshaftLayout(this.getOrCreateMineshaftInstance(shaftId, currentDay));
  }

  /**
   * Resets all Ruined Mineshafts every 2 in-game days with brand-new randomized corridors,
   * fresh depth-scaled ore spawns, and fresh loot chests — safely surfacing any players inside!
   */
  public onNewDayDawn(ctx: WorldRoomContext, dayNumber: number, now: number = Date.now()): boolean {
    if (dayNumber - this.lastMineshaftResetDay < MINESHAFT_RESET_INTERVAL_DAYS) {
      return false;
    }
    this.lastMineshaftResetDay = dayNumber;
    this.mineshaftResetEpoch += 1;
    this.mineshafts.clear();

    // Clear any expired ground drops belonging to old mineshaft instances
    for (const [dropId, drop] of ctx.groundDrops.entries()) {
      if (drop.worldLayer === 'mineshaft') {
        ctx.groundDrops.delete(dropId);
      }
    }

    // Safely return any player currently inside a mineshaft to its surface entrance
    for (const player of ctx.playersById.values()) {
      if (player.worldLayer !== 'mineshaft') continue;
      const portals = this.getSurfaceMineshaftPortals();
      const portal = portals.find((pt) => pt.id === player.worldLayerInstanceId);
      const retX = player.surfaceReturnX ?? portal?.x ?? ctx.world.size * 0.5;
      const retY = player.surfaceReturnY ?? (portal ? portal.y + 135 : ctx.world.size * 0.5);
      const safe = ctx.world.resolvePlayerPosition(retX, retY, CONFIG.PLAYER_RADIUS);
      player.worldLayer = 'surface';
      player.worldLayerInstanceId = 0;
      player.x = safe.x;
      player.y = safe.y;
      player.vx = 0;
      player.vy = 0;
      player.undergroundPortalCooldownUntil = now + 1500;
      ctx.spatialGrid.insert(player);
      ctx.emitPlayerEvent(player.id, {
        type: 'UNDERGROUND_LAYER_STATE',
        layer: 'surface',
        instanceId: 0,
        x: Math.round(player.x * 10) / 10,
        y: Math.round(player.y * 10) / 10,
        regionName: portal?.regionName || 'Surface',
        drops: this.collectDropsForLayer(ctx, 'surface', 0)
      });
      ctx.emitPlayerEvent(player.id, {
        type: 'ACTION_NOTICE',
        message: 'The Ruined Mineshaft collapsed and reset (2-day cycle). You escaped to the surface!'
      });
    }
    return true;
  }

  public collectDropsForLayer(
    ctx: WorldRoomContext,
    layer: WorldLayerKind,
    instanceId: number
  ): WorldGroundDrop[] {
    const out: WorldGroundDrop[] = [];
    for (const drop of ctx.groundDrops.values()) {
      const dl: WorldLayerKind = drop.worldLayer || 'surface';
      const di = dl === 'mineshaft' ? (drop.worldLayerInstanceId || 0) : 0;
      if (dl === layer && di === instanceId) out.push(drop);
    }
    return out;
  }

  public queryNearbyUndergroundRocks(
    player: Pick<ActiveWorldPlayer, 'worldLayer' | 'worldLayerInstanceId' | 'x' | 'y'>,
    now: number = Date.now(),
    currentDay: number = 1
  ): WorldRockNode[] {
    const { layer, instanceId } = getPlayerWorldLayer(player);
    if (layer === 'cave') {
      const cx0 = Math.floor(player.x / CAVE_CHUNK_SIZE);
      const cy0 = Math.floor(player.y / CAVE_CHUNK_SIZE);
      const out: WorldRockNode[] = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const rec = this.getOrLoadCaveChunk(cx0 + dx, cy0 + dy, now);
          for (let i = 0; i < rec.rocks.length; i++) {
            const r = rec.rocks[i];
            if (r.destroyedAt === null && Math.abs(r.x - player.x) <= 520 && Math.abs(r.y - player.y) <= 520) {
              out.push(r);
            }
          }
        }
      }
      return out;
    }
    if (layer === 'mineshaft' && instanceId > 0) {
      const inst = this.getOrCreateMineshaftInstance(instanceId, currentDay);
      const out: WorldRockNode[] = [];
      for (const r of inst.rocksById.values()) {
        if (r.destroyedAt === null && Math.abs(r.x - player.x) <= 420 && Math.abs(r.y - player.y) <= 420) {
          out.push(r);
        }
      }
      return out;
    }
    return [];
  }

  public getAlteredCaveRocksNear(x: number, y: number, radiusPx: number = 6400): Array<{
    id: number;
    hp: number;
    maxHp: number;
    destroyed: boolean;
  }> {
    const out: Array<{ id: number; hp: number; maxHp: number; destroyed: boolean }> = [];
    for (const r of this.alteredCaveRocks.values()) {
      if (Math.abs(r.x - x) <= radiusPx && Math.abs(r.y - y) <= radiusPx) {
        out.push({ id: r.id, hp: r.hp, maxHp: r.maxHp, destroyed: r.destroyedAt !== null });
      }
    }
    return out;
  }

  public getMovementSpeedMultiplier(player: ActiveWorldPlayer): number {
    if (player.worldLayer === 'cave') {
      return getCaveMovementSpeedMultiplier(player.x, player.y, this.worldSeed, this.worldSize);
    }
    return 1.0;
  }

  public isPlayerNearCaveWater(player: ActiveWorldPlayer): boolean {
    if (player.worldLayer !== 'cave') return false;
    if (isPointInCaveWater(player.x, player.y, this.worldSeed, this.worldSize)) return true;
    // Check 95px reach in facing direction (just like freshwater lakes)
    const fx = player.x + Math.cos(player.angle) * 95;
    const fy = player.y + Math.sin(player.angle) * 95;
    return isPointInCaveWater(fx, fy, this.worldSeed, this.worldSize);
  }

  public resolvePlayerPosition(
    player: ActiveWorldPlayer,
    nextX: number,
    nextY: number,
    radius: number,
    now: number = Date.now(),
    currentDay: number = 1
  ): { x: number; y: number } {
    const { layer, instanceId } = getPlayerWorldLayer(player);
    let pos =
      layer === 'cave'
        ? resolveCaveWallCollision(nextX, nextY, radius, this.worldSeed, this.worldSize)
        : layer === 'mineshaft' && instanceId > 0
          ? resolveMineshaftWallCollision(
              this.getOrCreateMineshaftInstance(instanceId, currentDay),
              nextX,
              nextY,
              radius
            )
          : { x: nextX, y: nextY };

    // Push smoothly out of live underground rocks (and mineshaft chests)
    const rocks = this.queryNearbyUndergroundRocks(
      { worldLayer: layer, worldLayerInstanceId: instanceId, x: pos.x, y: pos.y },
      now,
      currentDay
    );
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i];
      const dx = pos.x - r.x;
      const dy = pos.y - r.y;
      const minD = radius + r.radius * 0.84;
      const dSq = dx * dx + dy * dy;
      if (dSq < minD * minD) {
        const d = Math.sqrt(dSq);
        if (d > 0.001) {
          pos.x = r.x + (dx / d) * minD;
          pos.y = r.y + (dy / d) * minD;
        } else {
          pos.x += minD;
        }
      }
    }

    // Re-clamp against solid cave walls so boulders near wall rims can never push players into bedrock
    if (layer === 'cave') {
      pos = resolveCaveWallCollision(pos.x, pos.y, radius, this.worldSeed, this.worldSize);
    }

    if (layer === 'mineshaft' && instanceId > 0) {
      const inst = this.getOrCreateMineshaftInstance(instanceId, currentDay);
      for (const ch of inst.chestsById.values()) {
        const dx = pos.x - ch.x;
        const dy = pos.y - ch.y;
        const minD = radius + ch.radius * 0.85;
        const dSq = dx * dx + dy * dy;
        if (dSq < minD * minD) {
          const d = Math.sqrt(dSq) || 1;
          pos.x = ch.x + (dx / d) * minD;
          pos.y = ch.y + (dy / d) * minD;
        }
      }
      for (let i = 0; i < inst.minecarts.length; i++) {
        const mc = inst.minecarts[i];
        const dx = pos.x - mc.x;
        const dy = pos.y - mc.y;
        const minD = radius + mc.radius * 0.85;
        const dSq = dx * dx + dy * dy;
        if (dSq < minD * minD) {
          const d = Math.sqrt(dSq) || 1;
          pos.x = mc.x + (dx / d) * minD;
          pos.y = mc.y + (dy / d) * minD;
        }
      }
      pos = resolveMineshaftWallCollision(inst, pos.x, pos.y, radius);
    }

    return pos;
  }

  public findAccessibleMineshaftChest(
    player: ActiveWorldPlayer,
    chestId: number,
    currentDay: number = 1
  ): MineshaftLootChest | null {
    if (player.worldLayer !== 'mineshaft' || !player.worldLayerInstanceId) return null;
    const inst = this.getOrCreateMineshaftInstance(player.worldLayerInstanceId, currentDay);
    const chest = inst.chestsById.get(chestId);
    if (!chest) return null;
    if (Math.hypot(chest.x - player.x, chest.y - player.y) > CONFIG.CHEST_INTERACT_RADIUS) {
      return null;
    }
    return chest;
  }

  public broadcastToLayer(
    ctx: WorldRoomContext,
    layer: WorldLayerKind,
    instanceId: number,
    payload: Record<string, unknown>,
    nearPos?: { x: number; y: number; maxDist: number }
  ): void {
    const recipients: string[] = [];
    for (const p of ctx.playersById.values()) {
      const pl = getPlayerWorldLayer(p);
      if (pl.layer !== layer || pl.instanceId !== instanceId) continue;
      if (nearPos && Math.hypot(p.x - nearPos.x, p.y - nearPos.y) > nearPos.maxDist) continue;
      recipients.push(p.id);
    }
    if (recipients.length > 0) {
      ctx.emitPlayersEvent(recipients, payload);
    }
  }

  public handleUndergroundRockSwing(
    ctx: WorldRoomContext,
    player: ActiveWorldPlayer,
    reach: number,
    rockDmg: number,
    now: number
  ): { hitRock: boolean; blockedRock: { x: number; y: number } | null } {
    const dirX = Math.cos(player.angle);
    const dirY = Math.sin(player.angle);
    const currentDay = ctx.getDayCycleSnapshot().dayNumber;
    const rocks = this.queryNearbyUndergroundRocks(player, now, currentDay);

    let best: WorldRockNode | null = null;
    let bestDist = Infinity;
    let bestDot = -1;
    for (let i = 0; i < rocks.length; i++) {
      const rock = rocks[i];
      const dx = rock.x - player.x;
      const dy = rock.y - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist > reach + rock.radius + 14) continue;
      const dot = dist > 0.001 ? (dx / dist) * dirX + (dy / dist) * dirY : 1;
      const isPointBlank = dist <= CONFIG.PLAYER_RADIUS + rock.radius + 18;
      if (!isPointBlank && dot < 0.15) continue;
      if (dist < bestDist) {
        bestDist = dist;
        bestDot = dot;
        best = rock;
      }
    }

    // Give the original ore and stone nodes priority over loose scenery.
    let detail: ReturnType<typeof findCaveFormation>;
    if (!best && rockDmg > 0 && player.worldLayer === 'cave') {
      const pad = reach + 240;
      const nodes: CaveFormation[] = [];
      for (let cx = Math.floor((player.x-pad)/CAVE_CHUNK_SIZE); cx <= Math.floor((player.x+pad)/CAVE_CHUNK_SIZE); cx++) {
        for (let cy = Math.floor((player.y-pad)/CAVE_CHUNK_SIZE); cy <= Math.floor((player.y+pad)/CAVE_CHUNK_SIZE); cy++) {
          const rec = this.getOrLoadCaveChunk(cx, cy, now);
          rec.formations ??= generateCaveFormations(this.worldSeed, this.worldSize, cx, cy, rec.rocks);
          nodes.push(...rec.formations);
        }
      }
      detail = findCaveFormation(this.worldSeed, this.worldSize, player, reach, nodes, this.alteredCaveRocks);
      best = detail?.node ?? null;
    }
    if (!best) return { hitRock: false, blockedRock: null };
    if (rockDmg <= 0) {
      if (bestDot >= 0.45 && bestDist <= reach + best.radius + 6) {
        return { hitRock: false, blockedRock: { x: best.x, y: best.y } };
      }
      return { hitRock: false, blockedRock: null };
    }

    const { layer, instanceId } = getPlayerWorldLayer(player);
    best.hp = Math.max(0, best.hp - rockDmg);
    if (layer === 'cave') {
      this.alteredCaveRocks.set(best.id, best);
    }
    const isDestroyed = best.hp <= 0;
    if (isDestroyed) {
      best.destroyedAt = now;
      const dropItem: ItemId = best.dropItemId;
      const dropTotal = Math.max(1, best.dropCount);
      for (let d = 0; d < dropTotal; d++) {
        ctx.spawnGroundDrop(dropItem, 1, detail?.x ?? best.x, detail?.y ?? best.y, undefined, undefined, false, undefined, layer, instanceId);
      }
      if (best.bonusStoneDrops && best.bonusStoneDrops > 0) {
        for (let s = 0; s < best.bonusStoneDrops; s++) {
          ctx.spawnGroundDrop('stone', 1, best.x, best.y, undefined, undefined, false, undefined, layer, instanceId);
        }
      }
      player.score += detail ? 1 : best.hasIron ? 18 : 8;
    }

    this.broadcastToLayer(
      ctx,
      layer,
      instanceId,
      {
        type: 'UNDERGROUND_ROCK_HIT',
        layer,
        instanceId,
        id: best.id,
        hp: best.hp,
        maxHp: best.maxHp,
        destroyed: isDestroyed,
        x: detail?.x ?? best.x,
        y: detail?.y ?? best.y
      },
      detail ? undefined : { x: best.x, y: best.y, maxDist: 4200 }
    );
    return { hitRock: true, blockedRock: null };
  }

  public stepRockRespawns(ctx: WorldRoomContext, now: number): void {
    // 1. Respawn mined Massive World Cave rocks
    for (const [rockId, rock] of this.alteredCaveRocks.entries()) {
      if (rock.destroyedAt !== null && now - rock.destroyedAt >= CAVE_ROCK_RESPAWN_MS) {
        rock.destroyedAt = null;
        rock.hp = rock.maxHp;
        this.alteredCaveRocks.delete(rockId);
        this.broadcastToLayer(
          ctx,
          'cave',
          0,
          {
            type: 'UNDERGROUND_ROCK_HIT',
            layer: 'cave',
            instanceId: 0,
            id: rock.id,
            hp: rock.hp,
            maxHp: rock.maxHp,
            destroyed: false,
            x: rock.x,
            y: rock.y
          },
          'formation' in rock ? undefined : { x: rock.x, y: rock.y, maxDist: 4200 }
        );
      }
    }

    // 2. Respawn mined Ruined Mineshaft rocks (while preserving layout until 2-day reset)
    for (const inst of this.mineshafts.values()) {
      for (const rock of inst.rocksById.values()) {
        if (rock.destroyedAt !== null && now - rock.destroyedAt >= MINESHAFT_ROCK_RESPAWN_MS) {
          rock.destroyedAt = null;
          rock.hp = rock.maxHp;
          this.broadcastToLayer(ctx, 'mineshaft', inst.shaftId, {
            type: 'UNDERGROUND_ROCK_HIT',
            layer: 'mineshaft',
            instanceId: inst.shaftId,
            id: rock.id,
            hp: rock.hp,
            maxHp: rock.maxHp,
            destroyed: false,
            x: rock.x,
            y: rock.y
          });
        }
      }
    }
  }
}
