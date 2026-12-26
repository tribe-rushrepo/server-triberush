import type {
  ActiveMagmaShell,
  ActiveWorldPlayer,
  ObsidianSpireVariant,
  SerializedWorldObsidianSpire,
  WorldPlacedObsidianSpire
} from '../models/types.js';
import {
  ELECTRIC_LIGHTNING_PATTERN_COUNT,
  ELECTRIC_SPIRE_CHARGE_MS,
  ELECTRIC_SPIRE_CLOSE_MS,
  ELECTRIC_SPIRE_MAX_TARGETS,
  ELECTRIC_SPIRE_OPEN_MS,
  ELECTRIC_SPIRE_RELOAD_MS,
  ELECTRIC_SPIRE_SHOT_STAGGER_MS,
  MAGMA_SPIRE_CHARGE_MS,
  MAGMA_SPIRE_CLOSE_MS,
  MAGMA_SPIRE_MAX_TARGETS,
  MAGMA_SPIRE_OPEN_MS,
  MAGMA_SPIRE_RELOAD_MS,
  MAGMA_SPIRE_SHELL_DOWN_MS,
  MAGMA_SPIRE_SHELL_UP_MS,
  MAGMA_SPIRE_SHOT_STAGGER_MS,
  OBSIDIAN_SPIRE_CHASE_LOCK_RADIUS,
  OBSIDIAN_SPIRE_DETECT_RADIUS,
  OBSIDIAN_SPIRE_HALF_EXTENT,
  OBSIDIAN_SPIRE_MAX_PER_ADMIN
} from '../models/obsidianSpireTypes.js';
import type { WorldRoomContext } from './handlers/roomContext.js';
import {
  collectHostilesInRadius,
  detonateMagmaShellCore,
  emitSpireProximityEvent,
  isFriendlyBuild,
  resolveLiveTargetPos,
  stepElectrifiedPlayersCore,
  strikeElectricBoltCore
} from './obsidianSpireCombatHelper.js';

export class AdminObsidianSpireService {
  private readonly magmaBpCounts = new Map<string, number>();
  private readonly electricBpCounts = new Map<string, number>();
  private readonly activeShells: ActiveMagmaShell[] = [];
  private nextSpireSeq = 1;
  private nextShellSeq = 1;

  public nextSpireId(): number { return this.nextSpireSeq++; }
  public syncNextSpireId(maxExisting: number): void {
    if (maxExisting >= this.nextSpireSeq) this.nextSpireSeq = maxExisting + 1;
  }

  public clearRuntime(): void {
    this.activeShells.length = 0;
  }

  private getMap(variant: ObsidianSpireVariant): Map<string, number> {
    return variant === 'electric' ? this.electricBpCounts : this.magmaBpCounts;
  }

  public getAdminBlueprintCount(playerId: string, variant: ObsidianSpireVariant): number {
    return this.getMap(variant).get(playerId) || 0;
  }

  public countPlacedForOwner(
    ctx: WorldRoomContext,
    ownerId: string,
    variant: ObsidianSpireVariant
  ): number {
    let n = 0;
    for (const sp of ctx.placedObsidianSpires.values()) {
      if (sp.ownerId === ownerId && sp.variant === variant) n += 1;
    }
    return n;
  }

  public grantAdminBlueprint(
    ctx: WorldRoomContext,
    playerId: string,
    variant: ObsidianSpireVariant
  ): number {
    const deployed = this.countPlacedForOwner(ctx, playerId, variant);
    const remaining = Math.max(0, OBSIDIAN_SPIRE_MAX_PER_ADMIN - deployed);
    const map = this.getMap(variant);
    if (remaining > 0) map.set(playerId, remaining);
    else map.delete(playerId);
    return remaining;
  }

  public clearAdminBlueprint(playerId: string, variant: ObsidianSpireVariant): void {
    this.getMap(variant).delete(playerId);
  }

  public consumeAdminBlueprint(playerId: string, variant: ObsidianSpireVariant): boolean {
    const map = this.getMap(variant);
    const cur = map.get(playerId) || 0;
    if (cur <= 0) return false;
    if (cur <= 1) map.delete(playerId);
    else map.set(playerId, cur - 1);
    return true;
  }

  public registerSpireCollider(ctx: WorldRoomContext, spire: WorldPlacedObsidianSpire): void {
    ctx.world.addBoxCollider({
      kind: 'structure',
      id: 900000 + spire.id,
      x: spire.x,
      y: spire.y,
      halfW: OBSIDIAN_SPIRE_HALF_EXTENT - 6,
      halfH: OBSIDIAN_SPIRE_HALF_EXTENT - 6
    });
  }

