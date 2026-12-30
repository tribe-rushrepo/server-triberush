import { getSurfaceCaveEntrances, type SurfaceCaveEntrance } from './caveGeography.js';

export const ENTRANCE_GRID_CELL = 4096;
const entranceGridCacheByKey = new Map<string, Map<number, SurfaceCaveEntrance[]>>();

export function getEntranceSpatialBuckets(
  worldSeed: number,
  worldSize: number
): Map<number, SurfaceCaveEntrance[]> {
  const cacheKey = `${worldSeed}:${worldSize}`;
  const cached = entranceGridCacheByKey.get(cacheKey);
  if (cached) return cached;
  if (entranceGridCacheByKey.size > 4) entranceGridCacheByKey.clear();

  const buckets = new Map<number, SurfaceCaveEntrance[]>();
  const entrances = getSurfaceCaveEntrances(worldSeed, worldSize);
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    const minX = Math.min(e.waterCaveX - 3600, e.x - 1600);
    const maxX = Math.max(e.waterCaveX + 3600, e.x + 1600);
    const minY = Math.min(e.waterCaveY - 3600, e.y - 1600);
    const maxY = Math.max(e.waterCaveY + 3600, e.y + 1600);
    const cx0 = Math.floor(minX / ENTRANCE_GRID_CELL);
    const cx1 = Math.floor(maxX / ENTRANCE_GRID_CELL);
    const cy0 = Math.floor(minY / ENTRANCE_GRID_CELL);
    const cy1 = Math.floor(maxY / ENTRANCE_GRID_CELL);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const bKey = cy * 1024 + cx;
        let list = buckets.get(bKey);
        if (!list) {
          list = [];
          buckets.set(bKey, list);
        }
        list.push(e);
      }
    }
  }
  entranceGridCacheByKey.set(cacheKey, buckets);
  return buckets;
}
