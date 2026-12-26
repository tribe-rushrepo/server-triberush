import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef } from '../src/data/items/index.js';
import type { PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { COASTAL_SHOAL_ROCK_ID_BASE } from '../src/world/terrain/coastalShoalRockGen.js';
import {
  ARCHIPELAGO_ISLANDS,
  BEACH_BAND_PX,
  SHALLOW_SEA_PX,
  classifyArchipelagoPoint,
  getIslandSignedDistance
} from '../src/world/terrain/islandArchipelago.js';
import {
  GREAT_LAKE_BASINS,
  OAK_ISLAND_RIVERS,
  getBakedGreatLakeBasins,
  getBakedOakIslandRivers,
  getRiverCurrentVelocity,
  isPointInMainlandRiver,
  isPointInNavigableRiver,
  sampleGreatLakeBasin
} from '../src/world/terrain/mainlandRiver.js';
import {
  computeOpenSeaFactor,
  sampleBoatWaveHydrodynamics
} from '../src/world/terrain/oceanWaveField.js';
import {
  ICE_SPEED_MULT,
  computeSurfaceMovementStep
} from '../src/world/terrain/surfaceMovementPhysics.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(ax, ay, bx, by, cx, cy);
  const d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay);
  const d4 = cross(cx, cy, dx, dy, bx, by);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

