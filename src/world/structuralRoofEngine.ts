import { CONFIG } from '../config/index.js';
import type {
  CompletedBuildingStructure,
  WorldFloorTile,
  WorldPlacedStructure,
  WorldPlacedWall
} from '../models/types.js';
import {
  computeStructureMaxHp,
  findDependentStructuralWallForFloorTile,
  getWallOuterEndpoints,
  getWallUnitEdges,
  hasFloorFoundationForStructuralWall,
  isStructuralWallTier,
  isWallDoorTier,
  validateStructuralWallPlacement,
  type StructuralUnitEdge
} from './structuralRoofGeometry.js';

export {
  computeStructureMaxHp,
  findDependentStructuralWallForFloorTile,
  getWallOuterEndpoints,
  getWallUnitEdges,
  hasFloorFoundationForStructuralWall,
  isStructuralWallTier,
  isWallDoorTier,
  validateStructuralWallPlacement,
  type StructuralUnitEdge
};

const TILE = CONFIG.BUILD_GRID_SIZE;
const MAX_COMPONENT_SPAN_TILES = 96;

interface RawBuildingCandidate {
  groupKey: string;
  ownerId: string;
  tribeId: string | null;
  tileKeys: string[];
  wallIds: number[];
  doorIds: number[];
  allPieceIds: Set<number>;
  cx: number;
  cy: number;
}

function ownerGroupKey(ownerId: string, tribeId: string | null): string { return tribeId ? `T:${tribeId}` : `P:${ownerId}`; }
function floorKeyForCell(col: number, row: number): string { return `${col * TILE + TILE / 2},${row * TILE + TILE / 2}`; }

function serializeSignature(buildings: ReadonlyMap<number, CompletedBuildingStructure>): string {
  const arr = Array.from(buildings.values()).sort((a, b) => a.id - b.id);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    const b = arr[i];
    out += `${b.id}:${b.hp}/${b.maxHp}:${b.isTownhall ? b.townhallPillarId : 0}:${b.enclosedTileKeys.join(';')}|`;
  }
  return out;
}

export class StructuralRoofEngine {
  public readonly buildingsById = new Map<number, CompletedBuildingStructure>();
  public readonly wallIdToBuildingId = new Map<number, number>();
  public readonly tileKeyToBuildingId = new Map<string, number>();
  private nextBuildingId = 1;

  public clear(): void {
    this.buildingsById.clear();
    this.wallIdToBuildingId.clear();
    this.tileKeyToBuildingId.clear();
    this.nextBuildingId = 1;
  }

  public getNextBuildingId(): number { return this.nextBuildingId; }
  public setNextBuildingId(nextId: number): void {
    if (Number.isFinite(nextId) && nextId >= 1) this.nextBuildingId = Math.max(this.nextBuildingId, Math.floor(nextId));
  }

  public serializeAll(): CompletedBuildingStructure[] {
    return Array.from(this.buildingsById.values()).map((b) => ({
      ...b,
      enclosedTileKeys: [...b.enclosedTileKeys],
      wallIds: [...b.wallIds],
      doorIds: [...b.doorIds]
    }));
  }

  public getBuildingByWallId(wallId: number): CompletedBuildingStructure | null {
    const bid = this.wallIdToBuildingId.get(wallId);
    return bid !== undefined ? this.buildingsById.get(bid) ?? null : null;
  }
  public getBuildingAtPoint(x: number, y: number): CompletedBuildingStructure | null {
    const bid = this.tileKeyToBuildingId.get(`${Math.floor(x / TILE)},${Math.floor(y / TILE)}`);
    return bid !== undefined ? this.buildingsById.get(bid) ?? null : null;
  }