  public removeSpireEntity(ctx: WorldRoomContext, spire: WorldPlacedObsidianSpire): void {
    ctx.placedObsidianSpires.delete(spire.id);
    ctx.world.removeBoxCollider(
      'structure',
      900000 + spire.id,
      spire.x,
      spire.y,
      OBSIDIAN_SPIRE_HALF_EXTENT - 6,
      OBSIDIAN_SPIRE_HALF_EXTENT - 6
    );
    for (let i = this.activeShells.length - 1; i >= 0; i--) {
      if (this.activeShells[i].spireId === spire.id) this.activeShells.splice(i, 1);
    }
    ctx.markWorldStateDirty();
    ctx.emitRosterEvent({ type: 'SPIRE_REMOVED', spireId: spire.id });
  }

  public canPlaceSpireAt(
    ctx: WorldRoomContext,
    x: number,
    y: number,
    opts?: { ignoreObstacles?: boolean }
  ): { ok: boolean; error?: string } {
    const pad = 280;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < pad || x > ctx.world.size - pad || y < pad || y > ctx.world.size - pad) {
      return { ok: false, error: 'Too close to the world edge.' };
    }
    if (ctx.world.overlapsWaterOrMud(x, y, 66)) {
      return { ok: false, error: 'Cannot place on water, river, or mud.' };
    }
    if (ctx.world.overlapsUndergroundPortal(x, y, 128)) {
      return { ok: false, error: 'Blocked by a Cave or Mineshaft entrance.' };
    }
    if (!opts?.ignoreObstacles && ctx.world.overlapsAnySolid(x, y, 62)) {
      return { ok: false, error: 'Blocked by trees, rocks, or existing obstacles.' };
    }
    for (const other of ctx.placedObsidianSpires.values()) {
      if (Math.abs(x - other.x) < 126 && Math.abs(y - other.y) < 126) {
        return { ok: false, error: 'Overlaps another Obsidian Spire.' };
      }
    }
    return { ok: true };
  }

  public serializeSpire(spire: WorldPlacedObsidianSpire, now: number = Date.now()): SerializedWorldObsidianSpire {
    return {
      id: spire.id,
      variant: spire.variant,
      x: spire.x,
      y: spire.y,
      hp: spire.hp,
      maxHp: spire.maxHp,
      ownerId: spire.ownerId,
      tribeId: spire.tribeId,
      tribeTag: spire.tribeTag,
      stage: spire.stage,
      stageElapsedMs: Math.max(0, now - spire.stageStartedAt),
      stageDurationMs: Math.max(1, spire.stageEndsAt - spire.stageStartedAt),
      targets: spire.targets.map((t) => ({ x: Math.round(t.x), y: Math.round(t.y), hit: t.hit })),
      salvoFired: spire.salvoFired
    };
  }

  public damageSpire(
    ctx: WorldRoomContext,
    spireId: number,
    damage: number,
    attacker: ActiveWorldPlayer | null,
    now: number = Date.now()
  ): boolean {
    const sp = ctx.placedObsidianSpires.get(spireId);
    if (!sp || damage <= 0) return false;
    if (attacker && isFriendlyBuild(sp, attacker.id, attacker.tribeId)) return false;
    sp.hp = Math.max(0, sp.hp - Math.round(damage));
    sp.lastDamagedAt = now;
    if (sp.hp <= 0) {
      const saveKey = sp.tribeId || sp.ownerId;
      this.removeSpireEntity(ctx, sp);
      ctx.syncStandingBaseAutosave(saveKey, now);
      return true;
    }
    ctx.emitRosterEvent({ type: 'SPIRE_UPDATED', spire: this.serializeSpire(sp, now) });
    return true;
  }

  private pickNextLightningPattern(spire: WorldPlacedObsidianSpire): number {
    let idx = Math.floor(Math.random() * ELECTRIC_LIGHTNING_PATTERN_COUNT);
    if (idx === spire.lastPatternIdx) {
      idx = (idx + 1 + Math.floor(Math.random() * (ELECTRIC_LIGHTNING_PATTERN_COUNT - 1))) % ELECTRIC_LIGHTNING_PATTERN_COUNT;
    }
    spire.lastPatternIdx = idx;
    return idx;
  }

  private broadcastSpireState(ctx: WorldRoomContext, spire: WorldPlacedObsidianSpire, now: number): void {
    spire.lastSyncAt = now;
    emitSpireProximityEvent(ctx, spire.x, spire.y, 2600, {
      type: 'SPIRE_UPDATED',
      spire: this.serializeSpire(spire, now)
    });
  }

  public stepElectrifiedPlayers(ctx: WorldRoomContext, now: number): void {
    stepElectrifiedPlayersCore(ctx, now);
  }

  public step(ctx: WorldRoomContext, _dt: number, now: number): void {
    stepElectrifiedPlayersCore(ctx, now);

    // Step airborne predictive Magma Fire-Artillery Shells (homing up to 0.12s before impact!)
    for (let i = this.activeShells.length - 1; i >= 0; i--) {
      const sh = this.activeShells[i];
      const spire = ctx.placedObsidianSpires.get(sh.spireId);
      if (!spire) {
        this.activeShells.splice(i, 1);
        continue;
      }
      const elapsed = now - sh.phaseStartedAt;
      const frac = elapsed / Math.max(1, sh.phaseDurationMs);

      if (sh.phase === 'up') {
        const live = resolveLiveTargetPos(ctx, sh.entityKind, sh.entityId, 0.25);
        if (live.alive && Math.hypot(live.x - spire.x, live.y - spire.y) <= OBSIDIAN_SPIRE_CHASE_LOCK_RADIUS) {
          sh.tx = live.x; sh.ty = live.y;
          if (spire.targets[sh.targetIdx]) { spire.targets[sh.targetIdx].x = live.x; spire.targets[sh.targetIdx].y = live.y; }
        }
        if (frac >= 1) {
          sh.phase = 'down';
          sh.phaseStartedAt = now;
          sh.phaseDurationMs = MAGMA_SPIRE_SHELL_DOWN_MS;
          emitSpireProximityEvent(ctx, sh.tx, sh.ty, 2800, {
            type: 'SPIRE_MAGMA_LAUNCH',
            spireId: spire.id,
            shellId: sh.id,
            phase: 'down',
            sx: Math.round(sh.sx),
            sy: Math.round(sh.sy),
            tx: Math.round(sh.tx),
            ty: Math.round(sh.ty),
            durationMs: sh.phaseDurationMs
          });
        }
      } else {
        if (frac < 0.77) {
          const live = resolveLiveTargetPos(ctx, sh.entityKind, sh.entityId, 0.1);
          if (live.alive && Math.hypot(live.x - spire.x, live.y - spire.y) <= OBSIDIAN_SPIRE_CHASE_LOCK_RADIUS) {
            sh.tx = live.x; sh.ty = live.y;
            if (spire.targets[sh.targetIdx]) { spire.targets[sh.targetIdx].x = live.x; spire.targets[sh.targetIdx].y = live.y; }
          }
        }
        if (frac >= 1) {
          if (spire.targets[sh.targetIdx]) spire.targets[sh.targetIdx].hit = true;
          detonateMagmaShellCore(ctx, spire, sh.tx, sh.ty, now);
          this.activeShells.splice(i, 1);
        }
      }
    }

    if (ctx.placedObsidianSpires.size === 0) return;

    for (const spire of ctx.placedObsidianSpires.values()) {
      const isElec = spire.variant === 'electric';
      const maxTargets = isElec ? ELECTRIC_SPIRE_MAX_TARGETS : MAGMA_SPIRE_MAX_TARGETS;

      const owner = ctx.playersById.get(spire.ownerId);
      if (owner && spire.tribeId !== owner.tribeId) {
        spire.tribeId = owner.tribeId;
        spire.tribeTag = owner.tribeTag;
      }

      if (spire.stage === 'standby') {
        if (now - spire.lastSyncAt < 180) continue;
        spire.lastSyncAt = now;
        const found = collectHostilesInRadius(ctx, spire, OBSIDIAN_SPIRE_DETECT_RADIUS, now);
        if (found.length > 0) {
          spire.targets = found.slice(0, maxTargets).map((f) => ({
            entityKind: f.entityKind, entityId: f.entityId, x: f.x, y: f.y, hit: false
          }));
          spire.salvoFired = 0;
          spire.stage = 'opening';
          spire.stageStartedAt = now;
          spire.stageEndsAt = now + (isElec ? ELECTRIC_SPIRE_OPEN_MS : MAGMA_SPIRE_OPEN_MS);
          this.broadcastSpireState(ctx, spire, now);
        }
        continue;
      }

      if (spire.stage === 'opening') {
        if (spire.targets.length < maxTargets) {
          const more = collectHostilesInRadius(ctx, spire, OBSIDIAN_SPIRE_DETECT_RADIUS, now);
          for (const m of more) {
            if (spire.targets.length >= maxTargets) break;
            if (!spire.targets.some((t) => t.entityKind === m.entityKind && t.entityId === m.entityId)) {
              spire.targets.push({ entityKind: m.entityKind, entityId: m.entityId, x: m.x, y: m.y, hit: false });
            }
          }
        }
        for (const t of spire.targets) {
          const live = resolveLiveTargetPos(ctx, t.entityKind, t.entityId, 0.22);
          if (live.alive) { t.x = live.x; t.y = live.y; }
        }
        if (now >= spire.stageEndsAt) {
          spire.stage = 'charging';
          spire.stageStartedAt = now;
          spire.stageEndsAt = now + (isElec ? ELECTRIC_SPIRE_CHARGE_MS : MAGMA_SPIRE_CHARGE_MS);
          this.broadcastSpireState(ctx, spire, now);
        }
        continue;
      }

      if (spire.stage === 'charging') {
        const leadSec = isElec ? 0.08 : 0.34;
        for (const t of spire.targets) {
          const live = resolveLiveTargetPos(ctx, t.entityKind, t.entityId, leadSec);
          if (live.alive && Math.hypot(live.x - spire.x, live.y - spire.y) <= OBSIDIAN_SPIRE_CHASE_LOCK_RADIUS) {
            t.x = live.x; t.y = live.y;
          }
        }
        if (now - spire.lastSyncAt >= 160) this.broadcastSpireState(ctx, spire, now);
        if (now >= spire.stageEndsAt) {
          spire.stage = 'firing';
          spire.stageStartedAt = now;
          spire.stageEndsAt = now + (isElec ? 900 : 2500);
          spire.salvoFired = 0;
          spire.nextShotAt = now;
          this.broadcastSpireState(ctx, spire, now);
        }
        continue;
      }

      if (spire.stage === 'firing') {
        if (spire.salvoFired < spire.targets.length && now >= spire.nextShotAt) {
          const idx = spire.salvoFired;
          const t = spire.targets[idx];
          let live = resolveLiveTargetPos(ctx, t.entityKind, t.entityId, isElec ? 0.04 : 0.28);
          if (!live.alive) {
            const replacement = collectHostilesInRadius(ctx, spire, OBSIDIAN_SPIRE_CHASE_LOCK_RADIUS, now)[0];
            if (replacement) {
              t.entityKind = replacement.entityKind;
              t.entityId = replacement.entityId;
              live = { x: replacement.x, y: replacement.y, alive: true };
            }
          }
          if (live.alive) { t.x = live.x; t.y = live.y; }

          spire.salvoFired += 1;
          spire.nextShotAt = now + (isElec ? ELECTRIC_SPIRE_SHOT_STAGGER_MS : MAGMA_SPIRE_SHOT_STAGGER_MS);

          if (isElec) {
            t.hit = true;
            const patternIndex = this.pickNextLightningPattern(spire);
            strikeElectricBoltCore(ctx, spire, t.x, t.y, patternIndex, now);
          } else {
            const shellId = this.nextShellSeq++;
            const sh: ActiveMagmaShell = {
              id: shellId,
              spireId: spire.id,
              targetIdx: idx,
              entityKind: t.entityKind,
              entityId: t.entityId,
              phase: 'up',
              sx: spire.x,
              sy: spire.y,
              tx: t.x,
              ty: t.y,
              phaseStartedAt: now,
              phaseDurationMs: MAGMA_SPIRE_SHELL_UP_MS
            };
            this.activeShells.push(sh);
            emitSpireProximityEvent(ctx, spire.x, spire.y, 2800, {
              type: 'SPIRE_MAGMA_LAUNCH',
              spireId: spire.id,
              shellId,
              phase: 'up',
              sx: Math.round(sh.sx),
              sy: Math.round(sh.sy),
              tx: Math.round(sh.tx),
              ty: Math.round(sh.ty),
              durationMs: sh.phaseDurationMs
            });
          }
        }

        const hasInflight = !isElec && this.activeShells.some((s) => s.spireId === spire.id);
        const minDoneAt = spire.stageStartedAt + spire.targets.length * (isElec ? ELECTRIC_SPIRE_SHOT_STAGGER_MS : MAGMA_SPIRE_SHOT_STAGGER_MS) + (isElec ? 380 : 120);
        if (spire.salvoFired >= spire.targets.length && !hasInflight && now >= minDoneAt) {
          spire.stage = 'closing';
          spire.stageStartedAt = now;
          spire.stageEndsAt = now + (isElec ? ELECTRIC_SPIRE_CLOSE_MS : MAGMA_SPIRE_CLOSE_MS);
          spire.targets = [];
          this.broadcastSpireState(ctx, spire, now);
        }
        continue;
      }

      if (spire.stage === 'closing') {
        if (now >= spire.stageEndsAt) {
          spire.stage = 'reloading';
          spire.stageStartedAt = now;
          spire.stageEndsAt = now + (isElec ? ELECTRIC_SPIRE_RELOAD_MS : MAGMA_SPIRE_RELOAD_MS);
          this.broadcastSpireState(ctx, spire, now);
        }
        continue;
      }

      if (spire.stage === 'reloading') {
        if (now >= spire.stageEndsAt) {
          spire.stage = 'standby';
          spire.stageStartedAt = now;
          spire.stageEndsAt = now;
          this.broadcastSpireState(ctx, spire, now);
        }
      }
    }
  }
}