describe('Unified Continents, Curved Rivers, Ocean Waves, Heavy Boulders & Slippery Ice', () => {
  it('builds 20 non-self-intersecting unified single-polygon landmasses with dry Spawn and >= 45,000px Snow-Oak polar ocean separation', () => {
    assert.equal(ARCHIPELAGO_ISLANDS.length, 20);

    // Every landmass polygon must be non-self-intersecting and closed with rich coastal detail
    for (const isl of ARCHIPELAGO_ISLANDS) {
      const n = isl.poly.length;
      assert.ok(n >= 24, `${isl.name} polygon must have >= 24 vertices, got ${n}`);
      for (let i = 0; i < n; i++) {
        const [ax, ay] = isl.poly[i];
        const [bx, by] = isl.poly[(i + 1) % n];
        for (let j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue;
          const [cx, cy] = isl.poly[j];
          const [dx, dy] = isl.poly[(j + 1) % n];
          assert.equal(
            segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy),
            false,
            `${isl.name} polygon self-intersects between edges ${i} and ${j}`
          );
        }
      }
    }

    // Spawn (260000, 260000) must sit deep inside dry Colossal Hearthland, far from seawater & rivers
    const spawnInfo = classifyArchipelagoPoint(CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER, CONFIG.WORLD_SIZE);
    assert.equal(spawnInfo.island?.key, 'main');
    assert.equal(spawnInfo.isSeawater, false);
    assert.equal(spawnInfo.isSandy, false);
    assert.ok(spawnInfo.signedDistPx <= -4000, `Spawn should be well inland (<= -4000px), got ${spawnInfo.signedDistPx}`);
    assert.equal(isPointInMainlandRiver(CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER, CONFIG.WORLD_SIZE, 120), false);

    // Uniform pixel beach & shallow-sea band verification on both a colossal continent and a small island
    for (const isl of [ARCHIPELAGO_ISLANDS[0], ARCHIPELAGO_ISLANDS[12]]) {
      const [px, py] = isl.poly[0];
      const [nx, ny] = isl.poly[1];
      const ex = nx - px;
      const ey = ny - py;
      const el = Math.hypot(ex, ey) || 1;
      // Outward normal (probe both sides to pick the positive SDF side)
      let ox = ey / el;
      let oy = -ex / el;
      const mx = (px + nx) * 0.5;
      const my = (py + ny) * 0.5;
      if (getIslandSignedDistance(isl, mx + ox * 120, my + oy * 120) < 0) {
        ox = -ox;
        oy = -oy;
      }
      const beachInfo = classifyArchipelagoPoint(mx - ox * (BEACH_BAND_PX * 0.5), my - oy * (BEACH_BAND_PX * 0.5), CONFIG.WORLD_SIZE);
      const shallowInfo = classifyArchipelagoPoint(mx + ox * (SHALLOW_SEA_PX * 0.5), my + oy * (SHALLOW_SEA_PX * 0.5), CONFIG.WORLD_SIZE);
      assert.equal(beachInfo.isSandy, true, `${isl.name} inner ${BEACH_BAND_PX}px band must be beach sand`);
      assert.equal(shallowInfo.isSeawater, true, `${isl.name} outer ${SHALLOW_SEA_PX}px band must be shallow sea`);
      assert.equal(shallowInfo.blocksFoot, false, `${isl.name} shallow band must stay wadeable`);
    }

    // Wide polar ocean separation (>= 45,000px) between EVERY Snow Tundra and EVERY Oak landmass
    for (const a of ARCHIPELAGO_ISLANDS) {
      if (a.biome !== 'snow') continue;
      for (const b of ARCHIPELAGO_ISLANDS) {
        if (b.biome !== 'oak') continue;
        let minDist = Infinity;
        for (const [x1, y1] of a.poly) {
          for (const [x2, y2] of b.poly) {
            const d = Math.hypot(x1 - x2, y1 - y2);
            if (d < minDist) minDist = d;
          }
        }
        assert.ok(
          minDist >= 45000,
          `Snow ${a.name} <-> Oak ${b.name} separation must be >= 45,000px, got ${Math.round(minDist)}px`
        );
      }
    }
  });

  it('carves 10 genuinely meandering Catmull-Rom rivers linking 17 Massive Inland Great Lakes (zero ocean cutouts) with parabolic current and Boat navigation', () => {
    const baked = getBakedOakIslandRivers();
    const greatLakes = getBakedGreatLakeBasins();
    assert.equal(OAK_ISLAND_RIVERS.length, 10);
    assert.equal(baked.length, 10);
    assert.equal(GREAT_LAKE_BASINS.length, 17);
    assert.equal(greatLakes.length, 17);

    // Every Massive Inland Great Lake must sit strictly inland with zero beach/ocean overlap
    for (const lk of greatLakes) {
      const centerInfo = classifyArchipelagoPoint(lk.spec.cx, lk.spec.cy, CONFIG.WORLD_SIZE);
      assert.equal(centerInfo.island?.id, lk.spec.islandId, `${lk.spec.name} center must lie on its island`);
      assert.equal(centerInfo.isSeawater, false, `${lk.spec.name} must never touch seawater`);
      assert.equal(centerInfo.isSandy, false, `${lk.spec.name} must sit inland clear of beach sand`);
      for (const [px, py] of lk.poly) {
        const ptInfo = classifyArchipelagoPoint(px, py, CONFIG.WORLD_SIZE);
        assert.equal(ptInfo.isSeawater, false, `${lk.spec.name} perimeter must stay strictly inland`);
        assert.equal(ptInfo.isSandy, false, `${lk.spec.name} perimeter must stay clear of ocean beaches`);
      }
      const sample = sampleGreatLakeBasin(lk.spec.cx, lk.spec.cy, CONFIG.WORLD_SIZE, 0);
      assert.ok(sample && sample.isDeep, `${lk.spec.name} center must be deep freshwater`);
    }

    for (const curve of baked) {
      const start = curve.pts[0];
      const end = curve.pts[curve.pts.length - 1];
      const startLk = sampleGreatLakeBasin(start.x, start.y, CONFIG.WORLD_SIZE, 0);
      const endLk = sampleGreatLakeBasin(end.x, end.y, CONFIG.WORLD_SIZE, 0);
      assert.equal(startLk?.lakeId, curve.spec.startLakeId, `River '${curve.spec.name}' must start inside its paired Great Lake`);
      assert.equal(endLk?.lakeId, curve.spec.endLakeId, `River '${curve.spec.name}' must end inside its paired Great Lake`);

      // Zero river points may cut through the ocean beach or sea!
      for (const pt of curve.pts) {
        const ptInfo = classifyArchipelagoPoint(pt.x, pt.y, CONFIG.WORLD_SIZE);
        assert.equal(ptInfo.isSeawater, false, `River '${curve.spec.name}' must never exit into seawater`);
        assert.equal(ptInfo.isSandy, false, `River '${curve.spec.name}' must never cut through ocean beach sand`);
      }

      const chordX = end.x - start.x;
      const chordY = end.y - start.y;
      const chordLen = Math.hypot(chordX, chordY) || 1;
      let maxDev = 0;
      for (const pt of curve.pts) {
        const dev = Math.abs((pt.x - start.x) * chordY - (pt.y - start.y) * chordX) / chordLen;
        if (dev > maxDev) maxDev = dev;
      }
      assert.ok(
        maxDev >= 1200,
        `River '${curve.spec.name}' must meander smoothly (deviation >= 1200px), got ${Math.round(maxDev)}px`
      );
    }

    // Verify parabolic downstream current profile (center > mid > bank) and Boat navigation on BOTH Rivers & Massive Great Lakes
    const room = new WorldRoom(20263001);
    const mainNorthLake = greatLakes[0];
    assert.equal(isPointInNavigableRiver(mainNorthLake.spec.cx, mainNorthLake.spec.cy, CONFIG.WORLD_SIZE), true);
    const placeLakeBoat = room.pirateBoatService.canPlaceBoatAt(
      room.world,
      room.placedBoats.values(),
      mainNorthLake.spec.cx,
      mainNorthLake.spec.cy
    );
    assert.equal(placeLakeBoat.ok, true, placeLakeBoat.error);
    const navCurve = baked.find((c) => c.spec.navigable)!;
    const midSample = navCurve.pts[Math.floor(navCurve.pts.length * 0.5)];
    const perpX = -midSample.ty;
    const perpY = midSample.tx;

    const deepFlow = getRiverCurrentVelocity(midSample.x, midSample.y, CONFIG.WORLD_SIZE);
    const midFlow = getRiverCurrentVelocity(
      midSample.x + perpX * midSample.halfWidth * 0.7,
      midSample.y + perpY * midSample.halfWidth * 0.7,
      CONFIG.WORLD_SIZE
    );
    const bankFlow = getRiverCurrentVelocity(
      midSample.x + perpX * midSample.halfWidth * 0.92,
      midSample.y + perpY * midSample.halfWidth * 0.92,
      CONFIG.WORLD_SIZE
    );
    assert.ok(deepFlow && midFlow && bankFlow, 'River center, mid, and bank must all have downstream current');
    assert.ok(deepFlow.speed > midFlow.speed && midFlow.speed > bankFlow.speed);

    // Wide continental river must allow Boat placement; narrow stream must reject Boat placement
    assert.equal(isPointInNavigableRiver(midSample.x, midSample.y, CONFIG.WORLD_SIZE), true);
    const placeNav = room.pirateBoatService.canPlaceBoatAt(
      room.world,
      room.placedBoats.values(),
      midSample.x,
      midSample.y
    );
    assert.equal(placeNav.ok, true, placeNav.error);

    const narrowCurve = baked.find((c) => !c.spec.navigable)!;
    const narrowMid = narrowCurve.pts[Math.floor(narrowCurve.pts.length * 0.5)];
    assert.equal(isPointInNavigableRiver(narrowMid.x, narrowMid.y, CONFIG.WORLD_SIZE), false);
    const placeNarrow = room.pirateBoatService.canPlaceBoatAt(
      room.world,
      room.placedBoats.values(),
      narrowMid.x,
      narrowMid.y
    );
    assert.equal(placeNarrow.ok, false, 'Narrow island stream should block Boat placement');

    // Wading player standing in deep river with no input is smoothly carried downstream
    const wader = room.joinPlayer(makeAcct('river-wader', 'RiverWader')).player!;
    wader.spawnProtectedUntil = 0;
    wader.x = midSample.x;
    wader.y = midSample.y;
    wader.moveX = 0;
    wader.moveY = 0;
    const startX = wader.x;
    const startY = wader.y;
    for (let i = 0; i < 10; i++) room.stepSimulation(0.05);
    const moveDot = (wader.x - startX) * midSample.tx + (wader.y - startY) * midSample.ty;
    assert.ok(moveDot > 15, `Wading player must drift downstream with river current, got dot=${moveDot.toFixed(1)}`);
  });

  it('models 3-component Gerstner ocean waves, 4-point Boat buoyancy, and renames Pirate Boat to Boat preserving item id and netId stability', () => {
    const boatDef = getItemDef('pirate_boat');
    assert.ok(boatDef);
    assert.equal(boatDef.id, 'pirate_boat');
    assert.equal(boatDef.name, 'Boat');
    assert.equal(getItemDef('barrett_m82a1')?.netId, 99);

    const calmHarbor = computeOpenSeaFactor(600, 260000);
    const openTemperate = computeOpenSeaFactor(9000, 260000);
    const openPolar = computeOpenSeaFactor(9000, 65000);
    assert.ok(calmHarbor < 0.16, `Sheltered harbor waves must stay calm, got ${calmHarbor}`);
    assert.ok(openTemperate >= 0.99, `Open ocean must reach full swell, got ${openTemperate}`);
    assert.ok(openPolar > openTemperate * 1.1, `Polar oceans must roll heavier than temperate seas`);

    let sawPositiveSurge = false;
    let sawNegativeSurge = false;
    for (let t = 0; t < 16; t += 0.35) {
      const h = sampleBoatWaveHydrodynamics(200000, 200000, 0.3, t, 12000, 0);
      assert.ok(Math.abs(h.pitch) <= 1.0 && Math.abs(h.roll) <= 1.0);
      if (h.surgeSpeed > 4) sawPositiveSurge = true;
      if (h.surgeSpeed < -4) sawNegativeSurge = true;
    }
    assert.equal(sawPositiveSurge, true, 'Boat should experience down-swell surfing surge');
    assert.equal(sawNegativeSurge, true, 'Boat should experience head-sea crest climb resistance');
  });

  it('keeps Small rock HP intact while scaling Medium, Large, and Colossal boulders substantially higher', () => {
    const room = new WorldRoom(20263002);
    const expectedStone: Record<string, number> = { S: 52, M: 145, L: 340, XL: 620 };
    const expectedCoal: Record<string, number> = { S: 56, M: 160, L: 380, XL: 680 };

    const seenTiers = new Set<string>();
    for (const r of room.world.rocks) {
      seenTiers.add(`${r.sizeTier}:${r.hasCoal ? 'coal' : 'stone'}`);
      const want = r.hasCoal ? expectedCoal[r.sizeTier] : expectedStone[r.sizeTier];
      assert.equal(
        r.maxHp,
        want,
        `Rock ${r.id} (${r.sizeTier}, coal=${r.hasCoal}) expected maxHp=${want}, got ${r.maxHp}`
      );
    }
    for (const tier of ['S', 'M', 'L', 'XL']) {
      assert.ok(seenTiers.has(`${tier}:stone`), `World must contain ${tier} stone boulders`);
      assert.ok(seenTiers.has(`${tier}:coal`), `World must contain ${tier} coal boulders`);
    }

    // Real solid mineable 2x HiDPI coastal sea-rocks must spawn in shallow Oak sea across all 7 kinds
    const seaRocks = room.world.rocks.filter((r) => r.id >= COASTAL_SHOAL_ROCK_ID_BASE);
    assert.ok(seaRocks.length >= 250, `Expected >= 250 real coastal sea-rocks, got ${seaRocks.length}`);
    const seaKinds = new Set<number>();
    for (const sr of seaRocks) {
      seaKinds.add(sr.kind);
      const info = classifyArchipelagoPoint(sr.x, sr.y, room.world.size);
      assert.equal(info.zone, 'shallow_sea', `Coastal sea-rock ${sr.id} must sit in wadeable shallow_sea, got ${info.zone}`);
      assert.equal(sr.hasCoal, false);
    }
    assert.equal(seaKinds.size, 7, `Coastal sea-rocks must use all 7 real HiDPI rock kinds (0..6), got ${seaKinds.size}`);
  });

  it('applies slippery low-traction momentum, curved drift turns, and smooth coasting on Frozen Lakes', () => {
    // 1. Unit physics check on shared computeSurfaceMovementStep
    const dt = 0.05;
    const baseSpeed = 200;
    let vx = 0;
    let vy = 0;

    // Gradual acceleration on ice
    const firstStep = computeSurfaceMovementStep({
      x: 0,
      y: 0,
      moveX: 1,
      moveY: 0,
      effectiveBaseSpeed: baseSpeed,
      terrainMult: 1,
      onIce: true,
      worldSize: CONFIG.WORLD_SIZE,
      dt,
      prevIceVx: vx,
      prevIceVy: vy
    });
    assert.ok(firstStep.vx > 0 && firstStep.vx < baseSpeed * 0.5, 'Ice acceleration must start slippery, not instant');
    vx = firstStep.iceVx;
    vy = firstStep.iceVy;

    // Build up near top glide speed (1.22x)
    for (let i = 0; i < 40; i++) {
      const s = computeSurfaceMovementStep({
        x: 0,
        y: 0,
        moveX: 1,
        moveY: 0,
        effectiveBaseSpeed: baseSpeed,
        terrainMult: 1,
        onIce: true,
        worldSize: CONFIG.WORLD_SIZE,
        dt,
        prevIceVx: vx,
        prevIceVy: vy
      });
      vx = s.iceVx;
      vy = s.iceVy;
    }
    assert.ok(vx > baseSpeed * 1.15 && vx <= baseSpeed * ICE_SPEED_MULT + 0.5, `Expected glide top speed near 1.22x, got ${vx}`);

    // Sharp 90-degree turn retains forward momentum (curved drift)
    const turnStep = computeSurfaceMovementStep({
      x: 0,
      y: 0,
      moveX: 0,
      moveY: 1,
      effectiveBaseSpeed: baseSpeed,
      terrainMult: 1,
      onIce: true,
      worldSize: CONFIG.WORLD_SIZE,
      dt,
      prevIceVx: vx,
      prevIceVy: vy
    });
    assert.ok(turnStep.vx > baseSpeed * 0.85 && turnStep.vy > 0, 'Turning on ice must drift wide rather than snapping 90 deg');

    // Releasing keys coasts smoothly forward and eventually stops cleanly to 0
    vx = turnStep.iceVx;
    vy = turnStep.iceVy;
    const coast1 = computeSurfaceMovementStep({
      x: 0,
      y: 0,
      moveX: 0,
      moveY: 0,
      effectiveBaseSpeed: baseSpeed,
      terrainMult: 1,
      onIce: true,
      worldSize: CONFIG.WORLD_SIZE,
      dt,
      prevIceVx: vx,
      prevIceVy: vy
    });
    assert.ok(Math.hypot(coast1.vx, coast1.vy) > baseSpeed * 0.7, 'Releasing keys on ice must coast smoothly');
    for (let i = 0; i < 120; i++) {
      const s = computeSurfaceMovementStep({
        x: 0,
        y: 0,
        moveX: 0,
        moveY: 0,
        effectiveBaseSpeed: baseSpeed,
        terrainMult: 1,
        onIce: true,
        worldSize: CONFIG.WORLD_SIZE,
        dt,
        prevIceVx: vx,
        prevIceVy: vy
      });
      vx = s.iceVx;
      vy = s.iceVy;
    }
    assert.equal(vx, 0, 'Ice coasting must settle cleanly to 0 below stop threshold');
    assert.equal(vy, 0);

    // Stepping off ice immediately resets traction with zero lingering slide
    const offIce = computeSurfaceMovementStep({
      x: 0,
      y: 0,
      moveX: 0,
      moveY: 0,
      effectiveBaseSpeed: baseSpeed,
      terrainMult: 1,
      onIce: false,
      worldSize: CONFIG.WORLD_SIZE,
      dt,
      prevIceVx: 220,
      prevIceVy: 80
    });
    assert.equal(offIce.vx, 0);
    assert.equal(offIce.vy, 0);

    // 2. End-to-end WorldRoom test on a real Frozen Lake
    const room = new WorldRoom(20263003);
    const frozenLake = room.world.lakes.find((l) => l.lakeType === 'frozen')!;
    const duckLake = room.world.lakes.find((l) => l.lakeType === 'duck')!;
    assert.ok(frozenLake, 'Snow biomes must have Frozen Lakes');
    assert.equal(room.world.isPointOnFrozenIce(frozenLake.x, frozenLake.y), true);
    if (duckLake) {
      assert.equal(room.world.isPointOnFrozenIce(duckLake.x, duckLake.y), false);
    }

    const skater = room.joinPlayer(makeAcct('ice-skater', 'IceSkater')).player!;
    skater.spawnProtectedUntil = 0;
    skater.x = frozenLake.x - 160;
    skater.y = frozenLake.y;
    skater.moveX = 1;
    skater.moveY = 0;
    for (let i = 0; i < 12; i++) room.stepSimulation(0.05);
    assert.ok((skater.iceVx ?? 0) > 100, `Player moving on Frozen Lake should build ice velocity, got ${skater.iceVx}`);

    // Release WASD -> skater glides further across the ice
    skater.moveX = 0;
    skater.moveY = 0;
    const releaseX = skater.x;
    for (let i = 0; i < 8; i++) room.stepSimulation(0.05);
    assert.ok(skater.x - releaseX > 25, `Player must slide forward after releasing keys on ice, slid ${(skater.x - releaseX).toFixed(1)}px`);
  });

  it('densely populates all 5 Oak continents with Oak + island trees, Oak + island rocks, bushes, flowers, ponds, mushrooms, and NPC Tribe camps', () => {
    const room = new WorldRoom(20263004);
    const oakContinents = ARCHIPELAGO_ISLANDS.filter((i) => i.biome === 'oak' && i.isContinent);
    assert.equal(oakContinents.length, 5);

    const treesById = new Map<number, Set<number>>();
    const treeCounts = new Map<number, number>();
    const rocksById = new Map<number, Set<number>>();
    const rockCounts = new Map<number, number>();
    const bushCounts = new Map<number, number>();
    const flowerCounts = new Map<number, number>();
    const pondCounts = new Map<number, number>();

    for (const isl of oakContinents) {
      treesById.set(isl.id, new Set());
      rocksById.set(isl.id, new Set());
    }

    for (const t of room.world.trees) {
      const id = classifyArchipelagoPoint(t.x, t.y, room.world.size).island?.id;
      if (id !== undefined && treesById.has(id)) {
        treesById.get(id)!.add(t.kind);
        treeCounts.set(id, (treeCounts.get(id) || 0) + 1);
      }
    }
    for (const r of room.world.rocks) {
      const id = classifyArchipelagoPoint(r.x, r.y, room.world.size).island?.id;
      if (id !== undefined && rocksById.has(id)) {
        rocksById.get(id)!.add(r.kind);
        rockCounts.set(id, (rockCounts.get(id) || 0) + 1);
      }
    }
    for (const b of room.world.bushes) {
      const id = classifyArchipelagoPoint(b.x, b.y, room.world.size).island?.id;
      if (id !== undefined && treesById.has(id)) bushCounts.set(id, (bushCounts.get(id) || 0) + 1);
    }
    for (const f of room.world.flowers) {
      const id = classifyArchipelagoPoint(f.x, f.y, room.world.size).island?.id;
      if (id !== undefined && treesById.has(id)) flowerCounts.set(id, (flowerCounts.get(id) || 0) + 1);
    }
    for (const p of room.world.ponds) {
      const id = classifyArchipelagoPoint(p.x, p.y, room.world.size).island?.id;
      if (id !== undefined && treesById.has(id)) pondCounts.set(id, (pondCounts.get(id) || 0) + 1);
    }

    for (const isl of oakContinents) {
      assert.ok((treeCounts.get(isl.id) || 0) >= 2400, `${isl.name} must be densely forested, got ${treeCounts.get(isl.id)}`);
      assert.equal(treesById.get(isl.id)!.size, 10, `${isl.name} must have all 10 tree kinds (Oak 0..4 + Coastal 5..9)`);
      assert.ok((rockCounts.get(isl.id) || 0) >= 900, `${isl.name} must have abundant rocks, got ${rockCounts.get(isl.id)}`);
      assert.equal(rocksById.get(isl.id)!.size, 7, `${isl.name} must have all 7 rock kinds (Oak 0..3 + Coastal 4..6)`);
      assert.ok((bushCounts.get(isl.id) || 0) >= 1200, `${isl.name} must have abundant bushes, got ${bushCounts.get(isl.id)}`);
      assert.ok((flowerCounts.get(isl.id) || 0) >= 1800, `${isl.name} must have abundant wildflowers, got ${flowerCounts.get(isl.id)}`);
      assert.ok((pondCounts.get(isl.id) || 0) >= 12, `${isl.name} must have forest ponds, got ${pondCounts.get(isl.id)}`);
    }

    // Daily NPC Tribe spawns must populate active camps across EVERY Oak continent!
    const spawned = room.npcTribeService.rollDailyNpcTribeSpawns(room.getRoomContext(), 1, Date.now(), CONFIG.NPC_TRIBE_SPAWN_CHANCE);
    assert.ok(spawned.length >= 5, `Expected NPC Tribe camps across Oak continents, got ${spawned.length}`);
    for (const isl of oakContinents) {
      const campsOnCont = spawned.filter((c) => c.islandIndex === isl.id);
      assert.ok(campsOnCont.length >= 1, `Oak continent ${isl.name} must spawn at least 1 NPC Tribe camp`);
    }
  });
});
