import { SPRING_ISLET_RADIUS, shelfAngle } from './caveSpring.js';
import {
  getSurfaceCaveEntrances,
  hashCave2D
} from './caveGeography.js';

export interface ScenicGlowcapProp {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly moteAngle: number;
}

export interface VisibleCaveWaterBasin {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly isletX: number;
  readonly isletY: number;
  readonly isletRadius: number;
  readonly isEntranceBasin: boolean;
  readonly angle: number;
}

export function getVisibleCaveWaterBasins(
  viewMinX: number,
  viewMaxX: number,
  viewMinY: number,
  viewMaxY: number,
  worldSeed: number,
  worldSize: number
): VisibleCaveWaterBasin[] {
  const out: VisibleCaveWaterBasin[] = [];
  const entrances = getSurfaceCaveEntrances(worldSeed, worldSize);
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    const pad = e.waterCaveRadius + 320;
    if (
      e.waterCaveX + pad < viewMinX ||
      e.waterCaveX - pad > viewMaxX ||
      e.waterCaveY + pad < viewMinY ||
      e.waterCaveY - pad > viewMaxY
    ) {
      continue;
    }
    out.push({
      id: e.id,
      x: e.waterCaveX,
      y: e.waterCaveY,
      radius: e.waterCaveRadius,
      isletX: e.waterCaveX - 18,
      isletY: e.waterCaveY + 12,
      isletRadius: SPRING_ISLET_RADIUS,
      isEntranceBasin: true,
      angle: shelfAngle(e.id, e.linkedExitAngle)
    });
  }

  const macroCell = 4096;
  const minMcx = Math.floor((viewMinX - 1100) / macroCell);
  const maxMcx = Math.floor((viewMaxX + 1100) / macroCell);
  const minMcy = Math.floor((viewMinY - 1100) / macroCell);
  const maxMcy = Math.floor((viewMaxY + 1100) / macroCell);
  for (let cy = minMcy; cy <= maxMcy; cy++) {
    for (let cx = minMcx; cx <= maxMcx; cx++) {
      const roll = hashCave2D(cx, cy, worldSeed ^ 0x3c6ef372);
      if (roll > 0.38) continue;
      const lx = (cx + 0.28 + hashCave2D(cx, cy, worldSeed ^ 0x510e527f) * 0.44) * macroCell;
      const ly = (cy + 0.28 + hashCave2D(cx, cy, worldSeed ^ 0x9b05688c) * 0.44) * macroCell;
      const lRad = 520 + hashCave2D(cx, cy, worldSeed ^ 0x1f83d9ab) * 290;
      const pad = lRad + 320;
      if (lx + pad < viewMinX || lx - pad > viewMaxX || ly + pad < viewMinY || ly - pad > viewMaxY) {
        continue;
      }
      const id = 500_000 + (((cx & 0x3ff) << 10) | (cy & 0x3ff));
      out.push({
        id,
        x: Math.round(lx),
        y: Math.round(ly),
        radius: Math.round(lRad),
        isletX: Math.round(lx - 24),
        isletY: Math.round(ly + 14),
        isletRadius: SPRING_ISLET_RADIUS,
        isEntranceBasin: false,
        angle: shelfAngle(id)
      });
    }
  }

  return out;
}
