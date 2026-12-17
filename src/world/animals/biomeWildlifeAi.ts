import { getItemDef } from '../../data/items/index.js';
import type {
  ActiveWorldPlayer,
  DayPhaseName,
  WorldAnimalEntity,
  WorldGroundDrop
} from '../../models/types.js';
import type { SeededWorld } from '../SeededWorld.js';
import { classifyArchipelagoPoint, isStrictLandGrassPoint } from '../terrain/islandArchipelago.js';
import type { AnimalStepCallbacks } from './animalConfig.js';
import { stepDeerHartGreeting } from './biomeWildlifeCatalog.js';

export const CROCODILE_GRAB_COOLDOWN_MS = 10_000;
export const PANTHER_GRAB_COOLDOWN_MS = 6_000;
export const COBRA_VENOM_DURATION_MS = 30_000;
export const BEAR_TERRITORY_RING_RADIUS = 220;

export interface BiomeWildlifeAiContext {
  world: SeededWorld;
  animal: WorldAnimalEntity;
  allAnimals: ReadonlyArray<WorldAnimalEntity>;
  queryNearbyAnimals?: (x: number, y: number, radius: number) => ReadonlyArray<WorldAnimalEntity>;
  animalsById: ReadonlyMap<number, WorldAnimalEntity>;
  dt: number;
  now: number;
  dayPhase: DayPhaseName;
  activePlayers: ReadonlyArray<ActiveWorldPlayer>;
  playersById?: ReadonlyMap<string, ActiveWorldPlayer>;
  groundDrops?: ReadonlyMap<number, WorldGroundDrop>;
  callbacks?: AnimalStepCallbacks;
  onRemoveGroundDrop?: (dropId: number) => void;
}

const biomeMovePosScratch = { x: 0, y: 0 };

function moveWithBounds(
  world: SeededWorld,
  a: WorldAnimalEntity,
  vx: number,
  vy: number,
  dt: number,
  allowSand: boolean,
  allowFrozenOrLake: boolean
): boolean {
  const cx = a.x + (vx + a.kbVx) * dt;
  const cy = a.y + (vy + a.kbVy) * dt;
  const res = world.resolvePositionInto(cx, cy, a.radius, biomeMovePosScratch);
  if (!allowFrozenOrLake && !allowSand) {
    if (!isStrictLandGrassPoint(res.x, res.y, world.size, 0.015)) return false;
  } else {
    const info = classifyArchipelagoPoint(res.x, res.y, world.size);
    if (info.isSeawater && !allowFrozenOrLake) return false;
    if (!allowSand && info.isSandy) return false;
    if (!allowFrozenOrLake && !info.isSnowy && !isStrictLandGrassPoint(res.x, res.y, world.size, 0.015)) {
      return false;
    }
  }
  a.x = res.x;
  a.y = res.y;
  const speed = Math.hypot(vx, vy);
  a.isMoving = speed > 4;
  if (speed > 4) a.angle = Math.atan2(vy, vx);
  return true;
}

function findNearestPlayer(
  players: ReadonlyArray<ActiveWorldPlayer>,
  x: number,
  y: number,
  maxDist: number
): { player: ActiveWorldPlayer; dist: number } | null {
  let best: ActiveWorldPlayer | null = null;
  let bestDist = maxDist;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.isDead || p.aboardBoatId) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist } : null;
}

