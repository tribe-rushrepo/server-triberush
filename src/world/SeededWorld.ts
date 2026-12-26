import { CONFIG } from '../config/index.js';
import type {
  WorldBushNode, WorldFallenLogNode, WorldFernPatchNode, WorldFlowerNode,
  WorldLakeNode, WorldMudNode, WorldMushroomNode, WorldPondNode, WorldRockNode,
  WorldTallgrassFieldNode, WorldTreeNode
} from '../models/types.js';
import { populateOakBiome } from './terrain/biomeGenerator.js';
import { COASTAL_SHOAL_ROCK_ID_BASE, populateCoastalShoalRocks } from './terrain/coastalShoalRockGen.js';
import { CompactColliderIndex } from './terrain/CompactColliderIndex.js';
import { CompactNodeSpatialIndex } from './terrain/CompactNodeSpatialIndex.js';
import { CompactRainforestBushStore } from './terrain/CompactRainforestBushStore.js';
import { CompactWildGrassStore } from './terrain/CompactWildGrassStore.js';
import { populateWorldMushrooms } from './terrain/mushroomWorldGen.js';
import { TallgrassSpatialIndex } from './terrain/tallgrassFieldGen.js';
import { WaterHazardSpatialIndex } from './terrain/waterHazardIndex.js';
import { getMainlandRiverSpeedMult, isPointInMainlandRiver } from './terrain/mainlandRiver.js';
import { carveMainlandRiverCorridor } from './terrain/mainlandRiverCarve.js';
import { resetSeededWorldSameSeedInPlace } from './terrain/worldNodeResetHelper.js';
import { carveUndergroundPortalClearingsAndColliders, isPointInUndergroundPortalClearing } from './underground/portalClearingsAndColliders.js';
import { buildBoxHutWallColliders } from './handlers/building/BoxHutInteriorHelper.js';
import {
  ARCHIPELAGO_ISLANDS, MAINLAND_LEGACY_OFFSET, SHALLOW_SEA_MAX_RATIO, clampFootPositionWithPiers,
  classifyArchipelagoPoint, getArchipelagoRadialRatioFast, getArchipelagoSpeedMultFast, getDockHutWingBoxes,
  getNormalizedIslandRadialRatio, getWatchtowerParapetBoxes, isPointInsideAnyPier, type WalkablePierZone
} from './terrain/islandArchipelago.js';
import {
  BAKED_LAKE_POLYGONS, BAKED_POND_POLYGONS, createSeededRng, isPointInIceSpeedZones,
  isPointInsideFreeformZone, type BoxCollider, type SolidCollider, type SpeedZone
} from './terrain/terrainContours.js';

export { createSeededRng, type BoxCollider, type SolidCollider };

const COLLISION_CELL_SIZE = 512;

export class SeededWorld {
  public seed: number;
  public readonly size: number;

  // Forest Environment Features
  public readonly lakes: WorldLakeNode[] = [];
  public readonly ponds: WorldPondNode[] = [];
  public readonly mudPatches: WorldMudNode[] = [];
  public readonly fallenLogs: WorldFallenLogNode[] = [];
  public readonly fernPatches: WorldFernPatchNode[] = [];
  public readonly tallgrassFields: WorldTallgrassFieldNode[] = [];

  // Interactive Harvestable / Mineable Forest Nodes
  public readonly trees: WorldTreeNode[] = [];
  public readonly rocks: WorldRockNode[] = [];
  public readonly bushes: WorldBushNode[] = [];
  public readonly flowers: WorldFlowerNode[] = [];
  public readonly mushrooms: WorldMushroomNode[] = [];

  public readonly treesById: Map<number, WorldTreeNode> = new Map();
  public readonly rocksById: Map<number, WorldRockNode> = new Map();
  public readonly bushesById: Map<number, WorldBushNode> = new Map();
  public readonly mushroomsById: Map<number, WorldMushroomNode> = new Map();
  public readonly lakesById: Map<number, WorldLakeNode> = new Map();
  public readonly pondsById: Map<number, WorldPondNode> = new Map();

  private readonly colliderIndex: CompactColliderIndex;
  private readonly boxColliderBuckets: Map<number, BoxCollider[]> = new Map();
  private readonly walkablePierZones: Map<number, WalkablePierZone> = new Map();
  private speedZoneBuckets: Map<number, SpeedZone[]> = new Map();
  private treeIndex: CompactNodeSpatialIndex<WorldTreeNode>;
  private rockIndex: CompactNodeSpatialIndex<WorldRockNode>;
  private bushIndex: CompactNodeSpatialIndex<WorldBushNode>;
  private mushroomIndex: CompactNodeSpatialIndex<WorldMushroomNode>;
  private readonly tallgrassIndex: TallgrassSpatialIndex;
  private readonly waterHazardIndex: WaterHazardSpatialIndex;
  private indexedLakesCount = 0;
  private indexedPondsCount = 0;
  private indexedMudsCount = 0;
  public readonly wildGrass: CompactWildGrassStore;
  public readonly rainforestBushes: CompactRainforestBushStore;
  private readonly nearbyBushesScratch: WorldBushNode[] = [];
  private readonly resolveScratch: { x: number; y: number } = { x: 0, y: 0 };
  public readonly alteredTreeIds: Set<number> = new Set();
  public readonly alteredRockIds: Set<number> = new Set();
  public readonly alteredBushIds: Set<number> = new Set();
  public readonly alteredMushroomIds: Set<number> = new Set();
  public readonly relocatedTreeIds: Set<number> = new Set();
  public readonly relocatedRockIds: Set<number> = new Set();
  public readonly relocatedBushIds: Set<number> = new Set();
  private readonly originalTreePosById: Map<number, { x: number; y: number }> = new Map();
  private readonly originalRockPosById: Map<number, { x: number; y: number }> = new Map();
  private readonly originalBushPosById: Map<number, { x: number; y: number }> = new Map();
  private gridCols: number;
  private isGeneratingBiome = false;
  public isGenerated = false;

