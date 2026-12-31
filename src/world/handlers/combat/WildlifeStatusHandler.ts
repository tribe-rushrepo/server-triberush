import type { ActiveWorldPlayer, WorldAnimalEntity } from '../../../models/types.js';
import {
  CROCODILE_GRAB_COOLDOWN_MS,
  PANTHER_GRAB_COOLDOWN_MS
} from '../../animals/biomeWildlifeAi.js';
import type { WorldRoomContext } from '../roomContext.js';

export const GRAB_STRUGGLE_STEP = 17; // ~6 rapid H presses / mobile taps to break free!
export const GRAB_STRUGGLE_MIN_INTERVAL_MS = 65;
export const VENOM_TICK_INTERVAL_MS = 2000;
export const VENOM_TICK_DAMAGE = 3;

export function notifyGrabBiteState(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  active: boolean,
  source?: 'crocodile' | 'panther',
  progress: number = 0,
  dps: number = 10
): void {
  ctx.emitPlayerEvent(player.id, {
    type: 'GRAB_BITE_STATE',
    active,
    ...(source ? { source } : {}),
    progress: Math.round(progress),
    dps
  });
}

export function applyVenomToPlayerCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  durationMs: number,
  sourceName: string,
  now: number = Date.now(),
  tickDamage: number = VENOM_TICK_DAMAGE,
  tickIntervalMs: number = VENOM_TICK_INTERVAL_MS
): void {
  if (player.isDead || player.skyWalk || player.isAirborneInViper) return;
  const safeDmg = Math.max(1, Math.round(tickDamage));
  const safeInterval = Math.max(500, Math.round(tickIntervalMs));
  player.venomUntil = Math.max(player.venomUntil || 0, now + durationMs);
  if (!player.venomNextTickAt || player.venomNextTickAt < now) {
    player.venomNextTickAt = now + safeInterval;
  }
  player.venomSourceName = sourceName;
  player.venomTickDamage = safeDmg;
  player.venomTickIntervalMs = safeInterval;
  const source: 'blowgun' | 'cobra' = /blowgun/i.test(sourceName) ? 'blowgun' : 'cobra';
  ctx.emitPlayerEvent(player.id, {
    type: 'VENOM_STATE',
    active: true,
    source,
    remainingMs: Math.max(0, player.venomUntil - now),
    tickDamage: safeDmg
  });
}

export function releasePlayerFromGrabBiteCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  escapedByStruggle: boolean,
  now: number = Date.now()
): void {
  const animalId = player.grabbedByAnimalId;
  player.grabbedByAnimalId = null;
  if (typeof animalId === 'number') {
    const predator = ctx.animalService.animalsById.get(animalId);
    if (predator) {
      if (predator.grabTargetPlayerId === player.id) {
        predator.grabTargetPlayerId = null;
        predator.grabEscapeProgress = 0;
        const cdMs = predator.kind === 'crocodile' ? CROCODILE_GRAB_COOLDOWN_MS : PANTHER_GRAB_COOLDOWN_MS;
        predator.grabCooldownUntil = now + cdMs;
      }
      if (escapedByStruggle) {
        const ang = Math.atan2(player.y - predator.y, player.x - predator.x);
        const pushed = ctx.world.resolvePlayerPosition(
          player.x + Math.cos(ang) * 62,
          player.y + Math.sin(ang) * 62
        );
        player.x = pushed.x;
        player.y = pushed.y;
        player.grabImmunityUntil = now + 1200;
        ctx.broadcastProximityEvent(player.x, player.y, {
          type: 'GRAB_GORE_FX',
          x: Math.round(player.x),
          y: Math.round(player.y),
          source: predator.kind === 'crocodile' ? 'crocodile' : 'panther',
          escaped: true
        });
      }
    }
  }
  notifyGrabBiteState(ctx, player, false);
}

/**
 * Handles rapid [H] key presses (desktop) or tap Escape button (mobile/tablet)
 * to pry free from Crocodile or Night Panther Grab-Bite.
 */
