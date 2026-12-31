import type { WorldRockNode } from '../../models/types.js';
import { CAVE_CHUNK_SIZE, sampleCaveFieldAt } from './caveGeography.js';
import { sampleCaveGrid, placeButtresses } from './caveContours.js';
import { sampleSpring, isletRimId } from './caveWaterDetails.js';
import { buildMossChamber } from './caveChamber.js';

export type CaveFormation = WorldRockNode & {
  formation: 'roots' | 'ledge' | 'shore' | 'gravel' | 'basalt' | 'slab' | 'islet';
};

// The client uses the same contours, displacement and half-open chunk bounds.
// Only a mining swing needs these extra targets. They never block traversal.
export function generateCaveFormations(seed: number, size: number, cx: number, cy: number, rocks: WorldRockNode[]) {
  const baseX = cx * CAVE_CHUNK_SIZE, baseY = cy * CAVE_CHUNK_SIZE;
  const { outerLoops } = sampleCaveGrid(seed, size, baseX, baseY);
  const buttresses = placeButtresses(seed, baseX, baseY, outerLoops);
  const geom = { baseX, baseY, buttresses };
  const water = sampleSpring(seed, size, geom);
  const { patches } = buildMossChamber(seed, size, geom, rocks, water);
  const nodes: CaveFormation[] = [];
  function add(formation: CaveFormation['formation'], id: number, x: number, y: number, radius: number) {
    const small = formation === 'gravel' || formation === 'shore' || formation === 'islet';
    const maxHp = small ? 19 : 52;
    nodes.push({ id, x, y, radius, formation, hp: maxHp, maxHp, destroyedAt: null,
      kind: 0, sizeTier: small ? 'S' : 'M', rotation: 0, hasCoal: false, hasIron: false,
      isSnow: false, dropItemId: 'stone', dropCount: small ? 1 : 3 });
  }
  for (const p of patches) {
    if (p.kind !== 'ferns') add(p.kind, p.id, p.x, p.y, p.size * .34);
  }
  for (const b of buttresses) add('basalt', b.id, b.x, b.y, 46 * b.scale);
  const owns = (x: number, y: number) => x >= baseX && x < baseX + CAVE_CHUNK_SIZE &&
    y >= baseY && y < baseY + CAVE_CHUNK_SIZE;
  for (const s of water?.slabs ?? []) {
    if (owns(s.x, s.y)) add('slab', s.id, s.x, s.y, (92 + 13 * s.roll) * .49);
  }
  for (const b of water?.lakes ?? []) {
    if (owns(b.isletX, b.isletY)) add('islet', isletRimId(b.id), b.isletX, b.isletY, b.isletRadius);
  }
  return nodes;
}

// Target the first exposed face along the tool swing, including the inside
// of the loose islet rim. A solid wall between player and face blocks the hit.
export function findCaveFormation(seed: number, size: number, player: { x: number; y: number; angle: number },
  reach: number, nodes: CaveFormation[], altered: Map<number, WorldRockNode>) {
  const ux = Math.cos(player.angle), uy = Math.sin(player.angle);
  let closest = reach + 1;
  let hit: { node: WorldRockNode; x: number; y: number } | undefined;
  for (const node of nodes) {
    const saved = altered.get(node.id);
    if (saved && saved.destroyedAt !== null) continue;
    const dx = node.x - player.x, dy = node.y - player.y;
    const along = dx * ux + dy * uy;
    const across = dx * uy - dy * ux;
    if (Math.abs(across) > node.radius || along > reach + node.radius) continue;
    const extent = Math.sqrt(node.radius ** 2 - across ** 2);
    if (along + extent < 0) continue;
    let t = Math.max(0, along - extent);
    if (node.formation === 'islet') {
      const inner = node.radius * .72;
      if (dx * dx + dy * dy < inner * inner) t = along + Math.sqrt(inner ** 2 - across ** 2);
    } else if (along < 0 && Math.hypot(dx, dy) > 18) continue;
    if (t >= closest) continue;
    let clear = true;
    for (let d = 10; d < t; d += 10) {
      if (!sampleCaveFieldAt(player.x + ux*d, player.y + uy*d, seed, size).walkable) {
        clear = false;
        break;
      }
    }
    if (!clear) continue;
    closest = t;
    const drop = Math.max(0, t - 10);
    hit = { node: saved ?? { ...node }, x: player.x + ux*drop, y: player.y + uy*drop };
  }
  return hit;
}
