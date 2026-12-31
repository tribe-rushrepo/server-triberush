import { CAVE_CHUNK_SIZE, getCaveUndergroundExits, getSurfaceCaveEntrances, hashCave2D,
  pointToSegmentDist, sampleCaveFieldAt } from './caveGeography.js';
import { springTrail } from './caveSpring.js';
import type { ScenicGlowcapProp } from './caveLightProps.js';
import { detailId, type DarkButtressProp } from './caveContours.js';

interface Patch {
  id: number;
  x: number;
  y: number;
  kind: 'roots' | 'gravel' | 'ledge' | 'shore' | 'ferns';
  variant: number;
  size: number;
}
export interface MossChamber {
  patches: Patch[];
  glowcaps: ScenicGlowcapProp[];
}

export function buildMossChamber(
  seed: number, size: number, geom: { baseX: number; baseY: number; buttresses: readonly DarkButtressProp[] },
  rocks: readonly { x: number; y: number; radius: number }[],
  water: { shore: { x: number; y: number; roll: number }[] } | null
): MossChamber {
  const { baseX, baseY } = geom;
  const patches: Patch[] = [], glowcaps: ScenicGlowcapProp[] = [];
  const exits = getCaveUndergroundExits(seed,size).filter(e =>
    e.entryX > baseX - 520 && e.entryX < baseX + CAVE_CHUNK_SIZE + 520 &&
    e.entryY > baseY - 520 && e.entryY < baseY + CAVE_CHUNK_SIZE + 520);
  const clear = (x: number, y: number) =>
    !exits.some(e => pointToSegmentDist(x,y,e.entryX,e.entryY,e.mouthX,e.mouthY) < 182) &&
    !rocks.some(b => Math.hypot(b.x - x, b.y - y) < b.radius + 61);
  const add = (x: number, y: number, kind: Patch['kind'], span: number, chance = 0) => {
    const v = hashCave2D(Math.round(x),Math.round(y),seed ^ 0xbc418);
    patches.push({id: detailId(baseX, baseY, patches.length), x,y,kind,variant:Math.floor(v*8),size:span*(.8 + v*.4)});
    if (hashCave2D(Math.round(y),Math.round(x),seed ^ 0xcef2) < chance &&
        !glowcaps.some(g => Math.hypot(g.x-x,g.y-y)<168)) {
      glowcaps.push({ x, y, scale: .85 + v * .64, moteAngle: v * Math.PI * 2 });
    }
  };
  for (const wall of geom.buttresses) {
    const { x,y } = wall;
    if (!clear(x,y)) continue;
    add(x,y,wall.variant === 0 ? 'ledge' : 'roots',255,.53);
    add(x+34,y+37,'shore',172);
  }
  for (const p of water?.shore ?? []) {
    if (!clear(p.x,p.y)) continue;
    add(p.x,p.y,p.roll < .45 ? 'shore' : 'gravel',135,p.roll < .45 ? .41 : 0);
  }
  // Frame the outer bend of the dry route even in broad, open chambers.
  for (const e of getSurfaceCaveEntrances(seed, size)) {
    if (Math.abs(e.waterCaveX - baseX - 1024) > 2700 || Math.abs(e.waterCaveY - baseY - 1024) > 2700) continue;
    const trail = springTrail(e);
    for (let j = 1; j < trail.length - 1; j++) {
      const [u, v] = trail[j];
      const angle = Math.atan2(v - e.waterCaveY, u - e.waterCaveX);
      const turn = hashCave2D(e.id, j, seed);
      for (let k = 0; k < 3; k++) {
        const dx = 184 + turn * 89 + k * 36;
        const x = u + Math.cos(angle) * dx - Math.sin(angle) * (k-1) * 93;
        const y = v + Math.sin(angle) * dx + Math.cos(angle) * (k-1) * 93;
        if (x < baseX || x >= baseX+CAVE_CHUNK_SIZE || y < baseY || y >= baseY+CAVE_CHUNK_SIZE) continue;
        if (!clear(x,y) || sampleCaveFieldAt(x,y,seed,size).waterDepth > .04) continue;
        if (turn < .26 && k !== 1) continue;
        add(x,y,k === 1 && turn > .26 ? 'roots' : 'ferns', k === 1 ? 238 : 147, .43);
      }
    }
  }
  // A world-aligned lattice keeps floor details in place when chunks leave the cache.
  for (let x = baseX; x < baseX + CAVE_CHUNK_SIZE; x+=128) {
    for (let y = baseY; y < baseY + CAVE_CHUNK_SIZE; y+=128) {
      const u = x+14+hashCave2D(x,y,seed ^ 0xad21)*100;
      const v = y+14+hashCave2D(y,x,seed ^ 0x291d)*100;
      const f = sampleCaveFieldAt(u,v,seed,size);
      if (f.openness < -.11 || f.waterDepth > .04 || !clear(u,v)) continue;
      const roll = hashCave2D(x,y,seed ^ 0xe312);
      if (f.openness < .05) add(u,v,roll < .5 ? 'roots' : 'ledge',240,.31);
      else if (f.openness < .19 && roll < .59) add(u,v,'ferns',133,.38);
      else if (roll < .24) add(u,v,'gravel',176);
      else if (roll > .935) add(u,v,'ferns',127,.23);
    }
  }
  return { patches, glowcaps };
}
