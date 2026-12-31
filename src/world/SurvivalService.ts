import { CONFIG } from '../config/index.js';
import type { ActiveWorldPlayer } from '../models/types.js';
import { computeBowMovementMultiplier } from './handlers/combat/BowAndQuiverHandler.js';

export interface SurvivalDamageEvent {
  player: ActiveWorldPlayer;
  damage: number;
  cause: 'Starved in the Forest';
}

/**
 * Server-Authoritative Survival Vitals Service (3 Clean Vitals: HP, Hunger, Stamina):
 * Manages Grounded Walking vs Sprinting (Stamina), balanced Hunger drain & starvation,
 * and Campfire hearth healing (+1 HP/sec when Hunger >= 60%).
 */
export interface ShelterCheck {
  nearCampfire: boolean;
  insideHut: boolean;
}

export class SurvivalService {
  private readonly stepResultScratch: {
    effectiveBaseSpeed: number;
    vitalsChanged: boolean;
    exhaustedChanged: boolean;
    damageEvent: SurvivalDamageEvent | null;
  } = { effectiveBaseSpeed: 0, vitalsChanged: false, exhaustedChanged: false, damageEvent: null };

  public stepPlayerSurvival(
    p: ActiveWorldPlayer,
    dt: number,
    now: number,
    checkShelterFn?: (x: number, y: number) => ShelterCheck
  ): {
    effectiveBaseSpeed: number;
    vitalsChanged: boolean;
    exhaustedChanged: boolean;
    damageEvent: SurvivalDamageEvent | null;
  } {
    const out = this.stepResultScratch;
    if (p.isDead || p.skyWalk) {
      out.effectiveBaseSpeed = 0;
      out.vitalsChanged = false;
      out.exhaustedChanged = false;
      out.damageEvent = null;
      return out;
    }

    const prevHp = Math.round(p.hp);
    const prevStm = Math.round(p.stamina);
    const prevHgr = Math.round(p.hunger);
    const prevExhausted = Boolean(p.isExhausted);
    const hasSpawnGrace = now < p.spawnProtectedUntil;

    const bowMove = computeBowMovementMultiplier(p, now);
    const isMoving = Math.abs(p.moveX) > 0.01 || Math.abs(p.moveY) > 0.01;
    const activelySprinting =
      bowMove.allowSprint && p.isSprinting && !p.isExhausted && isMoving && p.stamina > 0;

    // 1. Stamina (Sprinting vs Recovery)
    if (activelySprinting) {
      p.lastSprintAt = now;
      p.stamina = Math.max(0, p.stamina - CONFIG.STAMINA_DRAIN_PER_SEC * dt);
      if (p.stamina <= 0.1) {
        p.stamina = 0;
        p.isExhausted = true;
      }
    } else if (now - p.lastSprintAt >= CONFIG.STAMINA_REGEN_DELAY_MS) {
      p.stamina = Math.min(
        p.maxStamina,
        p.stamina + CONFIG.STAMINA_REGEN_PER_SEC * dt
      );
      if (p.isExhausted && p.stamina >= CONFIG.STAMINA_MIN_TO_START_SPRINT) {
        p.isExhausted = false;
      }
    }

    // 2. Balanced Hunger Drain & Starvation Tick (Spawn Protection grants environmental grace)
    const hungerDrain = activelySprinting
      ? CONFIG.HUNGER_DRAIN_SPRINT_PER_SEC
      : CONFIG.HUNGER_DRAIN_WALK_PER_SEC;
    p.hunger = Math.max(0, p.hunger - hungerDrain * dt);

    let damageEvent: SurvivalDamageEvent | null = null;
    if (p.hunger <= 0 && !hasSpawnGrace) {
      if (now - p.lastStarveTickAt >= CONFIG.STARVATION_TICK_MS) {
        p.lastStarveTickAt = now;
        damageEvent = {
          player: p,
          damage: CONFIG.STARVATION_DMG,
          cause: 'Starved in the Forest'
        };
      }
    } else {
      p.lastStarveTickAt = now;
    }

    // 3. Campfire Hearth Recovery: +1 HP/sec when near a Campfire and well-fed (Hunger >= 60%)
    const shelter = checkShelterFn
      ? checkShelterFn(p.x, p.y)
      : { nearCampfire: false, insideHut: false };

    if (
      shelter.nearCampfire &&
      p.hunger >= 60 &&
      p.hp < p.maxHp &&
      now - p.lastHearthHealAt >= 1000
    ) {
      p.lastHearthHealAt = now;
      p.hp = Math.min(p.maxHp, p.hp + CONFIG.CAMPFIRE_HEAL_PER_SEC);
    }

    const effectiveBaseSpeed =
      (activelySprinting ? CONFIG.PLAYER_SPRINT_SPEED : CONFIG.PLAYER_WALK_SPEED) *
      bowMove.speedMult;

    const exhaustedChanged = Boolean(p.isExhausted) !== prevExhausted;
    const vitalsChanged =
      exhaustedChanged ||
      Math.round(p.hp) !== prevHp ||
      Math.round(p.stamina) !== prevStm ||
      Math.round(p.hunger) !== prevHgr;

    out.effectiveBaseSpeed = effectiveBaseSpeed;
    out.vitalsChanged = vitalsChanged;
    out.exhaustedChanged = exhaustedChanged;
    out.damageEvent = damageEvent;
    return out;
  }
}