  constructor(seed: number = CONFIG.WORLD_SEED, size: number = CONFIG.WORLD_SIZE, deferGeneration = false) {
    this.seed = seed;
    this.size = size;
    this.gridCols = Math.ceil(size / COLLISION_CELL_SIZE);
    this.colliderIndex = new CompactColliderIndex(size, COLLISION_CELL_SIZE);
    this.treeIndex = new CompactNodeSpatialIndex(this.trees, size, COLLISION_CELL_SIZE);
    this.rockIndex = new CompactNodeSpatialIndex(this.rocks, size, COLLISION_CELL_SIZE);
    this.bushIndex = new CompactNodeSpatialIndex(this.bushes, size, COLLISION_CELL_SIZE);
    this.mushroomIndex = new CompactNodeSpatialIndex(this.mushrooms, size, COLLISION_CELL_SIZE);
    this.tallgrassIndex = new TallgrassSpatialIndex(size);
    this.waterHazardIndex = new WaterHazardSpatialIndex(size);
    this.wildGrass = new CompactWildGrassStore(size, COLLISION_CELL_SIZE);
    this.rainforestBushes = new CompactRainforestBushStore(size, COLLISION_CELL_SIZE);
    if (!deferGeneration) this.generateOakBiome();
  }

  public ensureGenerated(): void {
    if (!this.isGenerated) this.generateOakBiome();
  }

  public resetToFreshSameSeed(): void {
    if (!this.isGenerated) { this.generateOakBiome(); return; }
    resetSeededWorldSameSeedInPlace({
      treesById: this.treesById, rocksById: this.rocksById, bushesById: this.bushesById, mushroomsById: this.mushroomsById,
      alteredTreeIds: this.alteredTreeIds, alteredRockIds: this.alteredRockIds, alteredBushIds: this.alteredBushIds, alteredMushroomIds: this.alteredMushroomIds,
      relocatedTreeIds: this.relocatedTreeIds, relocatedRockIds: this.relocatedRockIds, relocatedBushIds: this.relocatedBushIds,
      originalTreePosById: this.originalTreePosById, originalRockPosById: this.originalRockPosById, originalBushPosById: this.originalBushPosById,
      colliderIndex: this.colliderIndex, boxColliderBuckets: this.boxColliderBuckets, walkablePierZones: this.walkablePierZones,
      treeIndex: this.treeIndex, rockIndex: this.rockIndex, bushIndex: this.bushIndex, wildGrass: this.wildGrass, rainforestBushes: this.rainforestBushes,
      addSolidCollider: (col) => this.addSolidCollider(col),
      removeSolidCollider: (k, id, x, y, r) => this.removeSolidCollider(k, id, x, y, r)
    });
  }

  public regenerateWithSeed(newSeed: number): void {
    this.seed = newSeed;
    this.lakes.length = 0; this.ponds.length = 0; this.mudPatches.length = 0; this.fallenLogs.length = 0; this.fernPatches.length = 0; this.tallgrassFields.length = 0;
    this.trees.length = 0; this.rocks.length = 0; this.bushes.length = 0; this.flowers.length = 0; this.mushrooms.length = 0;
    this.treesById.clear(); this.rocksById.clear(); this.bushesById.clear(); this.mushroomsById.clear(); this.lakesById.clear(); this.pondsById.clear();
    this.colliderIndex.clear(); this.boxColliderBuckets.clear(); this.walkablePierZones.clear(); this.speedZoneBuckets.clear();
    this.treeIndex.clear(); this.rockIndex.clear(); this.bushIndex.clear(); this.mushroomIndex.clear(); this.tallgrassIndex.clear();
    this.waterHazardIndex.clear(); this.wildGrass.clear(); this.rainforestBushes.clear();
    this.indexedLakesCount = 0; this.indexedPondsCount = 0; this.indexedMudsCount = 0;
    this.alteredTreeIds.clear(); this.alteredRockIds.clear(); this.alteredBushIds.clear(); this.alteredMushroomIds.clear();
    this.relocatedTreeIds.clear(); this.relocatedRockIds.clear(); this.relocatedBushIds.clear();
    this.originalTreePosById.clear(); this.originalRockPosById.clear(); this.originalBushPosById.clear();
    this.generateOakBiome();
  }