  public isPointRoofed(x: number, y: number, pad = 0): boolean {
    if (this.tileKeyToBuildingId.size === 0) return false;
    const c0 = Math.floor(x / TILE);
    const r0 = Math.floor(y / TILE);
    if (this.tileKeyToBuildingId.has(`${c0},${r0}`)) return true;
    if (pad <= 0) return false;
    const minC = Math.floor((x - pad) / TILE);
    const maxC = Math.floor((x + pad) / TILE);
    const minR = Math.floor((y - pad) / TILE);
    const maxR = Math.floor((y + pad) / TILE);
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (this.tileKeyToBuildingId.has(`${c},${r}`)) return true;
      }
    }
    return false;
  }

  public findTownhallBuildingForTribe(tribeId: string): CompletedBuildingStructure | null {
    for (const b of this.buildingsById.values()) {
      if (b.isTownhall && b.tribeId === tribeId) return b;
    }
    return null;
  }

  /**
   * Recomputes all completed structural buildings, automatic roofs (requiring 100% complete
   * interior floor coverage per room), shared area-scaled HP, and Townhall Pillar markings.
   */
  public recompute(
    placedWalls: ReadonlyMap<number, WorldPlacedWall>,
    placedFloorTiles: ReadonlyMap<string, WorldFloorTile>,
    placedStructures: ReadonlyMap<number, WorldPlacedStructure>
  ): { changed: boolean; collapsedTiles: Array<{ col: number; row: number }> } {
    const prevSignature = serializeSignature(this.buildingsById);
    const prevBuildings = new Map(this.buildingsById);
    const prevTileKeys = new Set(this.tileKeyToBuildingId.keys());

    // 1. Group structural walls (build + build_door regardless of doorOpen!) by tribe/owner
    const wallsByGroup = new Map<string, WorldPlacedWall[]>();
    for (const w of placedWalls.values()) {
      if (!isStructuralWallTier(w.wallTier)) continue;
      const gk = ownerGroupKey(w.ownerId, w.tribeId);
      let list = wallsByGroup.get(gk);
      if (!list) {
        list = [];
        wallsByGroup.set(gk, list);
      }
      list.push(w);
    }

    const rawBuildings: RawBuildingCandidate[] = [];

    for (const [groupKey, groupWalls] of wallsByGroup.entries()) {
      if (groupWalls.length < 2) continue;
      const components = this.splitIntoEdgeComponents(groupWalls);
      for (let ci = 0; ci < components.length; ci++) {
        const comp = components[ci];
        if (comp.length < 2) continue;
        this.solveComponent(groupKey, comp, placedFloorTiles, rawBuildings);
      }
    }

    // 2. Reconcile structure IDs deterministically (largest first -> split keeps ID on main body)
    rawBuildings.sort((a, b) => b.tileKeys.length - a.tileKeys.length);

    const nextBuildings = new Map<number, CompletedBuildingStructure>();
    const nextWallToBuilding = new Map<number, number>();
    const nextTileToBuilding = new Map<string, number>();
    const claimedOldIds = new Set<number>();

    const pillarsByTribe = new Map<string, WorldPlacedStructure[]>();
    for (const s of placedStructures.values()) {
      if (s.kind !== 'townhall_pillar' || !s.tribeId) continue;
      let list = pillarsByTribe.get(s.tribeId);
      if (!list) {
        list = [];
        pillarsByTribe.set(s.tribeId, list);
      }
      list.push(s);
    }

    for (let i = 0; i < rawBuildings.length; i++) {
      const rb = rawBuildings[i];
      const overlappingOlds: Array<{ old: CompletedBuildingStructure; overlap: number }> = [];
      for (const old of prevBuildings.values()) {
        if (ownerGroupKey(old.ownerId, old.tribeId) !== rb.groupKey) continue;
        let overlap = 0;
        for (const wid of old.wallIds) if (rb.allPieceIds.has(wid)) overlap++;
        for (const did of old.doorIds) if (rb.allPieceIds.has(did)) overlap++;
        if (overlap > 0) overlappingOlds.push({ old, overlap });
      }
      overlappingOlds.sort((a, b) => b.overlap - a.overlap || a.old.id - b.old.id);

      const unclaimed = overlappingOlds.filter((o) => !claimedOldIds.has(o.old.id));
      const matchedPrimary = unclaimed.length > 0 ? unclaimed[0].old : null;
      const id = matchedPrimary ? matchedPrimary.id : this.nextBuildingId++;
      if (matchedPrimary) claimedOldIds.add(matchedPrimary.id);

      const maxHp = computeStructureMaxHp(rb.tileKeys.length);
      let ratio = 1;
      let lastDamagedAt = 0;
      let roofAgeMs = 0;

      if (unclaimed.length > 1) {
        // Merging multiple existing structures -> area-weighted HP ratio & roof weathering age
        let sumHp = 0;
        let sumMax = 0;
        let sumAgeWeighted = 0;
        for (let k = 0; k < unclaimed.length; k++) {
          const o = unclaimed[k].old;
          claimedOldIds.add(o.id);
          sumHp += o.hp;
          sumMax += o.maxHp;
          sumAgeWeighted += (o.roofAgeMs ?? 0) * o.maxHp;
          if (o.lastDamagedAt > lastDamagedAt) lastDamagedAt = o.lastDamagedAt;
        }
        ratio = sumMax > 0 ? sumHp / sumMax : 1;
        roofAgeMs = sumMax > 0 ? Math.round(sumAgeWeighted / sumMax) : 0;
      } else if (matchedPrimary && matchedPrimary.maxHp > 0) {
        ratio = matchedPrimary.hp / matchedPrimary.maxHp;
        lastDamagedAt = matchedPrimary.lastDamagedAt;
        roofAgeMs = matchedPrimary.roofAgeMs ?? 0;
      } else if (overlappingOlds.length > 0) {
        // Split off from a previously damaged structure -> inherit its HP ratio & weathering age
        const parent = overlappingOlds[0].old;
        ratio = parent.maxHp > 0 ? parent.hp / parent.maxHp : 1;
        lastDamagedAt = parent.lastDamagedAt;
        roofAgeMs = parent.roofAgeMs ?? 0;
      } else {
        // Newly enclosed structure -> use minimum surviving piece HP ratio (prevents free-heal exploit)
        let minRatio = 1;
        for (const pid of rb.allPieceIds) {
          const w = placedWalls.get(pid);
          if (!w) continue;
          const r =
            typeof w.hpRatio === 'number' && Number.isFinite(w.hpRatio)
              ? w.hpRatio
              : w.maxHp > 0
                ? w.hp / w.maxHp
                : 1;
          if (r < minRatio) minRatio = r;
          if (w.lastDamagedAt > lastDamagedAt) lastDamagedAt = w.lastDamagedAt;
        }
        ratio = minRatio;
      }

      const clampedRatio = Math.max(0.01, Math.min(1, ratio));
      const hp = Math.max(1, Math.min(maxHp, Math.round(clampedRatio * maxHp)));
      const tileSet = new Set(rb.tileKeys);

      // Check if this completed custom building houses its Tribe's Townhall Pillar
      let isTownhall = false;
      let townhallPillarId: number | null = null;
      if (rb.tribeId) {
        const tribePillars = pillarsByTribe.get(rb.tribeId);
        if (tribePillars) {
          for (let p = 0; p < tribePillars.length; p++) {
            const pl = tribePillars[p];
            const pKey = `${Math.floor(pl.x / TILE)},${Math.floor(pl.y / TILE)}`;
            if (tileSet.has(pKey)) {
              isTownhall = true;
              townhallPillarId = pl.id;
              break;
            }
          }
        }
      }

      const building: CompletedBuildingStructure = {
        id,
        ownerId: rb.ownerId,
        tribeId: rb.tribeId,
        enclosedTileKeys: rb.tileKeys,
        wallIds: rb.wallIds,
        doorIds: rb.doorIds,
        hp,
        maxHp,
        lastDamagedAt,
        isTownhall,
        townhallPillarId,
        cx: rb.cx,
        cy: rb.cy,
        roofAgeMs
      };

      nextBuildings.set(id, building);
      for (let t = 0; t < rb.tileKeys.length; t++) {
        nextTileToBuilding.set(rb.tileKeys[t], id);
      }
      for (const pid of rb.allPieceIds) {
        if (!nextWallToBuilding.has(pid)) {
          nextWallToBuilding.set(pid, id);
        }
        const w = placedWalls.get(pid);
        if (w) {
          w.buildingId = id;
          w.hpRatio = hp / maxHp;
        }
      }
    }

    // 3. Broken structures carry damaged HP ratio onto surviving pieces & clear buildingId
    for (const old of prevBuildings.values()) {
      if (nextBuildings.has(old.id) || old.maxHp <= 0) continue;
      const brokenRatio = Math.max(0.01, Math.min(1, old.hp / old.maxHp));
      const allOld = [...old.wallIds, ...old.doorIds];
      for (let i = 0; i < allOld.length; i++) {
        const pid = allOld[i];
        if (nextWallToBuilding.has(pid)) continue;
        const w = placedWalls.get(pid);
        if (w) {
          w.hpRatio = brokenRatio;
          w.hp = Math.max(1, Math.min(w.maxHp, Math.round(brokenRatio * w.maxHp)));
          w.buildingId = null;
        }
      }
    }
    for (const w of placedWalls.values()) {
      if (isStructuralWallTier(w.wallTier) && !nextWallToBuilding.has(w.id)) {
        w.buildingId = null;
      }
    }

    // 4. Identify collapsed roof tiles for client shingle crumble VFX
    const collapsedTiles: Array<{ col: number; row: number }> = [];
    for (const oldKey of prevTileKeys) {
      if (!nextTileToBuilding.has(oldKey)) {
        const sep = oldKey.indexOf(',');
        const col = Number(oldKey.slice(0, sep));
        const row = Number(oldKey.slice(sep + 1));
        if (Number.isFinite(col) && Number.isFinite(row)) {
          collapsedTiles.push({ col, row });
        }
      }
    }

    this.buildingsById.clear();
    for (const [id, b] of nextBuildings) this.buildingsById.set(id, b);
    this.wallIdToBuildingId.clear();
    for (const [wid, bid] of nextWallToBuilding) this.wallIdToBuildingId.set(wid, bid);
    this.tileKeyToBuildingId.clear();
    for (const [tk, bid] of nextTileToBuilding) this.tileKeyToBuildingId.set(tk, bid);

    const nextSignature = serializeSignature(this.buildingsById);
    return {
      changed: nextSignature !== prevSignature || collapsedTiles.length > 0,
      collapsedTiles
    };
  }

  /** Restores saved shared building HP after world hydration without shifting IDs. */
  public hydrateSavedBuildingHps(
    saved: ReadonlyArray<Partial<CompletedBuildingStructure>> | undefined,
    placedWalls: ReadonlyMap<number, WorldPlacedWall>,
    placedFloorTiles: ReadonlyMap<string, WorldFloorTile>,
    placedStructures: ReadonlyMap<number, WorldPlacedStructure>
  ): void {
    this.clear();
    this.recompute(placedWalls, placedFloorTiles, placedStructures);
    if (!Array.isArray(saved) || saved.length === 0) return;

    for (let i = 0; i < saved.length; i++) {
      const s = saved[i];
      if (!s || typeof s.hp !== 'number' || !Array.isArray(s.enclosedTileKeys) || s.enclosedTileKeys.length === 0) {
        continue;
      }
      const savedSet = new Set(s.enclosedTileKeys);
      let best: CompletedBuildingStructure | null = null;
      let bestOv = 0;
      for (const b of this.buildingsById.values()) {
        let ov = 0;
        for (let t = 0; t < b.enclosedTileKeys.length; t++) {
          if (savedSet.has(b.enclosedTileKeys[t])) ov++;
        }
        if (ov > bestOv) {
          bestOv = ov;
          best = b;
        }
      }
      if (best && bestOv > 0) {
        best.hp = Math.max(1, Math.min(best.maxHp, Math.round(s.hp)));
        if (typeof s.roofAgeMs === 'number' && Number.isFinite(s.roofAgeMs) && s.roofAgeMs > 0) {
          best.roofAgeMs = Math.min(CONFIG.ROOF_DECAY_FULL_MS, Math.round(s.roofAgeMs));
        }
        const ratio = best.hp / best.maxHp;
        for (const wid of best.wallIds) {
          const w = placedWalls.get(wid);
          if (w) w.hpRatio = ratio;
        }
        for (const did of best.doorIds) {
          const w = placedWalls.get(did);
          if (w) w.hpRatio = ratio;
        }
      }
    }
  }

  private splitIntoEdgeComponents(walls: WorldPlacedWall[]): WorldPlacedWall[][] {
    const wallsByVertex = new Map<string, number[]>();
    const addVert = (key: string, idx: number) => {
      let arr = wallsByVertex.get(key);
      if (!arr) {
        arr = [];
        wallsByVertex.set(key, arr);
      }
      arr.push(idx);
    };
    const wallVertices: string[][] = [];
    for (let i = 0; i < walls.length; i++) {
      const edges = getWallUnitEdges(walls[i]);
      const verts: string[] = [];
      for (let e = 0; e < edges.length; e++) {
        const ed = edges[e];
        const v1 = `${ed.col},${ed.row}`;
        const v2 = ed.axis === 'h' ? `${ed.col + 1},${ed.row}` : `${ed.col},${ed.row + 1}`;
        verts.push(v1, v2);
        addVert(v1, i);
        addVert(v2, i);
      }
      wallVertices.push(verts);
    }

    const visited = new Uint8Array(walls.length);
    const comps: WorldPlacedWall[][] = [];
    for (let i = 0; i < walls.length; i++) {
      if (visited[i]) continue;
      visited[i] = 1;
      const queue = [i];
      const comp: WorldPlacedWall[] = [];
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        comp.push(walls[cur]);
        const verts = wallVertices[cur];
        for (let v = 0; v < verts.length; v++) {
          const neighbors = wallsByVertex.get(verts[v]);
          if (!neighbors) continue;
          for (let n = 0; n < neighbors.length; n++) {
            const ni = neighbors[n];
            if (!visited[ni]) {
              visited[ni] = 1;
              queue.push(ni);
            }
          }
        }
      }
      comps.push(comp);
    }
    return comps;
  }

  private solveComponent(
    groupKey: string,
    compWalls: WorldPlacedWall[],
    placedFloorTiles: ReadonlyMap<string, WorldFloorTile>,
    outBuildings: RawBuildingCandidate[]
  ): void {
    const structEdges = new Map<string, WorldPlacedWall>();
    let minCol = Infinity;
    let maxCol = -Infinity;
    let minRow = Infinity;
    let maxRow = -Infinity;

    for (let i = 0; i < compWalls.length; i++) {
      const w = compWalls[i];
      const edges = getWallUnitEdges(w);
      for (let e = 0; e < edges.length; e++) {
        const ed = edges[e];
        structEdges.set(ed.key, w);
        if (ed.col < minCol) minCol = ed.col;
        if (ed.col > maxCol) maxCol = ed.col;
        if (ed.row < minRow) minRow = ed.row;
        if (ed.row > maxRow) maxRow = ed.row;
      }
    }

    const width = maxCol - minCol + 3;
    const height = maxRow - minRow + 3;
    if (width <= 2 || height <= 2 || width > MAX_COMPONENT_SPAN_TILES || height > MAX_COMPONENT_SPAN_TILES) {
      return;
    }
    const oCol = minCol - 1;
    const oRow = minRow - 1;
    const toIdx = (c: number, r: number) => (r - oRow) * width + (c - oCol);

    // Bounded exterior BFS flood-fill starting from outer padded corner (oCol, oRow)
    const outside = new Uint8Array(width * height);
    const bfsCols = new Int32Array(width * height);
    const bfsRows = new Int32Array(width * height);
    outside[0] = 1;
    bfsCols[0] = oCol;
    bfsRows[0] = oRow;
    let head = 0;
    let tail = 1;

    while (head < tail) {
      const c = bfsCols[head];
      const r = bfsRows[head];
      head++;

      // North -> edge H:c,r
      if (r - 1 >= oRow && !structEdges.has(`H:${c},${r}`)) {
        const ni = toIdx(c, r - 1);
        if (!outside[ni]) {
          outside[ni] = 1;
          bfsCols[tail] = c;
          bfsRows[tail] = r - 1;
          tail++;
        }
      }
      // South -> edge H:c,r+1
      if (r + 1 < oRow + height && !structEdges.has(`H:${c},${r + 1}`)) {
        const ni = toIdx(c, r + 1);
        if (!outside[ni]) {
          outside[ni] = 1;
          bfsCols[tail] = c;
          bfsRows[tail] = r + 1;
          tail++;
        }
      }
      // West -> edge V:c,r
      if (c - 1 >= oCol && !structEdges.has(`V:${c},${r}`)) {
        const ni = toIdx(c - 1, r);
        if (!outside[ni]) {
          outside[ni] = 1;
          bfsCols[tail] = c - 1;
          bfsRows[tail] = r;
          tail++;
        }
      }
      // East -> edge V:c+1,r
      if (c + 1 < oCol + width && !structEdges.has(`V:${c + 1},${r}`)) {
        const ni = toIdx(c + 1, r);
        if (!outside[ni]) {
          outside[ni] = 1;
          bfsCols[tail] = c + 1;
          bfsRows[tail] = r;
          tail++;
        }
      }
    }

    // Partition enclosed tiles into Rooms and keep ONLY rooms with 100% complete floor coverage
    const roomSeen = new Uint8Array(width * height);
    const roofSupported = new Set<string>();
    const maxSpan = CONFIG.STRUCTURAL_MAX_ROOF_SPAN_HALF;

    for (let r = minRow; r <= maxRow; r++) {
      for (let c = minCol; c <= maxCol; c++) {
        const idx = toIdx(c, r);
        if (outside[idx] || roomSeen[idx]) continue;

        // Collect every tile of this enclosed room (not crossing interior walls/doors)
        const roomCells: Array<[number, number]> = [];
        const rq: Array<[number, number]> = [[c, r]];
        roomSeen[idx] = 1;
        let allFloored = true;

        while (rq.length > 0) {
          const [cc, rr] = rq.pop()!;
          roomCells.push([cc, rr]);
          if (allFloored && !placedFloorTiles.has(floorKeyForCell(cc, rr))) {
            allFloored = false;
          }
          const neighbors: Array<[number, number, string]> = [
            [cc, rr - 1, `H:${cc},${rr}`],
            [cc, rr + 1, `H:${cc},${rr + 1}`],
            [cc - 1, rr, `V:${cc},${rr}`],
            [cc + 1, rr, `V:${cc + 1},${rr}`]
          ];
          for (let d = 0; d < 4; d++) {
            const [nc, nr, ek] = neighbors[d];
            if (nc < minCol || nc > maxCol || nr < minRow || nr > maxRow) continue;
            if (structEdges.has(ek)) continue;
            const ni = toIdx(nc, nr);
            if (outside[ni] || roomSeen[ni]) continue;
            roomSeen[ni] = 1;
            rq.push([nc, nr]);
          }
        }

        if (!allFloored) continue;

        // Multi-source structural support distance BFS within this room (<= maxSpan tiles)
        const roomKeySet = new Set<string>();
        const distMap = new Map<string, number>();
        const sq: Array<[number, number, number]> = [];
        for (let k = 0; k < roomCells.length; k++) {
          const [rc, rr] = roomCells[k];
          const rk = `${rc},${rr}`;
          roomKeySet.add(rk);
          const touchesWall =
            structEdges.has(`H:${rc},${rr}`) ||
            structEdges.has(`H:${rc},${rr + 1}`) ||
            structEdges.has(`V:${rc},${rr}`) ||
            structEdges.has(`V:${rc + 1},${rr}`);
          if (touchesWall) {
            distMap.set(rk, 1);
            sq.push([rc, rr, 1]);
          }
        }
        let sh = 0;
        while (sh < sq.length) {
          const [sc, sr, sd] = sq[sh++];
          if (sd >= maxSpan) continue;
          const dirs: Array<[number, number, string]> = [
            [sc, sr - 1, `H:${sc},${sr}`],
            [sc, sr + 1, `H:${sc},${sr + 1}`],
            [sc - 1, sr, `V:${sc},${sr}`],
            [sc + 1, sr, `V:${sc + 1},${sr}`]
          ];
          for (let d = 0; d < 4; d++) {
            const [nc, nr, ek] = dirs[d];
            if (structEdges.has(ek)) continue;
            const nk = `${nc},${nr}`;
            if (!roomKeySet.has(nk) || distMap.has(nk)) continue;
            distMap.set(nk, sd + 1);
            sq.push([nc, nr, sd + 1]);
          }
        }
        for (const rk of distMap.keys()) {
          roofSupported.add(rk);
        }
      }
    }

    if (roofSupported.size === 0) return;

    // Group adjacent roofed rooms (even across shared interior walls/doors) into unified Buildings
    const bVisited = new Set<string>();
    const refWall = compWalls[0];

    for (const startKey of roofSupported) {
      if (bVisited.has(startKey)) continue;
      bVisited.add(startKey);
      const bq = [startKey];
      const tileKeys: string[] = [];
      const wallIdSet = new Set<number>();
      const doorIdSet = new Set<number>();
      let sumX = 0;
      let sumY = 0;

      while (bq.length > 0) {
        const cur = bq.pop()!;
        tileKeys.push(cur);
        const sep = cur.indexOf(',');
        const cc = Number(cur.slice(0, sep));
        const rr = Number(cur.slice(sep + 1));
        sumX += (cc + 0.5) * TILE;
        sumY += (rr + 0.5) * TILE;

        const edgeKeys = [`H:${cc},${rr}`, `H:${cc},${rr + 1}`, `V:${cc},${rr}`, `V:${cc + 1},${rr}`];
        for (let e = 0; e < 4; e++) {
          const w = structEdges.get(edgeKeys[e]);
          if (!w) continue;
          if (w.wallTier === 'build_door') doorIdSet.add(w.id);
          else wallIdSet.add(w.id);
        }

        const adj = [
          `${cc},${rr - 1}`,
          `${cc},${rr + 1}`,
          `${cc - 1},${rr}`,
          `${cc + 1},${rr}`
        ];
        for (let a = 0; a < 4; a++) {
          const nk = adj[a];
          if (roofSupported.has(nk) && !bVisited.has(nk)) {
            bVisited.add(nk);
            bq.push(nk);
          }
        }
      }

      tileKeys.sort();
      const wallIds = Array.from(wallIdSet).sort((a, b) => a - b);
      const doorIds = Array.from(doorIdSet).sort((a, b) => a - b);
      const allPieceIds = new Set<number>([...wallIds, ...doorIds]);
      outBuildings.push({
        groupKey,
        ownerId: refWall.ownerId,
        tribeId: refWall.tribeId,
        tileKeys,
        wallIds,
        doorIds,
        allPieceIds,
        cx: Math.round(sumX / tileKeys.length),
        cy: Math.round(sumY / tileKeys.length)
      });
    }
  }
}