function stepGenericRoam(
  world: SeededWorld,
  a: WorldAnimalEntity,
  dt: number,
  now: number,
  allowSand: boolean,
  allowLake: boolean
): boolean {
  if (now < a.fleeUntil) {
    if (now - a.lastDamagedAt < 180) return false;
    const moved = moveWithBounds(
      world,
      a,
      a.fleeDirX * a.fleeSpeed,
      a.fleeDirY * a.fleeSpeed,
      dt,
      allowSand,
      allowLake
    );
    if (!moved) {
      const nextA = Math.atan2(a.fleeDirY, a.fleeDirX) + (a.id % 2 === 0 ? 1.1 : -1.1);
      a.fleeDirX = Math.cos(nextA);
      a.fleeDirY = Math.sin(nextA);
    }
    return moved;
  }
  const dx = a.wanderTargetX - a.x;
  const dy = a.wanderTargetY - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 18 || now > a.wanderWaitUntil + 6000) {
    a.isMoving = false;
    if (now >= a.wanderWaitUntil) {
      const ang = Math.random() * Math.PI * 2;
      const step = 90 + Math.random() * Math.min(280, a.homeRadius * 0.45);
      const back = Math.hypot(a.x - a.homeX, a.y - a.homeY) > a.homeRadius * 0.85;
      const dir = back ? Math.atan2(a.homeY - a.y, a.homeX - a.x) + (Math.random() - 0.5) * 0.7 : ang;
      a.wanderTargetX = a.x + Math.cos(dir) * step;
      a.wanderTargetY = a.y + Math.sin(dir) * step;
      a.wanderWaitUntil = now + 1400 + Math.floor(Math.random() * 2400);
    }
    return false;
  }
  const moved = moveWithBounds(
    world,
    a,
    (dx / dist) * a.roamSpeed,
    (dy / dist) * a.roamSpeed,
    dt,
    allowSand,
    allowLake
  );
  if (!moved) {
    a.wanderTargetX = a.homeX;
    a.wanderTargetY = a.homeY;
    a.wanderWaitUntil = now + 900;
  }
  return moved;
}