  private generateOakBiome(): void {
    this.isGeneratingBiome = true;
    populateOakBiome({
      seed: this.seed, size: this.size, lakes: this.lakes, ponds: this.ponds, mudPatches: this.mudPatches,
      tallgrassFields: this.tallgrassFields, fallenLogs: this.fallenLogs, trees: this.trees, rocks: this.rocks,
      bushes: this.bushes, flowers: this.flowers, treesById: this.treesById, rocksById: this.rocksById, bushesById: this.bushesById,
      addSolidCollider: (col) => this.addSolidCollider(col), addSpeedZone: (zone) => this.addSpeedZone(zone),
      registerTreeBucket: (node) => this.treeIndex.insert(node, this.trees.length - 1),
      registerRockBucket: (node) => this.rockIndex.insert(node, this.rocks.length - 1),
      registerBushBucket: (node) => this.bushIndex.insert(node, this.bushes.length - 1),
      registerTallgrassField: (field) => this.tallgrassIndex.insert(field),
      isPointInTallgrass: (x, y, pad) => this.tallgrassIndex.isPointInTallgrass(x, y, pad),
      addWildGrass: (id, x, y, radius, rotation, isSnow) => {
        if (!isPointInMainlandRiver(x, y, this.size, radius + 22) && !isPointInUndergroundPortalClearing(x, y, this.seed, this.size, radius, false)) this.wildGrass.add(id, x, y, radius, rotation, isSnow);
      },
      overlapsWaterOrMud: (x, y, pad) => this.overlapsWaterOrMud(x, y, pad),
      overlapsAnySolid: (x, y, gap) => this.overlapsAnySolid(x, y, gap)
    });
    for (let i = 0; i < this.lakes.length; i++) this.lakesById.set(this.lakes[i].id, this.lakes[i]);
    for (let i = 0; i < this.ponds.length; i++) this.pondsById.set(this.ponds[i].id, this.ponds[i]);
    populateWorldMushrooms({
      seed: this.seed, size: this.size, trees: this.trees,
      mushrooms: this.mushrooms, mushroomsById: this.mushroomsById,
      registerMushroomBucket: (node) => this.mushroomIndex.insert(node, this.mushrooms.length - 1),
      isPointInTallgrass: (x, y, pad) => this.tallgrassIndex.isPointInTallgrass(x, y, pad),
      overlapsWaterOrMud: (x, y, pad) => this.overlapsWaterOrMud(x, y, pad),
      overlapsAnySolid: (x, y, gap) => this.overlapsAnySolid(x, y, gap)
    });
    const riverPruned = carveMainlandRiverCorridor({
      size: this.size, lakes: this.lakes, ponds: this.ponds, mudPatches: this.mudPatches, fallenLogs: this.fallenLogs,
      trees: this.trees, rocks: this.rocks, bushes: this.bushes, flowers: this.flowers, mushrooms: this.mushrooms,
      tallgrassFields: this.tallgrassFields, lakesById: this.lakesById, pondsById: this.pondsById,
      treesById: this.treesById, rocksById: this.rocksById, bushesById: this.bushesById, mushroomsById: this.mushroomsById,
      speedZoneBuckets: this.speedZoneBuckets, removeSolidCollider: (k, id, x, y, r) => this.removeSolidCollider(k, id, x, y, r),
      rebuildNodeSpatialIndexes: () => this.rebuildNodeSpatialIndexes()
    }, true);
    const portalPruned = carveUndergroundPortalClearingsAndColliders({
      seed: this.seed, size: this.size, trees: this.trees, rocks: this.rocks, bushes: this.bushes, flowers: this.flowers,
      mushrooms: this.mushrooms, fallenLogs: this.fallenLogs, treesById: this.treesById, rocksById: this.rocksById,
      bushesById: this.bushesById, mushroomsById: this.mushroomsById, addBoxCollider: (b) => this.addBoxCollider(b),
      removeSolidCollider: (k, id, x, y, r) => this.removeSolidCollider(k, id, x, y, r), rebuildNodeSpatialIndexes: () => this.rebuildNodeSpatialIndexes()
    }, true);
    if (riverPruned || portalPruned) this.rebuildNodeSpatialIndexes();
    this.rainforestBushes.populate({
      seed: this.seed, size: this.size, trees: this.trees, rocks: this.rocks, fallenLogs: this.fallenLogs,
      isPointInTallgrass: (x, y, pad) => this.tallgrassIndex.isPointInTallgrass(x, y, pad),
      overlapsWaterOrMud: (x, y, pad) => this.overlapsWaterOrMud(x, y, pad),
      overlapsAnySolid: (x, y, gap) => this.overlapsAnySolid(x, y, gap)
    });
    populateCoastalShoalRocks({
      seed: this.seed, size: this.size, rocks: this.rocks, rocksById: this.rocksById,
      addSolidCollider: (col) => this.addSolidCollider(col),
      registerRockBucket: (node) => this.rockIndex.insert(node, this.rocks.length - 1),
      overlapsAnySolid: (x, y, gap) => this.overlapsAnySolid(x, y, gap)
    });
    this.isGeneratingBiome = false;
    this.isGenerated = true;
  }

