import { CONFIG } from '../config/index.js';
import type { InventorySlotItem } from '../models/types.js';
import {
  decodeSlotTuple,
  encodeSlotTuple,
  type EncodedSlotTuple
} from '../world/handlers/player/ToolDurabilityHelper.js';
import type { WorldRoom } from '../world/WorldRoom.js';

export function encodeChestSlots(slots: ReadonlyArray<InventorySlotItem | null>): EncodedSlotTuple[] {
  const items: EncodedSlotTuple[] = [];
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!s) continue;
    const encoded = encodeSlotTuple(i, s, { allowBlueprintOnly: true, allowAdminCosmetic: true });
    if (encoded) items.push(encoded);
  }
  return items;
}

export function decodeChestSlots(raw: unknown): Array<InventorySlotItem | null> {
  const slots: Array<InventorySlotItem | null> = Array(CONFIG.CHEST_SLOTS).fill(null);
  if (!Array.isArray(raw)) return slots;
  for (const entry of raw) {
    const decoded = decodeSlotTuple(entry, CONFIG.CHEST_SLOTS, { allowAdminCosmetic: true });
    if (decoded) slots[decoded.slotIdx] = decoded.item;
  }
  return slots;
}

export function clearOverlappingNaturalNodesForHydratedBase(room: WorldRoom): void {
  const isBlockedByTerritory = (rx: number, ry: number): boolean =>
    Boolean(room.totemService.findClaimCoveringPoint(rx, ry, room.placedTotems.values()));

  const overlapsPlacedBuild = (nx: number, ny: number, pad: number): boolean => {
    for (const t of room.placedTotems.values()) {
      if (Math.hypot(nx - t.x, ny - t.y) < t.radius + pad + 14) return true;
    }
    for (const c of room.placedChests.values()) {
      if (Math.hypot(nx - c.x, ny - c.y) < c.radius + pad + 10) return true;
    }
    for (const s of room.placedStructures.values()) {
      const halfW = (s.tilesW * CONFIG.BUILD_GRID_SIZE) / 2 + pad;
      const halfH = (s.tilesH * CONFIG.BUILD_GRID_SIZE) / 2 + pad;
      if (Math.abs(nx - s.x) < halfW && Math.abs(ny - s.y) < halfH) return true;
    }
    for (const w of room.placedWalls.values()) {
      const halfW = (w.orientation === 'h' ? w.length / 2 : w.thickness / 2) + pad;
      const halfH = (w.orientation === 'h' ? w.thickness / 2 : w.length / 2) + pad;
      if (Math.abs(nx - w.x) < halfW && Math.abs(ny - w.y) < halfH) return true;
    }
    return false;
  };

  if (
    room.placedTotems.size === 0 &&
    room.placedWalls.size === 0 &&
    room.placedStructures.size === 0 &&
    room.placedChests.size === 0
  ) {
    return;
  }

  for (const tree of room.world.trees) {
    if (tree.destroyedAt !== null) continue;
    if (overlapsPlacedBuild(tree.x, tree.y, tree.trunkRadius + 8)) {
      const oldX = tree.x;
      const oldY = tree.y;
      room.world.removeSolidCollider('tree', tree.id, oldX, oldY, tree.trunkRadius);
      if (room.world.relocateTree(tree, isBlockedByTerritory)) {
        room.world.addSolidCollider({
          kind: 'tree',
          id: tree.id,
          x: tree.x,
          y: tree.y,
          radius: tree.trunkRadius
        });
      }
    }
  }

  for (const rock of room.world.rocks) {
    if (rock.destroyedAt !== null) continue;
    if (overlapsPlacedBuild(rock.x, rock.y, rock.radius + 8)) {
      const oldX = rock.x;
      const oldY = rock.y;
      room.world.removeSolidCollider('rock', rock.id, oldX, oldY, rock.radius);
      if (room.world.relocateRock(rock, isBlockedByTerritory)) {
        room.world.addSolidCollider({
          kind: 'rock',
          id: rock.id,
          x: rock.x,
          y: rock.y,
          radius: rock.radius
        });
      }
    }
  }
}