export function stepBiomeWildlifeEntity(ctx: BiomeWildlifeAiContext): boolean {
  const { world, animal: a, allAnimals, animalsById, dt, now, activePlayers, playersById, groundDrops, callbacks } = ctx;

  // Despawn temporary angry Ant Swarm soldiers once their lifetime expires
  if (a.despawnAt && now >= a.despawnAt) {
    a.isDead = true;
    a.respawnAt = null;
    a.isMoving = false;
    return false;
  }

  // ---- 1. ANT COLONY MOUND (Stationary base; forages nearby dropped food into mound) ----
  if (a.kind === 'ant_mound') {
    a.isMoving = false;
    return false;
  }

  // ---- 2. ANT SWARM (Forages dropped food for mound OR attacks player in angry group!) ----
  if (a.kind === 'ant_swarm') {
    if (a.aggroTargetId && playersById) {
      const target = playersById.get(a.aggroTargetId);
      if (target && !target.isDead && Math.hypot(target.x - a.x, target.y - a.y) < 760) {
        const dx = target.x - a.x;
        const dy = target.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d > a.radius + 22) {
          return moveWithBounds(world, a, (dx / d) * a.fleeSpeed, (dy / d) * a.fleeSpeed, dt, true, false);
        }
        if (now >= (a.nextAttackAt || 0)) {
          a.nextAttackAt = now + 850;
          a.attackAnimUntil = now + 260;
          callbacks?.onPredatorAttackPlayer(a, target, 3, 'Swarmed by Angry Ants', false);
        }
        a.isMoving = false;
        return false;
      }
      a.aggroTargetId = null;
    }
    // Peaceful worker ant: look for nearby dropped food and carry back to mound!
    if (groundDrops && a.antColonyId) {
      const mound = animalsById.get(a.antColonyId);
      if (mound && !mound.isDead) {
        if (a.carriedItemId) {
          const dx = mound.x - a.x;
          const dy = mound.y - a.y;
          const d = Math.hypot(dx, dy);
          if (d < 34) {
            mound.storedFoodItems = mound.storedFoodItems || [];
            if (mound.storedFoodItems.length < 12) {
              mound.storedFoodItems.push({ itemId: a.carriedItemId, count: a.carriedItemCount || 1 });
            }
            a.carriedItemId = null;
            a.carriedItemCount = 0;
            a.isMoving = false;
            return false;
          }
          return moveWithBounds(world, a, (dx / d) * a.roamSpeed, (dy / d) * a.roamSpeed, dt, true, false);
        }
        for (const drop of groundDrops.values()) {
          const def = getItemDef(drop.itemId);
          if (!def?.food) continue;
          const d = Math.hypot(drop.x - a.x, drop.y - a.y);
          if (d < 340) {
            if (d < 24) {
              a.carriedItemId = drop.itemId;
              a.carriedItemCount = 1;
              ctx.onRemoveGroundDrop?.(drop.id);
              return true;
            }
            return moveWithBounds(world, a, ((drop.x - a.x) / d) * a.roamSpeed, ((drop.y - a.y) / d) * a.roamSpeed, dt, true, false);
          }
        }
      }
    }
    return stepGenericRoam(world, a, dt, now, true, false);
  }

  // ---- 3. CROCODILE (Duck-free Crocodile Lake + Grab-Bite players OR animals + 10s CD!) ----
  if (a.kind === 'crocodile') {
    if (a.grabTargetPlayerId && playersById) {
      const victim = playersById.get(a.grabTargetPlayerId);
      if (!victim || victim.isDead || victim.grabbedByAnimalId !== a.id) {
        a.grabTargetPlayerId = null;
        a.aggroTargetId = null;
      } else {
        a.angle = Math.atan2(victim.y - a.y, victim.x - a.x);
        a.attackAnimUntil = now + 260;
        a.isMoving = false;
        a.grabEscapeProgress = Math.max(0, (a.grabEscapeProgress || 0) - 10 * dt);
        if (now >= (a.grabNextDmgAt || 0)) {
          a.grabNextDmgAt = now + 1000;
          callbacks?.onPredatorAttackPlayer(a, victim, 10, 'Mauled in Crocodile Grab-Bite', false);
          callbacks?.onGrabBitePulse?.(a, victim, a.grabEscapeProgress || 0, 10);
        }
        return false;
      }
    }

    // Grab-Bite another animal entering Crocodile's lake!
    if (a.grabTargetAnimalId) {
      const prey = animalsById.get(a.grabTargetAnimalId);
      if (!prey || prey.isDead || Math.hypot(prey.x - a.homeX, prey.y - a.homeY) > a.homeRadius + 90) {
        a.grabTargetAnimalId = null;
      } else {
        a.angle = Math.atan2(prey.y - a.y, prey.x - a.x);
        prey.x = a.x + Math.cos(a.angle) * 32;
        prey.y = a.y + Math.sin(a.angle) * 32;
        a.attackAnimUntil = now + 260;
        if (now >= (a.grabNextDmgAt || 0)) {
          a.grabNextDmgAt = now + 900;
          prey.hp = Math.max(0, prey.hp - 18);
          if (prey.hp <= 0) {
            prey.isDead = true;
            prey.respawnAt = now + 75_000;
            a.grabTargetAnimalId = null;
            a.grabCooldownUntil = now + CROCODILE_GRAB_COOLDOWN_MS;
          }
        }
        return true;
      }
    }

    const canGrab = now >= (a.grabCooldownUntil || 0);
    const nearP = findNearestPlayer(activePlayers, a.x, a.y, 260);
    if (nearP && Math.hypot(nearP.player.x - a.homeX, nearP.player.y - a.homeY) <= a.homeRadius + 110) {
      const dx = nearP.player.x - a.x;
      const dy = nearP.player.y - a.y;
      const d = Math.hypot(dx, dy);
      a.aggroTargetId = nearP.player.id;
      if (d <= a.radius + 32) {
        if (canGrab && !nearP.player.grabbedByAnimalId && now >= (nearP.player.grabImmunityUntil || 0)) {
          a.grabTargetPlayerId = nearP.player.id;
          a.grabEscapeProgress = 0;
          a.grabNextDmgAt = now + 600;
          nearP.player.grabbedByAnimalId = a.id;
          callbacks?.onGrabBiteStart?.(a, nearP.player, 10);
        } else if (now >= (a.nextAttackAt || 0)) {
          a.nextAttackAt = now + 1250;
          a.attackAnimUntil = now + 320;
          callbacks?.onPredatorAttackPlayer(a, nearP.player, 14, 'Bitten by a Crocodile', false);
        }
        return false;
      }
      const spd = canGrab ? a.fleeSpeed : 165;
      return moveWithBounds(world, a, (dx / d) * spd, (dy / d) * spd, dt, true, true);
    }

    // Opportunistically grab any non-crocodile animal that wanders too close to the lake!
    if (canGrab) {
      const candidates = ctx.queryNearbyAnimals ? ctx.queryNearbyAnimals(a.x, a.y, 160) : allAnimals;
      for (let i = 0; i < candidates.length; i++) {
        const prey = candidates[i];
        if (prey.id === a.id || prey.isDead || prey.kind === 'crocodile' || prey.kind === 'ant_mound' || prey.isAirborne) continue;
        const d = Math.hypot(prey.x - a.x, prey.y - a.y);
        if (d < 150 && Math.hypot(prey.x - a.homeX, prey.y - a.homeY) <= a.homeRadius + 75) {
          if (d < a.radius + prey.radius + 14) {
            a.grabTargetAnimalId = prey.id;
            a.grabNextDmgAt = now + 600;
            return true;
          }
          return moveWithBounds(world, a, ((prey.x - a.x) / d) * a.fleeSpeed, ((prey.y - a.y) / d) * a.fleeSpeed, dt, true, true);
        }
      }
    }
    a.aggroTargetId = null;
    return stepGenericRoam(world, a, dt, now, true, true);
  }

  // ---- 4. NIGHT PANTHER (Night-only + 410 px/s >> humans + Grab-Bite 15 DMG/s + spam H/Tap!) ----
  if (a.kind === 'panther') {
    if (a.grabTargetPlayerId && playersById) {
      const victim = playersById.get(a.grabTargetPlayerId);
      if (!victim || victim.isDead || victim.grabbedByAnimalId !== a.id) {
        a.grabTargetPlayerId = null;
        a.aggroTargetId = null;
      } else {
        a.angle = Math.atan2(victim.y - a.y, victim.x - a.x);
        a.attackAnimUntil = now + 260;
        a.isMoving = false;
        a.grabEscapeProgress = Math.max(0, (a.grabEscapeProgress || 0) - 11 * dt);
        if (now >= (a.grabNextDmgAt || 0)) {
          a.grabNextDmgAt = now + 1000;
          callbacks?.onPredatorAttackPlayer(a, victim, 15, 'Torn by Night Panther Grab-Bite', false);
          callbacks?.onGrabBitePulse?.(a, victim, a.grabEscapeProgress || 0, 15);
        }
        return false;
      }
    }
    const nearP = findNearestPlayer(activePlayers, a.x, a.y, 440);
    if (nearP) {
      const dx = nearP.player.x - a.x;
      const dy = nearP.player.y - a.y;
      const d = Math.hypot(dx, dy);
      a.aggroTargetId = nearP.player.id;
      const canGrab = now >= (a.grabCooldownUntil || 0);
      if (d <= a.radius + 30) {
        if (canGrab && !nearP.player.grabbedByAnimalId && now >= (nearP.player.grabImmunityUntil || 0)) {
          a.grabTargetPlayerId = nearP.player.id;
          a.grabEscapeProgress = 0;
          a.grabNextDmgAt = now + 500;
          a.lionSneakReady = false;
          nearP.player.grabbedByAnimalId = a.id;
          callbacks?.onGrabBiteStart?.(a, nearP.player, 15);
        } else if (now >= (a.nextAttackAt || 0)) {
          a.nextAttackAt = now + 950;
          a.attackAnimUntil = now + 280;
          callbacks?.onPredatorAttackPlayer(a, nearP.player, 18, 'Slashed by Night Panther', false);
        }
        return false;
      }
      const spd = a.lionSneakReady && d > 190 ? 190 : a.fleeSpeed; // Stalk then explosive 410 px/s rush!
      return moveWithBounds(world, a, (dx / d) * spd, (dy / d) * spd, dt, true, false);
    }
    a.aggroTargetId = null;
    a.lionSneakReady = true;
    return stepGenericRoam(world, a, dt, now, false, false);
  }

  // ---- 5. VENOMOUS COBRA (Hides under trees + flares hood + 10 DMG bite + 30s Venom -3 DMG!) ----
  if (a.kind === 'cobra') {
    const nearP = findNearestPlayer(activePlayers, a.x, a.y, 240);
    if (nearP) {
      a.hoodFlared = true;
      a.lionSneakReady = true; // Encoded on flags bit4 so frontend flares detailed cobra hood!
      a.lionSpotted = false;
      a.aggroTargetId = nearP.player.id;
      const dx = nearP.player.x - a.x;
      const dy = nearP.player.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d <= a.radius + 28) {
        a.angle = Math.atan2(dy, dx);
        if (now >= (a.nextAttackAt || 0)) {
          a.nextAttackAt = now + 1500;
          a.attackAnimUntil = now + 320;
          callbacks?.onPredatorAttackPlayer(a, nearP.player, 10, 'Bitten by a Venomous Cobra', false);
          callbacks?.onApplyVenom?.(nearP.player, COBRA_VENOM_DURATION_MS, 3, 'Cobra Venom');
        }
        return false;
      }
      return moveWithBounds(world, a, (dx / d) * a.fleeSpeed, (dy / d) * a.fleeSpeed, dt, false, false);
    }
    a.hoodFlared = false;
    a.lionSneakReady = false;
    a.aggroTargetId = null;
    // If stationed under a tree, coils patiently near trunk waiting for prey!
    if (a.perchTreeId && Math.hypot(a.x - a.homeX, a.y - a.homeY) < 70 && Math.random() < 0.7) {
      a.isMoving = false;
      return false;
    }
    return stepGenericRoam(world, a, dt, now, false, false);
  }

  // ---- 6. PEACOCK (Sees player -> walks closer not too close -> turns 180 deg -> fans tail!) ----
  if (a.kind === 'peacock') {
    if (now < a.fleeUntil) {
      a.peacockState = 'idle';
      a.lionSneakReady = false;
      return stepGenericRoam(world, a, dt, now, false, false);
    }
    const nearP = findNearestPlayer(activePlayers, a.x, a.y, 260);
    if (nearP) {
      const dx = nearP.player.x - a.x;
      const dy = nearP.player.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 125) {
        a.peacockState = 'approach';
        a.lionSneakReady = false;
        return moveWithBounds(world, a, (dx / d) * 86, (dy / d) * 86, dt, false, false);
      }
      // Reached polite display distance (~115px): turn around 180 deg & open full tail fan!
      a.peacockState = 'fan';
      a.angle = Math.atan2(a.y - nearP.player.y, a.x - nearP.player.x);
      a.lionSneakReady = true; // Encoded on flags bit4 so frontend fans iridescent ocelli train!
      a.lionSpotted = false;
      a.isMoving = false;
      return false;
    }
    a.peacockState = 'idle';
    a.lionSneakReady = false;
    return stepGenericRoam(world, a, dt, now, false, false);
  }

  // ---- 7. TIGER (60 DMG Sneak Attack, 10 DMG normal, runs 375 px/s > player sprint!) ----
  if (a.kind === 'tiger') {
    if (!a.lionSneakReady && now >= (a.stealthCooldownUntil || 0)) {
      a.lionSneakReady = true;
      a.lionSpotted = false;
    }
    const nearP = findNearestPlayer(activePlayers, a.x, a.y, 400);
    if (nearP) {
      const dx = nearP.player.x - a.x;
      const dy = nearP.player.y - a.y;
      const d = Math.hypot(dx, dy);
      a.aggroTargetId = nearP.player.id;
      if (d <= a.radius + 32) {
        if (now >= (a.nextAttackAt || 0)) {
          const isSneak = Boolean(a.lionSneakReady);
          const dmg = isSneak ? 60 : 10;
          a.lionSneakReady = false;
          a.stealthCooldownUntil = now + 14_000;
          a.nextAttackAt = now + 1050;
          a.attackAnimUntil = now + 340;
          callbacks?.onPredatorAttackPlayer(
            a,
            nearP.player,
            dmg,
            isSneak ? 'Ambushed by Tiger Sneak Attack' : 'Clawed by a Tiger',
            isSneak
          );
        }
        return false;
      }
      return moveWithBounds(world, a, (dx / d) * a.fleeSpeed, (dy / d) * a.fleeSpeed, dt, false, false);
    }
    a.aggroTargetId = null;
    return stepGenericRoam(world, a, dt, now, false, false);
  }

  // ---- 8. OAK GRIZZLY BEAR (Invisible Circle 50% Aggro Trigger on Entry; Exit & Re-enter Re-rolls!) ----
  if (a.kind === 'bear') {
    if (!a.bearInsidePlayerIds) a.bearInsidePlayerIds = new Set();
    for (let i = 0; i < activePlayers.length; i++) {
      const p = activePlayers[i];
      if (p.isDead || p.aboardBoatId) {
        a.bearInsidePlayerIds.delete(p.id);
        continue;
      }
      const d = Math.hypot(p.x - a.x, p.y - a.y);
      const wasInside = a.bearInsidePlayerIds.has(p.id);
      if (!wasInside && d <= BEAR_TERRITORY_RING_RADIUS) {
        a.bearInsidePlayerIds.add(p.id);
        // 50% chance to attack strictly when stepping into Bear's invisible circle!
        if (Math.random() < 0.5) {
          a.aggroTargetId = p.id;
        }
      } else if (wasInside && d > BEAR_TERRITORY_RING_RADIUS + 26) {
        a.bearInsidePlayerIds.delete(p.id);
        if (a.aggroTargetId === p.id && d > 380) a.aggroTargetId = null;
      }
    }
    if (a.aggroTargetId && playersById) {
      const target = playersById.get(a.aggroTargetId);
      if (target && !target.isDead && Math.hypot(target.x - a.x, target.y - a.y) < 460) {
        const dx = target.x - a.x;
        const dy = target.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d <= a.radius + 32) {
          if (now >= (a.nextAttackAt || 0)) {
            a.nextAttackAt = now + 1250;
            a.attackAnimUntil = now + 340;
            callbacks?.onPredatorAttackPlayer(a, target, 24, 'Mauled by a Grizzly Bear', false);
          }
          return false;
        }
        return moveWithBounds(world, a, (dx / d) * a.fleeSpeed, (dy / d) * a.fleeSpeed, dt, false, false);
      }
      a.aggroTargetId = null;
    }
    return stepGenericRoam(world, a, dt, now, false, false);
  }

  // ---- 9. POLAR BEAR & SMALL POLAR BEAR CUB (Attacks humans immediately on sight!) ----
  if (a.kind === 'polar_bear') {
    const nearP = findNearestPlayer(activePlayers, a.x, a.y, 350);
    if (nearP) {
      const dx = nearP.player.x - a.x;
      const dy = nearP.player.y - a.y;
      const d = Math.hypot(dx, dy);
      a.aggroTargetId = nearP.player.id;
      if (d <= a.radius + 32) {
        if (now >= (a.nextAttackAt || 0)) {
          a.nextAttackAt = now + 1250;
          a.attackAnimUntil = now + 340;
          callbacks?.onPredatorAttackPlayer(a, nearP.player, 26, 'Mauled by a Polar Bear', false);
        }
        return false;
      }
      return moveWithBounds(world, a, (dx / d) * a.fleeSpeed, (dy / d) * a.fleeSpeed, dt, true, true);
    }
    a.aggroTargetId = null;
    return stepGenericRoam(world, a, dt, now, true, true);
  }

  if (a.kind === 'polar_bear_cub') {
    const parent = a.parentAnimalId ? animalsById.get(a.parentAnimalId) : null;
    if (parent && !parent.isDead && now >= a.fleeUntil) {
      const dx = parent.x - a.x;
      const dy = parent.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 68) {
        return moveWithBounds(world, a, (dx / d) * Math.min(a.fleeSpeed, d * 2.2), (dy / d) * Math.min(a.fleeSpeed, d * 2.2), dt, true, true);
      }
    }
    return stepGenericRoam(world, a, dt, now, true, true);
  }

  // ---- 10. SNOW LEOPARD (Peaceful neutral — ONLY attacks if provoked/attacked!) ----
  if (a.kind === 'snow_leopard') {
    if (a.aggroTargetId && playersById) {
      const target = playersById.get(a.aggroTargetId);
      if (target && !target.isDead && Math.hypot(target.x - a.x, target.y - a.y) < 540) {
        const dx = target.x - a.x;
        const dy = target.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d <= a.radius + 28) {
          if (now >= (a.nextAttackAt || 0)) {
            a.nextAttackAt = now + 1000;
            a.attackAnimUntil = now + 300;
            callbacks?.onPredatorAttackPlayer(a, target, 22, 'Mauled by a Provoked Snow Leopard', false);
          }
          return false;
        }
        return moveWithBounds(world, a, (dx / d) * a.fleeSpeed, (dy / d) * a.fleeSpeed, dt, true, true);
      }
      a.aggroTargetId = null;
    }
    return stepGenericRoam(world, a, dt, now, true, true);
  }

  // ---- 11. ARCTIC OWL (10% Rare; perches on top of Snowy Trees, glides between canopies) ----
  if (a.kind === 'arctic_owl') {
    a.isAirborne = true; // Always perched on tree top or gliding above canopy!
    if (now >= (a.birdPhaseUntil || 0)) {
      a.birdPhaseUntil = now + 7000 + Math.floor(Math.random() * 8000);
      const tree = a.perchTreeId ? world.treesById.get(a.perchTreeId) : null;
      if (tree && !tree.destroyedAt) {
        a.wanderTargetX = tree.x;
        a.wanderTargetY = tree.y;
      }
    }
    const dx = a.wanderTargetX - a.x;
    const dy = a.wanderTargetY - a.y;
    const d = Math.hypot(dx, dy);
    if (d > 14) {
      a.x += (dx / d) * 140 * dt;
      a.y += (dy / d) * 140 * dt;
      a.angle = Math.atan2(dy, dx);
      a.isMoving = true;
      return true;
    }
    a.isMoving = false;
    return false;
  }

  // ---- 12. WOLVERINE (Climbs up Snowy Trees + hunts players AND Arctic Rabbits!) ----
  if (a.kind === 'wolverine') {
    if (a.isTreeClimbing && now >= (a.treeClimbUntil || 0)) {
      a.isTreeClimbing = false;
      a.isAirborne = false;
    }
    const nearP = findNearestPlayer(activePlayers, a.x, a.y, 290);
    if (nearP && !a.isTreeClimbing) {
      const dx = nearP.player.x - a.x;
      const dy = nearP.player.y - a.y;
      const d = Math.hypot(dx, dy);
      a.aggroTargetId = nearP.player.id;
      if (d <= a.radius + 28) {
        if (now >= (a.nextAttackAt || 0)) {
          a.nextAttackAt = now + 1050;
          a.attackAnimUntil = now + 290;
          callbacks?.onPredatorAttackPlayer(a, nearP.player, 18, 'Bitten by a Wolverine', false);
        }
        return false;
      }
      return moveWithBounds(world, a, (dx / d) * a.fleeSpeed, (dy / d) * a.fleeSpeed, dt, true, true);
    }
    a.aggroTargetId = null;

    // Hunt nearby Arctic Rabbits!
    if (!a.isTreeClimbing) {
      const candidates = ctx.queryNearbyAnimals ? ctx.queryNearbyAnimals(a.x, a.y, 350) : allAnimals;
      for (let i = 0; i < candidates.length; i++) {
        const prey = candidates[i];
        if (prey.kind !== 'arctic_rabbit' || prey.isDead) continue;
        const d = Math.hypot(prey.x - a.x, prey.y - a.y);
        if (d < 340) {
          if (d <= a.radius + prey.radius + 14) {
            if (now >= (a.nextAttackAt || 0)) {
              a.nextAttackAt = now + 900;
              a.attackAnimUntil = now + 280;
              prey.hp = Math.max(0, prey.hp - 20);
              if (prey.hp <= 0) { prey.isDead = true; prey.respawnAt = now + 75_000; }
            }
            return false;
          }
          return moveWithBounds(world, a, ((prey.x - a.x) / d) * a.fleeSpeed, ((prey.y - a.y) / d) * a.fleeSpeed, dt, true, true);
        }
      }
      // Occasionally climb up onto a nearby Snowy Tree!
      if (Math.random() < 0.004) {
        const nearbyTrees = world.queryNearbyTrees(a.x, a.y);
        const snowTree = nearbyTrees.find((t) => t.isSnow && !t.destroyedAt && Math.hypot(t.x - a.x, t.y - a.y) <= 210);
        if (snowTree) {
          a.isTreeClimbing = true;
          a.isAirborne = true; // Renders ON TOP of tree canopy!
          a.treeClimbUntil = now + 4500;
          a.x = snowTree.x;
          a.y = snowTree.y;
          a.isMoving = false;
          return true;
        }
      }
    }
    return a.isTreeClimbing ? false : stepGenericRoam(world, a, dt, now, true, true);
  }

  // ---- 13. PENGUIN (Ice belly-slide + snowy sand waddle), WALRUS, ARCTIC TERN, REINDEER, DEER, HORSE, RABBITS, FOX ----
  if (a.kind === 'arctic_tern') {
    a.isAirborne = true;
    const dx = a.wanderTargetX - a.x; const dy = a.wanderTargetY - a.y; const d = Math.hypot(dx, dy);
    if (d < 40 || now >= (a.birdPhaseUntil || 0)) {
      const ang = Math.random() * Math.PI * 2; const dist = 260 + Math.random() * 520;
      a.wanderTargetX = a.homeX + Math.cos(ang) * dist; a.wanderTargetY = a.homeY + Math.sin(ang) * dist;
      a.birdPhaseUntil = now + 4000 + Math.floor(Math.random() * 3500);
      return false;
    }
    a.x += (dx / d) * 165 * dt; a.y += (dy / d) * 165 * dt;
    a.angle = Math.atan2(dy, dx); a.isMoving = true;
    return true;
  }

  if (a.kind === 'penguin') {
    const onIce = Boolean(a.homeWaterKind === 'lake' && Math.hypot(a.x - a.homeX, a.y - a.homeY) < a.homeRadius * 0.85);
    a.lionSneakReady = onIce && a.isMoving; a.lionSpotted = false;
    return stepGenericRoam(world, a, dt, now, true, true);
  }

  if (a.kind === 'walrus') {
    if (a.aggroTargetId && playersById) {
      const target = playersById.get(a.aggroTargetId);
      if (target && !target.isDead && Math.hypot(target.x - a.x, target.y - a.y) < 340) {
        const dx = target.x - a.x; const dy = target.y - a.y; const d = Math.hypot(dx, dy);
        if (d <= a.radius + 32) {
          if (now >= (a.nextAttackAt || 0)) {
            a.nextAttackAt = now + 1350; a.attackAnimUntil = now + 350;
            callbacks?.onPredatorAttackPlayer(a, target, 24, 'Gored by Walrus Tusks', false);
          }
          return false;
        }
        return moveWithBounds(world, a, (dx / d) * 145, (dy / d) * 145, dt, true, true);
      }
      a.aggroTargetId = null;
    }
    return stepGenericRoam(world, a, dt, now, true, false);
  }

  if (a.kind === 'deer') {
    const greet = stepDeerHartGreeting(a, activePlayers, now, callbacks, (vx, vy) => moveWithBounds(world, a, vx, vy, dt, false, false));
    if (greet.handled) return greet.moved;
  }
  const isSnowCritter = a.kind === 'reindeer' || a.kind === 'arctic_fox' || a.kind === 'arctic_rabbit';
  return stepGenericRoam(world, a, dt, now, isSnowCritter, isSnowCritter);
}