  private rebuildNodeSpatialIndexes(): void {
    this.treeIndex.clear(); this.rockIndex.clear(); this.bushIndex.clear(); this.mushroomIndex.clear(); this.tallgrassIndex.clear();
    for (let i = 0; i < this.trees.length; i++) this.treeIndex.insert(this.trees[i], i);
    for (let i = 0; i < this.rocks.length; i++) this.rockIndex.insert(this.rocks[i], i);
    for (let i = 0; i < this.bushes.length; i++) this.bushIndex.insert(this.bushes[i], i);
    for (let i = 0; i < this.mushrooms.length; i++) this.mushroomIndex.insert(this.mushrooms[i], i);
    for (let i = 0; i < this.tallgrassFields.length; i++) this.tallgrassIndex.insert(this.tallgrassFields[i]);
    this.waterHazardIndex.rebuildFromLists(this.lakes, this.ponds, this.mudPatches);
    this.indexedLakesCount = this.lakes.length;
    this.indexedPondsCount = this.ponds.length;
    this.indexedMudsCount = this.mudPatches.length;
  }

  private bucketKey(cx: number, cy: number): number {
    return cy * this.gridCols + cx;
  }

  private findRandomResourceSpawn(
    clearanceRadius: number,
    isBlockedByTerritory: (x: number, y: number) => boolean,
    preferOuterIslands: boolean = false
  ): { x: number; y: number } | null {
    const isArch = this.size >= 50000;
    const margin = 300;
    const span = this.size - margin * 2;
    for (let attempt = 0; attempt < 60; attempt++) {
      let cx: number;
      let cy: number;
      if (isArch) {
        const isl = preferOuterIslands
          ? ARCHIPELAGO_ISLANDS[1 + Math.floor(Math.random() * (ARCHIPELAGO_ISLANDS.length - 1))]
          : ARCHIPELAGO_ISLANDS[0];
        const bb = isl.bbox;
        cx = Math.round(bb.minX + Math.random() * (bb.maxX - bb.minX));
        cy = Math.round(bb.minY + Math.random() * (bb.maxY - bb.minY));
        if (getNormalizedIslandRadialRatio(isl, cx, cy) > 0.92) continue;
      } else {
        cx = Math.round(margin + Math.random() * span);
        cy = Math.round(margin + Math.random() * span);
      }
      if (isBlockedByTerritory(cx, cy) || isPointInUndergroundPortalClearing(cx, cy, this.seed, this.size, clearanceRadius, true)) continue;
      if (this.overlapsWaterOrMud(cx, cy, clearanceRadius + 16) || this.tallgrassIndex.isPointInTallgrass(cx, cy, clearanceRadius + 20) || this.overlapsAnySolid(cx, cy, clearanceRadius + 24)) continue;
      return { x: cx, y: cy };
    }
    return null;
  }

  public relocateTree(tree: WorldTreeNode, isBlockedByTerritory: (x: number, y: number) => boolean): boolean {
    const nextPos = this.findRandomResourceSpawn(tree.trunkRadius + 14, isBlockedByTerritory, tree.kind >= 5);
    if (!nextPos) return false;
    if (!this.originalTreePosById.has(tree.id)) this.originalTreePosById.set(tree.id, { x: tree.x, y: tree.y });
    tree.x = nextPos.x; tree.y = nextPos.y;
    this.treeIndex.relocate(tree);
    this.relocatedTreeIds.add(tree.id);
    return true;
  }

  public relocateRock(rock: WorldRockNode, isBlockedByTerritory: (x: number, y: number) => boolean): boolean {
    if (rock.id >= COASTAL_SHOAL_ROCK_ID_BASE) return false;
    const isBlocked = (cx: number, cy: number): boolean => {
      if (isBlockedByTerritory(cx, cy)) return true;
      const trees = this.queryNearbyTrees(cx, cy);
      for (let i = 0; i < trees.length; i++) {
        const t = trees[i];
        if (t.destroyedAt !== null) continue;
        const minClear = t.canopyRadius + rock.radius * 0.4;
        if ((cx - t.x) ** 2 + (cy - t.y) ** 2 < minClear * minClear) return true;
      }
      return false;
    };
    const nextPos = this.findRandomResourceSpawn(rock.radius + 14, isBlocked, rock.kind >= 4);
    if (!nextPos) return false;
    if (!this.originalRockPosById.has(rock.id)) this.originalRockPosById.set(rock.id, { x: rock.x, y: rock.y });
    rock.x = nextPos.x; rock.y = nextPos.y;
    this.rockIndex.relocate(rock);
    this.relocatedRockIds.add(rock.id);
    return true;
  }

  public relocateBush(bush: WorldBushNode, isBlockedByTerritory: (x: number, y: number) => boolean): boolean {
    const onOuter = this.size >= 50000 && classifyArchipelagoPoint(bush.x, bush.y, this.size).island?.isMain === false;
    const isBlocked = bush.kind === 13
      ? (cx: number, cy: number) => isBlockedByTerritory(cx, cy) || (this.size >= 50000 && (() => { const info = classifyArchipelagoPoint(cx, cy, this.size); return info.isSnowy || info.isSandy || info.isSeawater || info.signedDistPx > -845; })())
      : isBlockedByTerritory;
    const nextPos = this.findRandomResourceSpawn(bush.radius + 10, isBlocked, onOuter);
    if (!nextPos) return false;
    if (!this.originalBushPosById.has(bush.id)) this.originalBushPosById.set(bush.id, { x: bush.x, y: bush.y });
    bush.x = nextPos.x; bush.y = nextPos.y;
    if (bush.kind === 12) this.wildGrass.relocate(bush);
    else if (bush.kind === 13) this.rainforestBushes.relocate(bush);
    else this.bushIndex.relocate(bush);
    this.relocatedBushIds.add(bush.id);
    return true;
  }