export function handleGrabStruggleCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  now: number = Date.now()
): boolean {
  if (player.isDead || typeof player.grabbedByAnimalId !== 'number') return false;
  if (now - (player.lastGrabStruggleAt || 0) < GRAB_STRUGGLE_MIN_INTERVAL_MS) return false;
  player.lastGrabStruggleAt = now;
  const predator = ctx.animalService.animalsById.get(player.grabbedByAnimalId);
  if (!predator || predator.isDead || predator.grabTargetPlayerId !== player.id) {
    releasePlayerFromGrabBiteCore(ctx, player, false, now);
    return false;
  }

  const nextProg = Math.min(100, (predator.grabEscapeProgress || 0) + GRAB_STRUGGLE_STEP);
  predator.grabEscapeProgress = nextProg;
  const src: 'crocodile' | 'panther' = predator.kind === 'crocodile' ? 'crocodile' : 'panther';
  const dps = src === 'panther' ? 15 : 10;

  ctx.broadcastProximityEvent(player.x, player.y, {
    type: 'GRAB_GORE_FX',
    x: Math.round(player.x),
    y: Math.round(player.y),
    source: src,
    escaped: false
  });

  if (nextProg >= 100) {
    releasePlayerFromGrabBiteCore(ctx, player, true, now);
    return true;
  }

  notifyGrabBiteState(ctx, player, true, src, nextProg, dps);
  return true;
}

/**
 * Steps player Grab-Bite pinning and 30-second Cobra Venom continuous damage (-3 per tick).
 */
export function stepPlayerVenomAndGrabCore(
  ctx: WorldRoomContext,
  player: ActiveWorldPlayer,
  now: number
): void {
  if (player.isDead) {
    if (typeof player.grabbedByAnimalId === 'number') {
      releasePlayerFromGrabBiteCore(ctx, player, false, now);
    }
    if (player.venomUntil) {
      player.venomUntil = 0;
      ctx.emitPlayerEvent(player.id, { type: 'VENOM_STATE', active: false, remainingMs: 0, tickDamage: 0 });
    }
    return;
  }

  // Keep player locked to grabbing predator's jaws while Grab-Bite is active
  if (typeof player.grabbedByAnimalId === 'number') {
    if (player.skyWalk || player.isAirborneInViper) {
      releasePlayerFromGrabBiteCore(ctx, player, false, now);
    } else {
      const predator: WorldAnimalEntity | undefined = ctx.animalService.animalsById.get(player.grabbedByAnimalId);
      if (!predator || predator.isDead || predator.grabTargetPlayerId !== player.id) {
        releasePlayerFromGrabBiteCore(ctx, player, false, now);
      } else {
        const jawDist = predator.kind === 'crocodile' ? 36 : 42;
        player.x = predator.x + Math.cos(predator.angle) * jawDist;
        player.y = predator.y + Math.sin(predator.angle) * jawDist;
        player.vx = 0;
        player.vy = 0;
      }
    }
  }

  // Step Cobra Venom / Blowgun Poison continuous DoT
  if (player.venomUntil && player.venomUntil > 0) {
    if (now >= player.venomUntil) {
      player.venomUntil = 0;
      player.venomNextTickAt = 0;
      player.venomTickDamage = undefined;
      player.venomTickIntervalMs = undefined;
      ctx.emitPlayerEvent(player.id, { type: 'VENOM_STATE', active: false, remainingMs: 0, tickDamage: 0 });
    } else if (now >= (player.venomNextTickAt || 0)) {
      const tickInterval = player.venomTickIntervalMs || VENOM_TICK_INTERVAL_MS;
      const tickDmg = player.venomTickDamage || VENOM_TICK_DAMAGE;
      player.venomNextTickAt = now + tickInterval;
      const pLayer = player.worldLayer || 'surface';
      const pInst = pLayer === 'mineshaft' ? (player.worldLayerInstanceId || 0) : 0;
      ctx.combatService.applyEnvironmentalDamage(
        player,
        tickDmg,
        player.venomSourceName || 'Cobra Venom',
        {
          onSpawnDrop: (itemId, count, ox, oy, dur) => ctx.spawnGroundDrop(itemId, count, ox, oy, undefined, undefined, false, dur, pLayer, pInst),
          onBroadcastProximityEvent: (x, y, payload) =>
            pLayer === 'surface'
              ? ctx.broadcastProximityEvent(x, y, payload)
              : ctx.undergroundService.broadcastToLayer(ctx, pLayer, pInst, payload, { x, y, maxDist: 1800 }),
          onBroadcastGlobalEvent: (payload) => ctx.emitRosterEvent(payload),
          onSendPlayerEvent: (pid, payload) => ctx.emitPlayerEvent(pid, payload),
          onSyncInventory: (v) => ctx.syncPlayerInventory(v),
          onPlayerDied: (victim) => {
            ctx.clearPlayerInventoryPersistence(victim.id);
            ctx.clearSessionResume(victim.id);
          }
        }
      );
      if (!player.isDead) {
        const source: 'blowgun' | 'cobra' = /blowgun/i.test(player.venomSourceName || '') ? 'blowgun' : 'cobra';
        ctx.emitPlayerEvent(player.id, {
          type: 'VENOM_STATE',
          active: true,
          source,
          remainingMs: Math.max(0, player.venomUntil - now),
          tickDamage: tickDmg
        });
      }
    }
  }
}

