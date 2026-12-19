import type { BlueprintStoredBuilds } from '../models/types.js';

export type StoredBuildHpMap = Record<string, number[]>;

export function sanitizeStoredBuildHps(
  raw: unknown,
  allowedIds: ReadonlySet<string>
): StoredBuildHpMap {
  const clean: StoredBuildHpMap = {};
  if (!raw || typeof raw !== 'object') return clean;
  for (const [itemId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowedIds.has(itemId) || !Array.isArray(list)) continue;
    const vals: number[] = [];
    for (let i = 0; i < list.length && vals.length < 200; i++) {
      const n = Number(list[i]);
      if (Number.isFinite(n) && n >= 1) vals.push(Math.round(n));
    }
    if (vals.length > 0) {
      vals.sort((a, b) => a - b);
      clean[itemId] = vals;
    }
  }
  return clean;
}

/**
 * Tracks damaged HP queues per `(vaultKey, itemId)` so storing a damaged structure,
 * wall, boat, or pole banner and placing it back NEVER restores its health to full.
 * Always deploys the most damaged stored copy first (ascending sort).
 */
export class StoredBuildHpVault {
  private readonly damagedByOwner = new Map<string, StoredBuildHpMap>();

  public recordDamaged(
    ownerId: string,
    itemId: string,
    hp: number,
    maxHp: number,
    maxStoredCount: number
  ): void {
    if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return;
    const rounded = Math.max(1, Math.round(hp));
    if (rounded >= Math.round(maxHp)) return;
    const ownerMap = this.damagedByOwner.get(ownerId) || {};
    const queue = ownerMap[itemId] || [];
    queue.push(rounded);
    queue.sort((a, b) => a - b);
    if (queue.length > maxStoredCount) queue.length = Math.max(0, maxStoredCount);
    if (queue.length > 0) {
      ownerMap[itemId] = queue;
      this.damagedByOwner.set(ownerId, ownerMap);
    }
  }

  public popDamaged(ownerId: string, itemId: string, remainingCountAfterConsume: number): number | undefined {
    const ownerMap = this.damagedByOwner.get(ownerId);
    if (!ownerMap) return undefined;
    const queue = ownerMap[itemId];
    if (!queue || queue.length === 0) return undefined;
    const lowestHp = queue.shift();
    if (queue.length > remainingCountAfterConsume) {
      queue.length = Math.max(0, remainingCountAfterConsume);
    }
    if (queue.length === 0) delete ownerMap[itemId];
    if (Object.keys(ownerMap).length === 0) this.damagedByOwner.delete(ownerId);
    return lowestHp;
  }

  public trimToCounts(ownerId: string, counts: BlueprintStoredBuilds): void {
    const ownerMap = this.damagedByOwner.get(ownerId);
    if (!ownerMap) return;
    for (const itemId of Object.keys(ownerMap)) {
      const cap = Math.max(0, Math.floor(counts[itemId] || 0));
      if (cap <= 0) {
        delete ownerMap[itemId];
      } else if (ownerMap[itemId].length > cap) {
        ownerMap[itemId].length = cap;
      }
    }
    if (Object.keys(ownerMap).length === 0) this.damagedByOwner.delete(ownerId);
  }

  public migrateOwner(fromId: string, toId: string, targetCounts: BlueprintStoredBuilds): void {
    const legacy = this.damagedByOwner.get(fromId);
    if (!legacy) return;
    const target = this.damagedByOwner.get(toId) || {};
    for (const [itemId, list] of Object.entries(legacy)) {
      const merged = (target[itemId] || []).concat(list).sort((a, b) => a - b);
      const cap = Math.max(0, Math.floor(targetCounts[itemId] || 0));
      if (cap > 0 && merged.length > 0) {
        target[itemId] = merged.slice(0, cap);
      }
    }
    if (Object.keys(target).length > 0) this.damagedByOwner.set(toId, target);
    this.damagedByOwner.delete(fromId);
  }

  public hydrateOwner(ownerId: string, raw: unknown, allowedIds: ReadonlySet<string>, counts: BlueprintStoredBuilds): void {
    const clean = sanitizeStoredBuildHps(raw, allowedIds);
    if (Object.keys(clean).length === 0) return;
    this.damagedByOwner.set(ownerId, clean);
    this.trimToCounts(ownerId, counts);
  }

  public serializeAll(): Record<string, StoredBuildHpMap> {
    return Object.fromEntries(this.damagedByOwner.entries());
  }

  public clear(): void {
    this.damagedByOwner.clear();
  }
}