  public getBushById(id: number): WorldBushNode | undefined { return this.bushesById.get(id) ?? this.wildGrass.getById(id) ?? this.rainforestBushes.getById(id); }
  public collectWildGrassInRect(cx: number, cy: number, halfPx: number): WorldBushNode[] {
    const wg = this.wildGrass.collectInRect(cx, cy, halfPx, this.alteredBushIds, this.relocatedBushIds);
    const rf = this.rainforestBushes.collectInRect(cx, cy, halfPx, this.alteredBushIds, this.relocatedBushIds);
    return rf.length > 0 ? wg.concat(rf) : wg;
  }
  public queryNearbyTrees(x: number, y: number): ReadonlyArray<WorldTreeNode> { return this.treeIndex.query3x3(x, y); }
  public queryNearbyRocks(x: number, y: number): ReadonlyArray<WorldRockNode> { return this.rockIndex.query3x3(x, y); }

  public queryNearbyBushes(x: number, y: number): ReadonlyArray<WorldBushNode> {
    const regular = this.bushIndex.query3x3(x, y);
    const out = this.nearbyBushesScratch;
    out.length = 0;
    for (let i = 0; i < regular.length; i++) out.push(regular[i]);
    this.wildGrass.query3x3Into(x, y, out, this.alteredBushIds, this.relocatedBushIds);
    this.rainforestBushes.query3x3Into(x, y, out, this.alteredBushIds, this.relocatedBushIds);
    return out;
  }

  public queryNearbyMushrooms(x: number, y: number): ReadonlyArray<WorldMushroomNode> { return this.mushroomIndex.query3x3(x, y); }
  public addSolidCollider(col: SolidCollider): void { this.colliderIndex.add(col); }
  public removeSolidCollider(kind: 'tree' | 'rock' | 'chest' | 'log' | 'totem' | 'structure', id: number, x: number, y: number, radius: number): void { this.colliderIndex.remove(kind, id, x, y, radius); }
  public clearBoxColliders(): void { this.boxColliderBuckets.clear(); this.walkablePierZones.clear(); }

  public registerDockHutColliders(structureId: number, x: number, y: number, rotationQuarter = 0): void {
    this.removeDockHutColliders(structureId, x, y);
    this.walkablePierZones.set(structureId, { id: structureId, x, y, halfW: 162, halfH: 162 });
    const wings = getDockHutWingBoxes(structureId, x, y, rotationQuarter);
    for (let i = 0; i < wings.length; i++) this.addBoxCollider(wings[i]);
  }

  public removeDockHutColliders(structureId: number, x: number, y: number): void {
    this.walkablePierZones.delete(structureId);
    this.removeBoxCollider('structure', structureId, x, y, 168, 168);
  }

  public isPointOnWalkablePier(x: number, y: number): boolean {
    return isPointInsideAnyPier(this.walkablePierZones, x, y);
  }

