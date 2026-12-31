import type { ActiveWorldPlayer, WorldAnimalEntity } from '../../models/types.js';
import { ANIMAL_GRID_CELL, ANIMAL_WAKE_RADIUS } from './animalConfig.js';

/**
 * O(1) incremental spatial hash grid for wildlife entities.
 * Eliminates full 2,640-animal grid rebuilds and per-tick array/Set GC churn.
 */
export class AnimalSpatialGrid {
  private readonly gridCols: number;
  private readonly buckets: Map<number, WorldAnimalEntity[]> = new Map();
  private readonly lastCellByAnimalId: Map<number, number> = new Map();
  private trackedCellByIdx: Int32Array = new Int32Array(4096).fill(-1);
  private trackedStateByIdx: Uint8Array = new Uint8Array(4096);

  constructor(worldSize: number) {
    this.gridCols = Math.ceil(worldSize / ANIMAL_GRID_CELL);
  }

  private ensureTrackCap(len: number): void {
    if (len <= this.trackedCellByIdx.length) return;
    let next = this.trackedCellByIdx.length;
    while (next < len) next *= 2;
    const nextCells = new Int32Array(next).fill(-1);
    nextCells.set(this.trackedCellByIdx);
    this.trackedCellByIdx = nextCells;
    const nextState = new Uint8Array(next);
    nextState.set(this.trackedStateByIdx);
    this.trackedStateByIdx = nextState;
  }

  public clear(): void {
    this.buckets.clear();
    this.lastCellByAnimalId.clear();
    this.trackedCellByIdx.fill(-1);
    this.trackedStateByIdx.fill(0);
  }

  private bucketKey(cx: number, cy: number): number {
    return cy * this.gridCols + cx;
  }