export function buildWildlifeStatusCallbacks(
  ctx: WorldRoomContext,
  nowOrGetter: number | (() => number)
) {
  const getNow = typeof nowOrGetter === 'function' ? nowOrGetter : () => nowOrGetter;
  return {
    onGrabBiteStart: (predator: WorldAnimalEntity, victim: ActiveWorldPlayer, dps: number) => {
      if (victim.isDead || victim.skyWalk || victim.isAirborneInViper) return;
      const src: 'crocodile' | 'panther' = predator.kind === 'crocodile' ? 'crocodile' : 'panther';
      notifyGrabBiteState(ctx, victim, true, src, 0, dps);
      ctx.broadcastProximityEvent(victim.x, victim.y, {
        type: 'GRAB_GORE_FX',
        x: Math.round(victim.x),
        y: Math.round(victim.y),
        source: src,
        escaped: false
      });
    },
    onGrabBitePulse: (
      predator: WorldAnimalEntity,
      victim: ActiveWorldPlayer,
      progress: number,
      dps: number
    ) => {
      if (victim.isDead || victim.skyWalk || victim.isAirborneInViper) return;
      const src: 'crocodile' | 'panther' = predator.kind === 'crocodile' ? 'crocodile' : 'panther';
      notifyGrabBiteState(ctx, victim, true, src, progress, dps);
      ctx.broadcastProximityEvent(victim.x, victim.y, {
        type: 'GRAB_GORE_FX',
        x: Math.round(victim.x),
        y: Math.round(victim.y),
        source: src,
        escaped: false
      });
    },
    onApplyVenom: (
      victim: ActiveWorldPlayer,
      durationMs: number,
      _tickDamage: number,
      sourceName: string
    ) => {
      applyVenomToPlayerCore(ctx, victim, durationMs, sourceName, getNow());
    },
    onRemoveGroundDrop: (dropId: number) => {
      if (ctx.groundDrops.delete(dropId)) {
        ctx.emitRosterEvent({ type: 'DROP_COLLECTED', dropId, collectorShortId: 0 });
      }
    },
    onAnimalSpeak: (animal: WorldAnimalEntity, text: string, durationMs: number) => {
      ctx.broadcastProximityEvent(animal.x, animal.y, {
        type: 'ANIMAL_SPEAK',
        animalId: animal.id,
        text,
        durationMs
      });
    },
    onAnimalHowl: (animal: WorldAnimalEntity, variant: 0 | 1) => {
      ctx.broadcastProximityEvent(animal.x, animal.y, {
        type: 'ANIMAL_HOWL',
        animalId: animal.id,
        x: Math.round(animal.x),
        y: Math.round(animal.y),
        variant
      });
    },
    getNpcById: (npcId: number) => ctx.npcTribeService?.npcsById.get(npcId),
    queryNearbyNpcs: (x: number, y: number, radius: number) =>
      ctx.npcTribeService ? ctx.npcTribeService.queryNearbyNpcs(x, y, radius) : [],
    onPredatorAttackNpc: (predator: WorldAnimalEntity, npcId: number, damage: number, dirX: number, dirY: number, knockback: number) => {
      ctx.npcTribeService?.damageNpcByPredator(ctx, npcId, predator.id, damage, dirX, dirY, knockback, getNow());
    }
  };
}