  public addBoxCollider(box: BoxCollider): void {
    const minCx = Math.max(0, Math.floor((box.x - box.halfW) / COLLISION_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((box.x + box.halfW) / COLLISION_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((box.y - box.halfH) / COLLISION_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((box.y + box.halfH) / COLLISION_CELL_SIZE));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = this.bucketKey(cx, cy);
        let list = this.boxColliderBuckets.get(key);
        if (!list) {
          list = [];
          this.boxColliderBuckets.set(key, list);
        }
        list.push(box);
      }
    }
  }

  public removeBoxCollider(
    kind: 'wall' | 'structure',
    id: number,
    x: number,
    y: number,
    halfW: number,
    halfH: number
  ): void {
    const minCx = Math.max(0, Math.floor((x - halfW) / COLLISION_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + halfW) / COLLISION_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((y - halfH) / COLLISION_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + halfH) / COLLISION_CELL_SIZE));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const list = this.boxColliderBuckets.get(this.bucketKey(cx, cy));
        if (!list) continue;
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].kind === kind && list[i].id === id) {
            list.splice(i, 1);
          }
        }
      }
    }
  }

  public registerBoxHutColliders(structureId: number, x: number, y: number, rotationQuarter = 0): void {
    this.removeBoxHutColliders(structureId, x, y);
    const walls = buildBoxHutWallColliders(structureId, x, y, (rotationQuarter & 3) as 0 | 1 | 2 | 3);
    for (let i = 0; i < walls.length; i++) this.addBoxCollider(walls[i]);
  }

  public removeBoxHutColliders(structureId: number, x: number, y: number): void {
    this.removeBoxCollider('structure', structureId, x, y, 102, 102);
    this.removeSolidCollider('structure', structureId, x, y, 102);
  }

  public registerHutColliders(structureId: number, x: number, y: number, rotationQuarter = 0): void {
    const ringRadius = 72;
    const segRadius = 15;
    const totalSegments = 12;
    const doorAngle = Math.PI / 2 + (rotationQuarter * Math.PI) / 2;
    for (let i = 0; i < totalSegments; i++) {
      const ang = (i / totalSegments) * Math.PI * 2;
      const diffFromDoor = Math.abs(Math.atan2(Math.sin(ang - doorAngle), Math.cos(ang - doorAngle)));
      if (diffFromDoor < 0.56) continue;
      this.addSolidCollider({
        kind: 'structure',
        id: structureId,
        x: x + Math.cos(ang) * ringRadius,
        y: y + Math.sin(ang) * ringRadius,
        radius: segRadius
      });
    }
  }

  public removeHutColliders(structureId: number, x: number, y: number): void {
    this.removeSolidCollider('structure', structureId, x, y, 102);
  }

  public registerWatchtowerColliders(structureId: number, x: number, y: number, rotationQuarter = 0): void {
    this.removeWatchtowerColliders(structureId, x, y);
    const walls = getWatchtowerParapetBoxes(structureId, x, y, rotationQuarter);
    for (let i = 0; i < walls.length; i++) this.addBoxCollider(walls[i]);
  }

  public removeWatchtowerColliders(structureId: number, x: number, y: number): void {
    this.removeBoxCollider('structure', structureId, x, y, 64, 64);
  }

  private addSpeedZone(zone: SpeedZone): void {
    const minCx = Math.max(0, Math.floor((zone.x - zone.radius) / COLLISION_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((zone.x + zone.radius) / COLLISION_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((zone.y - zone.radius) / COLLISION_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((zone.y + zone.radius) / COLLISION_CELL_SIZE));

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = this.bucketKey(cx, cy);
        let list = this.speedZoneBuckets.get(key);
        if (!list) {
          list = [];
          this.speedZoneBuckets.set(key, list);
        }
        list.push(zone);
      }
    }
  }

  public isPointInTallgrass(x: number, y: number, pad: number = 0): boolean {
    return this.tallgrassIndex.isPointInTallgrass(x, y, pad);
  }
  public overlapsTallgrassRect(cx: number, cy: number, halfW: number, halfH: number, pad: number = 12): boolean {
    return this.tallgrassIndex.overlapsRect(cx - halfW, cx + halfW, cy - halfH, cy + halfH, pad);
  }
  public clearTallgrassInSquare(cx: number, cy: number, halfPx: number): void {
    const keep = this.tallgrassFields.filter((f) => f.maxX + 24 < cx - halfPx || f.minX - 24 > cx + halfPx || f.maxY + 24 < cy - halfPx || f.minY - 24 > cy + halfPx);
    this.tallgrassFields.splice(0, this.tallgrassFields.length, ...keep); this.tallgrassIndex.rebuildFrom(this.tallgrassFields);
  }

  public isPointOnFrozenIce(x: number, y: number): boolean {
    const cx = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / COLLISION_CELL_SIZE)));
    const cy = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / COLLISION_CELL_SIZE)));
    return isPointInIceSpeedZones(this.speedZoneBuckets.get(this.bucketKey(cx, cy)), x, y);
  }

  public getMovementSpeedMultiplier(x: number, y: number): number {
    let minMult = 1.0;
    if (this.size >= 50000 && !this.isPointOnWalkablePier(x, y)) {
      minMult = Math.min(minMult, getArchipelagoSpeedMultFast(x, y, this.size));
      minMult = Math.min(minMult, getMainlandRiverSpeedMult(x, y, this.size));
    }
    if (minMult > CONFIG.TALLGRASS_SPEED_MULT && this.tallgrassIndex.isPointInTallgrass(x, y)) {
      minMult = CONFIG.TALLGRASS_SPEED_MULT;
    }
    const cx = Math.max(0, Math.min(this.gridCols - 1, Math.floor(x / COLLISION_CELL_SIZE)));
    const cy = Math.max(0, Math.min(this.gridCols - 1, Math.floor(y / COLLISION_CELL_SIZE)));
    const list = this.speedZoneBuckets.get(this.bucketKey(cx, cy));
    if (!list) return minMult;

    for (let i = 0; i < list.length; i++) {
      const z = list[i];
      if (z.multiplier >= minMult) continue;
      if ((x - z.x) ** 2 + (y - z.y) ** 2 > z.radius * z.radius) continue;
      if (z.contour && z.rx && z.ry) {
        if (isPointInsideFreeformZone(x, y, z.x, z.y, z.rx, z.ry, z.rotation || 0, z.contour)) {
          minMult = z.multiplier;
        }
      } else {
        minMult = z.multiplier;
      }
    }
    return minMult;
  }

  public isPointInsideWaterBody(
    x: number, y: number, waterKind: 'pond' | 'lake' | 'sea_cove', waterId: number, insetScale = 0.86
  ): boolean {
    if (waterKind === 'sea_cove') {
      const arch = classifyArchipelagoPoint(x, y, this.size);
      return arch.zone === 'shallow_sea' && arch.island?.id === waterId;
    }
    if (waterKind === 'pond') {
      const pd = this.pondsById.get(waterId);
      if (!pd) return false;
      const poly = BAKED_POND_POLYGONS[pd.variant % BAKED_POND_POLYGONS.length];
      return isPointInsideFreeformZone(x, y, pd.x, pd.y, pd.radius * 0.92 * insetScale, pd.radius * 0.86 * insetScale, pd.rotation, poly);
    }
    const lk = this.lakesById.get(waterId);
    if (!lk) return false;
    const poly = BAKED_LAKE_POLYGONS[lk.variant % BAKED_LAKE_POLYGONS.length];
    return isPointInsideFreeformZone(x, y, lk.x, lk.y, lk.outerRadius * 0.94 * insetScale, lk.outerRadius * 0.86 * insetScale, lk.rotation, poly);
  }

  public overlapsWaterOrMud(x: number, y: number, padding: number = 25): boolean {
    if (this.size >= 50000) {
      const arch = classifyArchipelagoPoint(x, y, this.size);
      if (arch.isSeawater || arch.radialRatio > 0.992 - padding / 12000) return true;
      if (!this.isGeneratingBiome && isPointInMainlandRiver(x, y, this.size, padding)) return true;
    }
    while (this.indexedLakesCount < this.lakes.length) {
      const lk = this.lakes[this.indexedLakesCount++];
      this.waterHazardIndex.insert(lk.x, lk.y, lk.outerRadius);
    }
    while (this.indexedPondsCount < this.ponds.length) {
      const pd = this.ponds[this.indexedPondsCount++];
      this.waterHazardIndex.insert(pd.x, pd.y, pd.radius);
    }
    while (this.indexedMudsCount < this.mudPatches.length) {
      const md = this.mudPatches[this.indexedMudsCount++];
      this.waterHazardIndex.insert(md.x, md.y, md.radius * 0.72);
    }
    return this.waterHazardIndex.overlaps(x, y, padding);
  }

  private overlapsAnyBoxCollider(x: number, y: number, minGapRadius: number, portalOnly: boolean): boolean {
    if (this.boxColliderBuckets.size === 0) return false;
    const pad = minGapRadius + 164;
    const minCx = Math.max(0, Math.floor((x - pad) / COLLISION_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((x + pad) / COLLISION_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((y - pad) / COLLISION_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((y + pad) / COLLISION_CELL_SIZE));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const boxes = this.boxColliderBuckets.get(this.bucketKey(cx, cy));
        if (!boxes) continue;
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          if (portalOnly && b.id >= 0) continue;
          const dx = x - Math.max(b.x - b.halfW, Math.min(x, b.x + b.halfW));
          const dy = y - Math.max(b.y - b.halfH, Math.min(y, b.y + b.halfH));
          if (dx * dx + dy * dy < minGapRadius * minGapRadius) return true;
        }
      }
    }
    return false;
  }

  public overlapsAnySolid(x: number, y: number, minGapRadius: number): boolean {
    return this.colliderIndex.overlapsAny(x, y, minGapRadius) || this.overlapsAnyBoxCollider(x, y, minGapRadius, true);
  }

  public overlapsAnyNonResourceSolid(x: number, y: number, minGapRadius: number): boolean {
    return this.colliderIndex.overlapsAnyNonResource(x, y, minGapRadius) || this.overlapsAnyBoxCollider(x, y, minGapRadius, false);
  }

  public overlapsUndergroundPortal(x: number, y: number, minGapRadius: number): boolean {
    return this.overlapsAnyBoxCollider(x, y, minGapRadius, true);
  }

  public resetAllNodes(): void {
    for (const t of this.trees) {
      if (t.destroyedAt !== null) { t.destroyedAt = null; this.addSolidCollider({ kind: 'tree', id: t.id, x: t.x, y: t.y, radius: t.trunkRadius }); }
      t.hp = t.maxHp;
    }
    for (const r of this.rocks) {
      if (r.destroyedAt !== null) { r.destroyedAt = null; this.addSolidCollider({ kind: 'rock', id: r.id, x: r.x, y: r.y, radius: r.radius }); }
      r.hp = r.maxHp;
    }
    for (const b of this.bushes) { b.destroyedAt = null; b.hp = b.maxHp; b.hasFruit = b.spawnsFruit; b.fruitRegrowAt = null; }
    this.wildGrass.resetAll(); this.rainforestBushes.resetAll();
    for (let i = 0; i < this.mushrooms.length; i++) this.mushrooms[i].pickedAt = null;
    this.alteredTreeIds.clear(); this.alteredRockIds.clear(); this.alteredBushIds.clear(); this.alteredMushroomIds.clear();
  }

  public resolvePositionInto(
    nextX: number,
    nextY: number,
    playerRadius: number,
    out: { x: number; y: number }
  ): { x: number; y: number } {
    const pad = playerRadius + 14;
    out.x = Math.max(pad, Math.min(this.size - pad, nextX));
    out.y = Math.max(pad, Math.min(this.size - pad, nextY));
    const queryRadius = playerRadius + 164;
    const minCx = Math.max(0, Math.floor((out.x - queryRadius) / COLLISION_CELL_SIZE));
    const maxCx = Math.min(this.gridCols - 1, Math.floor((out.x + queryRadius) / COLLISION_CELL_SIZE));
    const minCy = Math.max(0, Math.floor((out.y - queryRadius) / COLLISION_CELL_SIZE));
    const maxCy = Math.min(this.gridCols - 1, Math.floor((out.y + queryRadius) / COLLISION_CELL_SIZE));
    const hasBoxes = this.boxColliderBuckets.size > 0;

    for (let pass = 0; pass < 2; pass++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          this.colliderIndex.resolveCirclesInCell(cx, cy, playerRadius, out);
          if (hasBoxes) {
            const boxes = this.boxColliderBuckets.get(this.bucketKey(cx, cy));
            if (boxes) {
              let rx = out.x;
              let ry = out.y;
              for (let i = 0; i < boxes.length; i++) {
                const b = boxes[i];
                const dx = rx - Math.max(b.x - b.halfW, Math.min(rx, b.x + b.halfW));
                const dy = ry - Math.max(b.y - b.halfH, Math.min(ry, b.y + b.halfH));
                const distSq = dx * dx + dy * dy;
                if (distSq < playerRadius * playerRadius) {
                  if (distSq > 0.0001) {
                    const dist = Math.sqrt(distSq);
                    const push = (playerRadius - dist) / dist;
                    rx += dx * push;
                    ry += dy * push;
                  } else {
                    const penX = b.halfW + playerRadius - Math.abs(rx - b.x);
                    const penY = b.halfH + playerRadius - Math.abs(ry - b.y);
                    if (penX < penY) rx += rx >= b.x ? penX : -penX;
                    else ry += ry >= b.y ? penY : -penY;
                  }
                }
              }
              out.x = rx;
              out.y = ry;
            }
          }
        }
      }
    }
    if (this.size >= 50000) {
      const maxRatio = SHALLOW_SEA_MAX_RATIO - 0.003;
      if (
        !isPointInsideAnyPier(this.walkablePierZones, out.x, out.y) &&
        getArchipelagoRadialRatioFast(out.x, out.y, this.size) > maxRatio
      ) {
        const clamped = clampFootPositionWithPiers(out.x, out.y, this.size, this.walkablePierZones);
        out.x = clamped.x;
        out.y = clamped.y;
      }
    }
    out.x = Math.max(pad, Math.min(this.size - pad, out.x));
    out.y = Math.max(pad, Math.min(this.size - pad, out.y));
    return out;
  }

  public resolvePlayerPosition(nextX: number, nextY: number, playerRadius: number = CONFIG.PLAYER_RADIUS): { x: number; y: number } {
    this.resolvePositionInto(nextX, nextY, playerRadius, this.resolveScratch);
    return { x: this.resolveScratch.x, y: this.resolveScratch.y };
  }

  public getSafeSpawnPosition(seedOffset: number = 0): { x: number; y: number } {
    const center = this.size >= 50000 ? ARCHIPELAGO_ISLANDS[0].cx : this.size / 2;
    const angle = ((seedOffset * 137.508) % 360) * (Math.PI / 180);
    const dist = 60 + ((seedOffset * 43) % 210);
    return this.resolvePlayerPosition(center + Math.cos(angle) * dist, center + Math.sin(angle) * dist);
  }

  public getRandomSafeSpawnPosition(
    activePlayers: ReadonlyArray<{ x: number; y: number; isDead?: boolean; tribeId?: string | null }> = [],
    ownTribeId: string | null = null
  ): { x: number; y: number } {
    const isArch = this.size >= 50000;
    const margin = CONFIG.SPAWN_WORLD_MARGIN;
    const minEnemyDist = CONFIG.SPAWN_MIN_ENEMY_DISTANCE;
    const mainOrigin = isArch ? MAINLAND_LEGACY_OFFSET : 0;
    const mainSpan = isArch ? 25600 : this.size;
    const span = mainSpan - margin * 2;
    const enemies = activePlayers.filter((p) => !p.isDead && (!ownTribeId || p.tribeId !== ownTribeId));

    let bestFallback: { x: number; y: number; nearestEnemyDist: number } | null = null;
    for (let attempt = 0; attempt < 48; attempt++) {
      const cx = Math.round(mainOrigin + margin + Math.random() * span);
      const cy = Math.round(mainOrigin + margin + Math.random() * span);
      if (isArch && getNormalizedIslandRadialRatio(ARCHIPELAGO_ISLANDS[0], cx, cy) > 0.94) continue;
      if (this.overlapsWaterOrMud(cx, cy, CONFIG.PLAYER_RADIUS + 42)) continue;
      if (this.overlapsAnySolid(cx, cy, CONFIG.PLAYER_RADIUS + 34)) continue;

      let nearestEnemyDist = Infinity;
      for (let i = 0; i < enemies.length; i++) {
        const d = Math.hypot(cx - enemies[i].x, cy - enemies[i].y);
        if (d < nearestEnemyDist) nearestEnemyDist = d;
      }
      if (nearestEnemyDist >= minEnemyDist) return this.resolvePlayerPosition(cx, cy);
      if (!bestFallback || nearestEnemyDist > bestFallback.nearestEnemyDist) {
        bestFallback = { x: cx, y: cy, nearestEnemyDist };
      }
    }
    if (bestFallback) return this.resolvePlayerPosition(bestFallback.x, bestFallback.y);
    return this.getSafeSpawnPosition(Math.floor(Math.random() * 500));
  }
}