  public remove(a: WorldAnimalEntity): void {
    const oldKey = this.lastCellByAnimalId.get(a.id);
    if (oldKey === undefined) return;
    this.lastCellByAnimalId.delete(a.id);
    const list = this.buckets.get(oldKey);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === a.id) {
        const last = list.length - 1;
        if (i !== last) list[i] = list[last];
        list.pop();
        break;
      }
    }
    if (list.length === 0) this.buckets.delete(oldKey);
  }

  public sync(a: WorldAnimalEntity, deadPending?: Set<WorldAnimalEntity>): void {
    if (a.isDead || a.isHiddenByCycle) {
      this.remove(a);
      if (deadPending && a.isDead && a.respawnAt !== null) deadPending.add(a);
      return;
    }
    const cx = Math.max(0, Math.min(this.gridCols - 1, Math.floor(a.x / ANIMAL_GRID_CELL)));
    const cy = Math.max(0, Math.min(this.gridCols - 1, Math.floor(a.y / ANIMAL_GRID_CELL)));
    const newKey = this.bucketKey(cx, cy);
    const oldKey = this.lastCellByAnimalId.get(a.id);
    if (oldKey === newKey) return;
    if (oldKey !== undefined) this.remove(a);
    this.lastCellByAnimalId.set(a.id, newKey);
    let list = this.buckets.get(newKey);
    if (!list) {
      list = [];
      this.buckets.set(newKey, list);
    }
    list.push(a);
  }

  public rebuild(animals: ReadonlyArray<WorldAnimalEntity>): void {
    this.clear();
    this.ensureTrackCap(animals.length);
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      this.sync(a);
      const hiddenOrDead = a.isDead || a.isHiddenByCycle;
      this.trackedStateByIdx[i] = hiddenOrDead ? 0 : 1;
      if (hiddenOrDead) {
        this.trackedCellByIdx[i] = -1;
      } else {
        const cx = Math.max(0, Math.min(this.gridCols - 1, Math.floor(a.x / ANIMAL_GRID_CELL)));
        const cy = Math.max(0, Math.min(this.gridCols - 1, Math.floor(a.y / ANIMAL_GRID_CELL)));
        this.trackedCellByIdx[i] = cy * this.gridCols + cx;
      }
    }
  }

  /**
   * Zero-allocation integer check across animals to catch external teleports/mutations
   * (e.g. direct x/y edits) in ~0.008ms and incrementally sync ONLY drifted entries in O(1).
   */
  public syncDrifted(
    animals: ReadonlyArray<WorldAnimalEntity>,
    deadPending?: Set<WorldAnimalEntity>
  ): void {
    const n = animals.length;
    if (n > this.trackedCellByIdx.length) this.ensureTrackCap(n);
    const cols = this.gridCols;
    const maxC = cols - 1;
    const cells = this.trackedCellByIdx;
    const states = this.trackedStateByIdx;
    for (let i = 0; i < n; i++) {
      const a = animals[i];
      const active = a.isDead || a.isHiddenByCycle ? 0 : 1;
      if (active === 0) {
        if (states[i] !== 0) {
          states[i] = 0;
          cells[i] = -1;
          this.sync(a, deadPending);
        }
        continue;
      }
      let cx = Math.floor(a.x / ANIMAL_GRID_CELL);
      if (cx < 0) cx = 0; else if (cx > maxC) cx = maxC;
      let cy = Math.floor(a.y / ANIMAL_GRID_CELL);
      if (cy < 0) cy = 0; else if (cy > maxC) cy = maxC;
      const key = cy * cols + cx;
      if (states[i] !== 1 || cells[i] !== key) {
        states[i] = 1;
        cells[i] = key;
        this.sync(a, deadPending);
      }
    }
  }

  public queryNearbyInto(
    x: number,
    y: number,
    radius: number,
    out: WorldAnimalEntity[]
  ): WorldAnimalEntity[] {
    out.length = 0;
    const minCx = Math.max(0, Math.floor((x - radius) / ANIMAL_GRID_CELL));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + radius) / ANIMAL_GRID_CELL));
    const minCy = Math.max(0, Math.floor((y - radius) / ANIMAL_GRID_CELL));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + radius) / ANIMAL_GRID_CELL));
    const rSq = radius * radius;

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = this.buckets.get(this.bucketKey(cx, cy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const a = list[i];
          if (a.isDead || a.isHiddenByCycle) continue;
          const dx = a.x - x;
          const dy = a.y - y;
          if (dx * dx + dy * dy <= rSq) out.push(a);
        }
      }
    }
    return out;
  }

  public collectAwakeAroundPlayers(
    activePlayers: ReadonlyArray<ActiveWorldPlayer>,
    persistentActive: Set<WorldAnimalEntity>,
    now: number,
    outList: WorldAnimalEntity[],
    seenIds: Set<number>
  ): void {
    const wakeSq = ANIMAL_WAKE_RADIUS * ANIMAL_WAKE_RADIUS;
    outList.length = 0;
    seenIds.clear();

    for (let pIdx = 0; pIdx < activePlayers.length; pIdx++) {
      const p = activePlayers[pIdx];
      if (p.isDead) continue;
      const minCx = Math.max(0, Math.floor((p.x - ANIMAL_WAKE_RADIUS) / ANIMAL_GRID_CELL));
      const maxCx = Math.min(this.gridCols - 1, Math.floor((p.x + ANIMAL_WAKE_RADIUS) / ANIMAL_GRID_CELL));
      const minCy = Math.max(0, Math.floor((p.y - ANIMAL_WAKE_RADIUS) / ANIMAL_GRID_CELL));
      const maxCy = Math.min(this.gridCols - 1, Math.floor((p.y + ANIMAL_WAKE_RADIUS) / ANIMAL_GRID_CELL));
      for (let cy = minCy; cy <= maxCy; cy++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          const list = this.buckets.get(this.bucketKey(cx, cy));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const a = list[i];
            if (a.isDead || a.isHiddenByCycle || seenIds.has(a.id)) continue;
            const dx = p.x - a.x;
            const dy = p.y - a.y;
            if (dx * dx + dy * dy <= wakeSq) {
              seenIds.add(a.id);
              outList.push(a);
            }
          }
        }
      }
    }

    for (const a of persistentActive) {
      if (a.isDead || a.isHiddenByCycle) {
        persistentActive.delete(a);
        this.sync(a);
        continue;
      }
      if (!seenIds.has(a.id)) {
        const keepAwake =
          now < a.fleeUntil ||
          Boolean(a.aggroNpcId) ||
          Boolean(a.carriedItemId) ||
          Boolean(a.grabTargetPlayerId) ||
          Boolean(a.grabTargetAnimalId) ||
          Math.abs(a.kbVx) > 2 ||
          Math.abs(a.kbVy) > 2;
        if (keepAwake) {
          seenIds.add(a.id);
          outList.push(a);
        } else {
          a.isMoving = false;
          persistentActive.delete(a);
        }
      }
    }
  }
}
