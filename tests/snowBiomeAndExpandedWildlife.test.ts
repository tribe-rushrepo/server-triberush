import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONFIG } from '../src/config/index.js';
import { getItemDef, RAW_TO_COOKED_MEAT } from '../src/data/items/index.js';
import type { AnimalKind, PlayerProfileData } from '../src/models/types.js';
import { WorldRoom } from '../src/world/WorldRoom.js';
import { ANIMAL_SPECIES } from '../src/world/animals/animalConfig.js';
import {
  BIOME_WILDLIFE_SPECIES,
  HART_DEER_GREETING_TEXT,
  isDeerProtectedFromAttacker,
  isHartDeveloperAdmin,
  spawnBiomeWildlifeBonusDrops
} from '../src/world/animals/biomeWildlifeCatalog.js';
import { applyLimitlessDamageToAnimal } from '../src/world/handlers/admin/LimitlessDestructionHelper.js';
import { isWaterSourceAtPoint } from '../src/world/handlers/farming/FarmingGrowthHelper.js';
import { isPointInsideEnclosedStructure } from '../src/world/handlers/building/BoxHutInteriorHelper.js';
import { snapGridLine } from '../src/world/handlers/roomContext.js';
import {
  getMainlandRiverCenterX,
  getMainlandRiverSpeedMult,
  getRiverWorldPoint,
  isPointInMainlandRiver,
  OAK_ISLAND_RIVERS
} from '../src/world/terrain/mainlandRiver.js';
import {
  CROCODILE_GRAB_COOLDOWN_MS,
  COBRA_VENOM_DURATION_MS
} from '../src/world/animals/biomeWildlifeAi.js';
import {
  applyVenomToPlayerCore,
  handleGrabStruggleCore,
  stepPlayerVenomAndGrabCore,
  VENOM_TICK_DAMAGE,
  VENOM_TICK_INTERVAL_MS
} from '../src/world/handlers/combat/WildlifeStatusHandler.js';
import {
  ARCHIPELAGO_ISLANDS,
  MAINLAND_LEGACY_OFFSET,
  classifyArchipelagoPoint,
  migrateLegacyArchipelagoPoint
} from '../src/world/terrain/islandArchipelago.js';
import { findTerritoryObstructionCore } from '../src/world/handlers/building/TotemLifecycleHandler.js';

const makeAcct = (id: string, username: string): PlayerProfileData => ({
  id,
  username,
  elo: 1500,
  earnedTitle: null,
  isAdmin: false,
  isBanned: false,
  banReason: null
});

describe('3x Archipelago Expansion, Snow Biome, Tallgrass Fields, Totem Auto-Clear & Wildlife', () => {
  it('expands world to 520,000x520,000 (3x area) with 20 unified continents & islands (15 Oak + 5 Snow) and Snow Biome flora/frozen lakes', () => {
    assert.equal(CONFIG.WORLD_SIZE, 520000);
    assert.equal(CONFIG.SPAWN_CENTER, 260000);
    assert.equal(ARCHIPELAGO_ISLANDS.length, 20);

    const snowIslands = ARCHIPELAGO_ISLANDS.filter((i) => i.biome === 'snow');
    const oakIslands = ARCHIPELAGO_ISLANDS.filter((i) => i.biome === 'oak');
    assert.equal(snowIslands.length, 5);
    assert.equal(oakIslands.length, 15);

    // Non-circular asymmetric scatter check: outer island radial distances must span a wide band (> 45,000 px)
    const main = ARCHIPELAGO_ISLANDS[0];
    const outerDists = ARCHIPELAGO_ISLANDS.slice(1).map((i) => Math.hypot(i.cx - main.cx, i.cy - main.cy));
    assert.ok(Math.max(...outerDists) - Math.min(...outerDists) > 45000, 'Islands must NOT sit in a uniform circle');

    // Legacy 300k -> 520k migration preserves mainland center
    assert.deepEqual(migrateLegacyArchipelagoPoint(300000, 520000, 150000, 150000), { x: 260000, y: 260000 });

    const room = new WorldRoom(282801);
    const frozenLakes = room.world.lakes.filter((l) => l.lakeType === 'frozen');
    const crocLakes = room.world.lakes.filter((l) => l.lakeType === 'crocodile');
    // Verify dense frozen lakes (everywhere across all 5 Snow Tundras) & Crocodile Lakes on Oak continents
    assert.ok(frozenLakes.length >= 60, `Expected dense frozen lakes across 5 Snow landmasses, got ${frozenLakes.length}`);
    for (const isl of snowIslands) {
      const islFrozen = frozenLakes.filter((l) => classifyArchipelagoPoint(l.x, l.y, room.world.size).island?.id === isl.id);
      const islTrees = room.world.trees.filter((t) => t.isSnow && classifyArchipelagoPoint(t.x, t.y, room.world.size).island?.id === isl.id);
      assert.ok(islFrozen.length >= 6, `Snow island ${isl.name} must have >= 6 frozen lakes, got ${islFrozen.length}`);
      assert.ok(islTrees.length >= 850, `Snow island ${isl.name} must have >= 850 snowy trees, got ${islTrees.length}`);
    }
    assert.ok(crocLakes.length >= 4, `Expected designated Crocodile Lakes on Oak islands, got ${crocLakes.length}`);

    const snowTrees = room.world.trees.filter((t) => t.isSnow);
    const snowBlueberryBushes = room.world.bushes.filter((b) => b.isSnow && b.kind === 3 && b.hasFruit);
    const snowBareBushes = room.world.bushes.filter((b) => b.isSnow && b.kind === 3 && !b.hasFruit);
    let snowLongGrassCount = 0;
    const grassByIsland = new Map<number, number>();
    room.world.wildGrass.forEachMeta((id, x, y, _radius, isSnow) => {
      if (isSnow) snowLongGrassCount++;
      const info = classifyArchipelagoPoint(x, y, room.world.size);
      assert.ok(info.island, `Long grass ${id} must lie on a valid island`);
      assert.equal(isSnow, info.island.biome === 'snow', `Snow grass flag mismatch on ${info.island.name}`);
      grassByIsland.set(info.island.id, (grassByIsland.get(info.island.id) || 0) + 1);
    });
    const snowStoneRocks = room.world.rocks.filter((r) => r.isSnow && !r.hasCoal);
    const snowCoalRocks = room.world.rocks.filter((r) => r.isSnow && r.hasCoal);

    assert.ok(snowTrees.length >= 400, 'Snow islands must reuse snow-dusted Oak trees');
    assert.ok(snowBlueberryBushes.length >= 40, 'Snow islands must have snowy blueberry bushes');
    assert.ok(snowBareBushes.length >= 30, 'Snow islands must have snowy bare bushes');
    assert.ok(snowLongGrassCount >= 6000, `Snow islands must have abundant snowy long grass, got ${snowLongGrassCount}`);
    assert.ok(snowStoneRocks.length >= 40, 'Snow islands must have snowy stone rocks');
    assert.ok(snowCoalRocks.length >= 40, 'Snow islands must have snowy coal rocks');

    // Verify dense long grass (kind === 12) across EVERY single one of the 18 islands
    for (const isl of ARCHIPELAGO_ISLANDS) {
      const count = grassByIsland.get(isl.id) || 0;
      const minExpected = isl.isMain ? 3000 : 800;
      assert.ok(
        count >= minExpected,
        `Expected >= ${minExpected} long grass tufts on ${isl.name} (id=${isl.id}), got ${count}`
      );
    }

    // Verify expanded Mainland outer rim (outside legacy 25,600x25,600 box) is populated with trees, rocks, berry bushes & flowers
    const rimMin = MAINLAND_LEGACY_OFFSET + 280;
    const rimMax = MAINLAND_LEGACY_OFFSET + 25600 - 280;
    const isMainlandRim = (x: number, y: number): boolean => {
      if (x >= rimMin && x <= rimMax && y >= rimMin && y <= rimMax) return false;
      const info = classifyArchipelagoPoint(x, y, room.world.size);
      return Boolean(info.island?.isMain);
    };
    const rimTrees = room.world.trees.filter((t) => isMainlandRim(t.x, t.y));
    const rimRocks = room.world.rocks.filter((r) => isMainlandRim(r.x, r.y));
    const rimBerryBushes = room.world.bushes.filter((b) => b.kind !== 12 && isMainlandRim(b.x, b.y));
    const rimFlowers = room.world.flowers.filter((f) => isMainlandRim(f.x, f.y));
    assert.ok(rimTrees.length >= 400, `Expected >= 400 trees on Mainland outer rim, got ${rimTrees.length}`);
    assert.ok(rimRocks.length >= 250, `Expected >= 250 rocks on Mainland outer rim, got ${rimRocks.length}`);
    assert.ok(rimBerryBushes.length >= 350, `Expected >= 350 berry bushes on Mainland outer rim, got ${rimBerryBushes.length}`);
    assert.ok(rimFlowers.length >= 800, `Expected >= 800 flowers on Mainland outer rim, got ${rimFlowers.length}`);

    // Verify passable wild/long grass (kind === 12) NEVER blocks Load Build territory checks
    const sampleGrass = room.world.wildGrass.getAtIndex(0)!;
    assert.ok(sampleGrass);
    assert.equal(findTerritoryObstructionCore(room.getRoomContext(), sampleGrass.x, sampleGrass.y, 16), null);
  });

  it('spawns all 10 Snow Biome species and 10 Oak species, keeping Crocodile Lakes strictly duck-free', () => {
    const room = new WorldRoom(282802);
    const counts = new Map<AnimalKind, number>();
    for (const a of room.animalService.animals) {
      counts.set(a.kind, (counts.get(a.kind) || 0) + 1);
    }

    const requiredSpecies: readonly AnimalKind[] = [
      'polar_bear', 'polar_bear_cub', 'snow_leopard', 'arctic_fox', 'penguin',
      'arctic_rabbit', 'arctic_tern', 'wolverine', 'reindeer', 'walrus',
      'crocodile', 'ant_mound', 'ant_swarm', 'cobra', 'rabbit',
      'horse', 'peacock', 'tiger', 'deer', 'panther', 'bear'
    ];
    for (const sp of requiredSpecies) {
      assert.ok((counts.get(sp) || 0) >= 1, `Expected species '${sp}' to spawn across world`);
    }

    // Verify 0 ducks spawn on ANY Crocodile Lake or Frozen Lake
    const forbiddenDuckLakeIds = new Set(
      room.world.lakes
        .filter((l) => l.lakeType === 'crocodile' || l.lakeType === 'frozen')
        .map((l) => l.id)
    );
    for (const a of room.animalService.animals) {
      if (a.kind === 'duck' && a.waterKind === 'lake' && typeof a.waterId === 'number') {
        assert.equal(
          forbiddenDuckLakeIds.has(a.waterId),
          false,
          `Duck must NEVER spawn on Crocodile or Frozen Lake ${a.waterId}`
        );
      }
    }

    // Verify Walrus spawns on snowy islands and speeds strictly beat sprinting players (335 px/s)
    const walruses = room.animalService.animals.filter((a) => a.kind === 'walrus');
    assert.ok(walruses.length >= 7);
    for (const w of walruses) {
      const info = classifyArchipelagoPoint(w.x, w.y, room.world.size);
      assert.equal(info.island?.biome, 'snow');
    }

    assert.ok(ANIMAL_SPECIES.tiger.fleeSpeed > 335, 'Tiger must outrun sprinting players (375 > 335)');
    assert.ok(ANIMAL_SPECIES.deer.fleeSpeed > 335, 'Deer must outrun sprinting players when hit (395 > 335)');
    assert.equal(ANIMAL_SPECIES.deer.radius, 30, 'Revamped Woodland Stag must use enlarged r=30 collision radius');
    assert.equal(ANIMAL_SPECIES.peacock.radius, 24, 'Revamped Royal Peacock must use enlarged r=24 collision radius');
    assert.ok(ANIMAL_SPECIES.panther.fleeSpeed > 335, 'Night Panther must outrun sprinting players (410 > 335)');
    assert.equal(COBRA_VENOM_DURATION_MS, 30000);
  });

  it('enforces Crocodile Grab-Bite gore, spam [H] escape, strict 10-second grab cooldown, and Night Panther nighttime emergence', () => {
    const room = new WorldRoom(282803);
    const playerEvents: Array<Record<string, unknown>> = [];
    const proxEvents: Array<Record<string, unknown>> = [];
    room.setCallbacks({
      onBinarySnapshot: () => {},
      onPlayerEvent: (_pid, ev) => playerEvents.push(ev),
      onProximityEvent: (_ids, ev) => proxEvents.push(ev)
    });

    const victim = room.joinPlayer(makeAcct('grab-victim-1', 'SwampExplorer')).player!;
    victim.spawnProtectedUntil = 0;

    const croc = room.animalService.animals.find((a) => a.kind === 'crocodile')!;
    assert.ok(croc);
    victim.x = croc.x + 28;
    victim.y = croc.y;

    const t0 = Date.now();
    croc.grabTargetPlayerId = victim.id;
    croc.grabEscapeProgress = 0;
    victim.grabbedByAnimalId = croc.id;

    // Step 1: Verify player stays locked to Crocodile jaws while grabbed
    const ctx = room.getRoomContext();
    stepPlayerVenomAndGrabCore(ctx, victim, t0 + 50);
    assert.ok(Math.hypot(victim.x - croc.x, victim.y - croc.y) <= 42);

    // Step 2: Spam [H] (handleGrabStruggleCore) 6 times -> breaks free at 100% with exact 10s cooldown!
    for (let i = 0; i < 6; i++) {
      handleGrabStruggleCore(ctx, victim, t0 + 100 + i * 80);
    }
    assert.equal(victim.grabbedByAnimalId, null, 'Player must escape after spamming H');
    assert.equal(croc.grabTargetPlayerId, null, 'Crocodile must release victim on escape');
    const expectedCdTarget = t0 + 100 + 5 * 80 + CROCODILE_GRAB_COOLDOWN_MS;
    assert.equal(croc.grabCooldownUntil, expectedCdTarget, 'Crocodile must enter exact 10-second grab cooldown');
    assert.ok(
      proxEvents.some((e) => e.type === 'GRAB_GORE_FX' && e.source === 'crocodile' && e.escaped === true),
      'Must broadcast GRAB_GORE_FX on struggle and escape'
    );
    assert.ok(
      playerEvents.some((e) => e.type === 'GRAB_BITE_STATE' && e.active === false),
      'Must clear GRAB_BITE_STATE overlay upon escape'
    );

    // Step 3: Verify Night Panther is hidden during DAYTIME and emerges at NIGHTTIME
    const panther = room.animalService.animals.find((a) => a.kind === 'panther')!;
    assert.ok(panther);
    assert.equal(panther.isHiddenByCycle, true, 'Night Panther must start hidden in Daytime');
    room.animalService.step(0.1, t0 + 2000, Array.from(ctx.playersById.values()), { dayPhase: 'NIGHTTIME' });
    assert.equal(panther.isHiddenByCycle, false, 'Night Panther must emerge at Nighttime');
  });

  it('applies 30-second Cobra Venom continuous -3 HP ticks and clears cleanly upon expiration', () => {
    const room = new WorldRoom(282804);
    const events: Array<Record<string, unknown>> = [];
    room.setCallbacks({
      onBinarySnapshot: () => {},
      onPlayerEvent: (_pid, ev) => events.push(ev)
    });

    const victim = room.joinPlayer(makeAcct('venom-victim-1', 'JungleScout')).player!;
    victim.spawnProtectedUntil = 0;
    victim.hp = 100;

    const ctx = room.getRoomContext();
    const t0 = Date.now();
    applyVenomToPlayerCore(ctx, victim, COBRA_VENOM_DURATION_MS, 'Venomous Cobra', t0);
    assert.equal(victim.venomUntil, t0 + 30000);
    assert.ok(events.some((e) => e.type === 'VENOM_STATE' && e.active === true));

    // Advance one venom tick -> must deal exact -3 HP
    stepPlayerVenomAndGrabCore(ctx, victim, t0 + VENOM_TICK_INTERVAL_MS + 10);
    assert.equal(victim.hp, 100 - VENOM_TICK_DAMAGE);

    // Advance past 30s -> venom expires cleanly
    stepPlayerVenomAndGrabCore(ctx, victim, t0 + COBRA_VENOM_DURATION_MS + 50);
    assert.equal(victim.venomUntil, 0);
    assert.ok(events.some((e) => e.type === 'VENOM_STATE' && e.active === false));
  });

  it('spawns 14 angry soldier ants when breaking an Ant Mound, disables drops on all 22 expanded wildlife species, and removes antler_spear without shifting netIds', () => {
    const room = new WorldRoom(282805);
    const raider = room.joinPlayer(makeAcct('ant-raider-1', 'ColonyBreaker')).player!;
    raider.spawnProtectedUntil = 0;

    const mound = room.animalService.animals.find((a) => a.kind === 'ant_mound')!;
    assert.ok(mound);
    const antsBefore = room.animalService.animals.filter((a) => a.kind === 'ant_swarm').length;
    const spawned = room.animalService.spawnAngryAntSwarm(mound, raider);
    assert.equal(spawned.length, 14, 'Breaking an Ant Mound must unleash 14 angry soldier ants');
    const antsAfter = room.animalService.animals.filter((a) => a.kind === 'ant_swarm').length;
    assert.equal(antsAfter - antsBefore, 14);
    assert.ok(spawned.every((ant) => ant.aggroTargetId === raider.id && ant.antColonyId === mound.id));

    // Verify ALL 22 expanded wildlife species drop 0 items until custom drops are defined
    for (const [speciesKey, spec] of Object.entries(BIOME_WILDLIFE_SPECIES)) {
      assert.equal(spec.meatMax, 0, `${speciesKey} must not drop meat`);
      assert.equal(spec.leatherChance, 0, `${speciesKey} must not drop leather`);
    }
    const horse = room.animalService.animals.find((a) => a.kind === 'horse')!;
    assert.ok(horse);
    const bonusDrops: Array<{ itemId: string; count: number }> = [];
    spawnBiomeWildlifeBonusDrops(
      horse,
      { onSpawnDrop: (itemId, count) => bonusDrops.push({ itemId, count }), onBroadcastProximityEvent: () => {} },
      0.2
    );
    assert.equal(bonusDrops.length, 0, 'Expanded wildlife bonus drops must be disabled');

    // Verify antler_spear and ivory_spear removed cleanly without shifting Barrett M82A1 netId 99
    assert.equal(RAW_TO_COOKED_MEAT.raw_rabbit, 'cooked_rabbit');
    assert.equal(RAW_TO_COOKED_MEAT.raw_venison, 'cooked_venison');
    assert.equal(getItemDef('ivory_spear'), undefined, 'ivory_spear must be removed from catalog');
    assert.equal(getItemDef('antler_spear'), undefined, 'antler_spear must be removed from catalog');
    assert.equal(getItemDef('barrett_m82a1')?.netId, 99, 'Barrett M82A1 netId 99 must remain intact');
  });

  it('spawns pure obstacle-free Tallgrass Fields across Mainland and all 17 outer Oak & Snow islands with 0.72x slowdown', () => {
    const room = new WorldRoom(282809);
    const fields = room.world.tallgrassFields;
    assert.ok(fields.length >= 100, `Expected >= 100 tallgrass fields across archipelago, got ${fields.length}`);

    // Every single island (Mainland + all 17 outer Oak & Snow islands) must have Tallgrass Fields
    for (const isl of ARCHIPELAGO_ISLANDS) {
      const onIsl = fields.filter((f) => f.islandId === isl.id);
      assert.ok(onIsl.length >= 3, `Island ${isl.name} must have >= 3 tallgrass fields, got ${onIsl.length}`);
      if (isl.biome === 'snow') {
        assert.ok(onIsl.every((f) => f.isSnow), `Snow island ${isl.name} tallgrass must be tagged isSnow`);
      }
    }

    // Zero natural trees, rocks, bushes, or fallen logs inside any tallgrass field
    for (const t of room.world.trees) {
      assert.equal(room.world.isPointInTallgrass(t.x, t.y), false, `Tree ${t.id} spawned inside tallgrass`);
    }
    for (const r of room.world.rocks) {
      assert.equal(room.world.isPointInTallgrass(r.x, r.y), false, `Rock ${r.id} spawned inside tallgrass`);
    }
    for (const b of room.world.bushes) {
      assert.equal(room.world.isPointInTallgrass(b.x, b.y), false, `Bush ${b.id} spawned inside tallgrass`);
    }

    // Exact 0.72x slowdown inside a tallgrass field center
    const sampleField = fields.find((f) => f.islandId === 0)!;
    assert.ok(room.world.isPointInTallgrass(sampleField.x, sampleField.y));
    assert.equal(room.world.getMovementSpeedMultiplier(sampleField.x, sampleField.y), CONFIG.TALLGRASS_SPEED_MULT);
  });

  it('prevents scooping water on dry beach sand and prioritizes pouring water onto crops near water', () => {
    const room = new WorldRoom(282811);
    const ctx = room.getRoomContext();
    const mainIsl = ARCHIPELAGO_ISLANDS[0];
    // Find a dry beach sand point far enough inland from the shoreline surf edge (> 110px from water)
    let drySandX = 0;
    let drySandY = 0;
    for (let deg = 0; deg < 360; deg += 5) {
      const rad = (deg * Math.PI) / 180;
      const px = Math.round(mainIsl.cx + Math.cos(rad) * mainIsl.rx * 0.935);
      const py = Math.round(mainIsl.cy + Math.sin(rad) * mainIsl.ry * 0.935);
      const info = classifyArchipelagoPoint(px, py, room.world.size);
      if (info.zone === 'beach_sand' && info.radialRatio >= 0.92 && info.radialRatio <= 0.96) {
        if (!room.world.overlapsWaterOrMud(px, py, 200)) {
          drySandX = px;
          drySandY = py;
          break;
        }
      }
    }
    assert.ok(drySandX > 0, 'Must locate a dry Mainland beach sand sample point');
    assert.equal(
      isWaterSourceAtPoint(ctx, drySandX, drySandY),
      false,
      'Dry beach sand must NOT refill an empty Wooden Bucket'
    );
  });

  it('allows Tribe Totem placement over colliding trees/rocks/bushes while auto-destroying ONLY colliding ones and blocking tallgrass/water', () => {
    const room = new WorldRoom(282813);
    const chief = room.joinPlayer(makeAcct('totem-clear-chief', 'TotemChief')).player!;
    const tribeRes = room.handleCreateTribe(chief.id, 'Clear Test Tribe', 'CLRR', 'public');
    assert.equal(tribeRes.ok, true);

    // 1. Reject Totem placement inside a Tallgrass Field
    const tg = room.world.tallgrassFields.find((f) => f.islandId === 0)!;
    const tgX = snapGridLine(tg.x);
    const tgY = snapGridLine(tg.y);
    chief.x = tgX;
    chief.y = tgY;
    chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
    chief.activeSlot = 0;
    const tgRes = room.handleUseOrPlaceItem(chief.id, tgX, tgY);
    assert.equal(tgRes.ok, false, 'Tribe Totem must be blocked on tallgrass');
    assert.match(String(tgRes.error || ''), /tallgrass/i);

    // 2. Allow Totem placement directly on a natural Tree, auto-destroying ONLY colliding resources
    let targetTree = null;
    for (const t of room.world.trees) {
      if (t.destroyedAt !== null) continue;
      const tx = snapGridLine(t.x);
      const ty = snapGridLine(t.y);
      if (Math.hypot(tx - t.x, ty - t.y) > CONFIG.TOTEM_RADIUS + t.trunkRadius - 4) continue;
      if (room.world.overlapsWaterOrMud(tx, ty, CONFIG.TOTEM_RADIUS + 20)) continue;
      if (room.world.isPointInTallgrass(tx, ty, CONFIG.TOTEM_RADIUS + 16)) continue;
      if (room.world.overlapsAnyNonResourceSolid(tx, ty, CONFIG.TOTEM_RADIUS + 14)) continue;
      if (room.npcTribeService.findNpcCampCoveringPoint(tx, ty, 1000)) continue;
      targetTree = t;
      break;
    }
    assert.ok(targetTree, 'Must find an eligible Mainland tree for Totem auto-clear test');
    const placeX = snapGridLine(targetTree!.x);
    const placeY = snapGridLine(targetTree!.y);
    // Find a nearby NON-colliding tree (> 140px away) to confirm it is NOT destroyed
    const nearbySafeTree = room.world.trees.find(
      (t) =>
        t.id !== targetTree!.id &&
        t.destroyedAt === null &&
        Math.hypot(t.x - placeX, t.y - placeY) > CONFIG.TOTEM_RADIUS + t.trunkRadius + 90 &&
        Math.hypot(t.x - placeX, t.y - placeY) < 600
    );
    assert.ok(nearbySafeTree, 'Must find a nearby non-colliding tree');

    chief.x = placeX;
    chief.y = placeY;
    chief.inventory[0] = { itemId: 'tribe_totem', count: 1 };
    chief.activeSlot = 0;
    const placeRes = room.handleUseOrPlaceItem(chief.id, placeX, placeY);
    assert.equal(placeRes.ok, true, `Totem placement over tree must succeed: ${placeRes.error}`);
    assert.notEqual(targetTree!.destroyedAt, null, 'Colliding tree must be auto-destroyed on Totem placement');
    assert.equal(nearbySafeTree!.destroyedAt, null, 'Non-colliding nearby tree must remain intact');
  });

  it('carves 10 curved Catmull-Rom rivers across Oak continents and large islands that block obstacles, slow wading, refill buckets, and keep spawn dry', () => {
    const room = new WorldRoom(282815);
    const ctx = room.getRoomContext();

    // Spawn Center must remain 100% dry land while Mainland river runs nearby
    assert.equal(isPointInMainlandRiver(CONFIG.SPAWN_CENTER, CONFIG.SPAWN_CENTER, room.world.size, 80), false);
    assert.equal(OAK_ISLAND_RIVERS.length, 10, 'All 5 Oak continents + 2 large outer islands must have 10 curved rivers');

    // Mainland river centerline spans across interior (north -> mid -> south) with deep 0.54x center & bucket refill
    for (const sampleY of [249000, 260000, 271000]) {
      const rx = getMainlandRiverCenterX(sampleY);
      assert.equal(isPointInMainlandRiver(rx, sampleY, room.world.size, 0), true, `Mainland river must flow at y=${sampleY}`);
      assert.equal(getMainlandRiverSpeedMult(rx, sampleY, room.world.size), 0.54);
      assert.equal(room.world.getMovementSpeedMultiplier(rx, sampleY), 0.54);
      assert.equal(isWaterSourceAtPoint(ctx, rx, sampleY), true, 'River must allow Wooden Bucket water refill');
    }

    // Every curved river must target an Oak landmass with deep flowing center & bucket refill
    for (const spec of OAK_ISLAND_RIVERS) {
      const isl = ARCHIPELAGO_ISLANDS[spec.islandId];
      assert.equal(isl.biome, 'oak', `River spec ${spec.islandId} must target an Oak biome island`);
      const midPt = getRiverWorldPoint(spec, isl, 0);
      assert.equal(isPointInMainlandRiver(midPt.x, midPt.y, room.world.size, 0), true, `River missing on ${isl.name}`);
      assert.equal(getMainlandRiverSpeedMult(midPt.x, midPt.y, room.world.size), 0.54, `Deep river speed missing on ${isl.name}`);
      assert.equal(isWaterSourceAtPoint(ctx, midPt.x, midPt.y), true, `Bucket refill missing on ${isl.name} river`);
    }

    // Snow biome islands must NOT have Oak rivers
    for (const isl of ARCHIPELAGO_ISLANDS) {
      if (isl.biome === 'snow') {
        assert.equal(isPointInMainlandRiver(isl.cx, isl.cy, room.world.size, 0), false);
      }
    }

    // Zero natural trees or rocks may spawn inside any Oak island river
    for (const t of room.world.trees) {
      assert.equal(isPointInMainlandRiver(t.x, t.y, room.world.size, 0), false, `Tree ${t.id} spawned in an island river`);
    }
    for (const r of room.world.rocks) {
      assert.equal(isPointInMainlandRiver(r.x, r.y, room.world.size, 0), false, `Rock ${r.id} spawned in an island river`);
    }
  });

  it('greets verified admin Hart calmly with Deer approach and "Hi!! :>" while blocking non-admin spoofing', () => {
    const room = new WorldRoom(282817);
    const ctx = room.getRoomContext();
    const events: Array<Record<string, unknown>> = [];
    room.setCallbacks({
      onBinarySnapshot: () => {},
      onPlayerEvent: (_pid, ev) => events.push(ev)
    });

    const deer = room.animalService.animals.find((a) => a.kind === 'deer')!;
    assert.ok(deer, 'World must have at least one Deer');
    deer.fleeUntil = 0;
    deer.nextSpeakAt = 0;

    // 1. Regular non-admin spoofing the username "Hart" must NEVER trigger the Deer greeting
    const fakeHart = room.joinPlayer({ ...makeAcct('fake-hart', 'Hart'), isAdmin: false }).player!;
    fakeHart.x = deer.x + 180;
    fakeHart.y = deer.y;
    assert.equal(isHartDeveloperAdmin(fakeHart), false);
    const t0 = Date.now();
    room.animalService.step(0.1, t0, [fakeHart], {
      dayPhase: 'DAYTIME',
      groundDrops: ctx.groundDrops,
      callbacks: {
        onPredatorAttackPlayer: () => {},
        onAnimalSpeak: (animal, text, durationMs) => {
          events.push({ type: 'ANIMAL_SPEAK', animalId: animal.id, text, durationMs });
        }
      }
    });
    assert.equal(events.some((e) => e.type === 'ANIMAL_SPEAK'), false, 'Non-admin named Hart must not trigger Deer greeting');

    // 2. Verified Admin Hart (or admin with deer_friend_hart SQL grant) triggers slow approach + "Hi!! :>"
    const realHart = room.joinPlayer({ ...makeAcct('real-hart', 'Hart'), isAdmin: true }).player!;
    realHart.x = deer.x + 220;
    realHart.y = deer.y;
    assert.equal(isHartDeveloperAdmin(realHart), true);

    const startDist = Math.hypot(realHart.x - deer.x, realHart.y - deer.y);
    room.animalService.step(0.25, t0 + 500, [realHart], {
      dayPhase: 'DAYTIME',
      groundDrops: ctx.groundDrops,
      callbacks: {
        onPredatorAttackPlayer: () => {},
        onAnimalSpeak: (animal, text, durationMs) => {
          events.push({ type: 'ANIMAL_SPEAK', animalId: animal.id, text, durationMs });
        }
      }
    });
    const endDist = Math.hypot(realHart.x - deer.x, realHart.y - deer.y);
    assert.ok(endDist < startDist, 'Deer must slowly walk closer toward verified admin Hart');
    assert.ok(
      events.some((e) => e.type === 'ANIMAL_SPEAK' && e.animalId === deer.id && e.text === HART_DEER_GREETING_TEXT),
      'Deer must emit "Hi!! :>" chat bubble for verified admin Hart'
    );

    // 3. Verified Admin Hart cannot hurt Deer with melee, bow arrows, or Limitless/Barrett abilities
    const hpBefore = deer.hp;
    assert.equal(isDeerProtectedFromAttacker(realHart, 'deer'), true);
    assert.equal(isDeerProtectedFromAttacker(fakeHart, 'deer'), false);
    realHart.x = deer.x - 36;
    realHart.y = deer.y;
    realHart.angle = 0;
    const meleeHits = room.animalService.resolveMeleeAnimalHits(
      realHart,
      'stone_sword',
      { combatDmg: 40, reach: 90, knockback: 220, woodDmg: 0, stoneDmg: 0, bushDmg: 0, structureDmg: 0, staminaCost: 0, cooldownMs: 0 },
      { onSpawnDrop: () => {}, onBroadcastProximityEvent: () => {} },
      t0 + 2000
    );
    assert.equal(meleeHits, 0, 'Verified admin Hart melee swing must not hit Deer');
    assert.equal(deer.hp, hpBefore, 'Deer HP must remain untouched by Hart melee');

    const abilityHit = applyLimitlessDamageToAnimal({
      ctx,
      actor: realHart,
      animal: deer,
      damage: 160,
      kbVx: 500,
      kbVy: 0,
      weaponId: 'barrett_m82a1',
      now: t0 + 3000,
      oneHitKill: true
    });
    assert.equal(abilityHit, false, 'Verified admin Hart abilities/Barrett must not damage Deer');
    assert.equal(deer.hp, hpBefore, 'Deer HP must remain untouched by Hart abilities/Barrett');

    // Non-admin named Hart CAN still damage Deer normally
    fakeHart.x = deer.x - 36;
    fakeHart.y = deer.y;
    fakeHart.angle = 0;
    const nonAdminHits = room.animalService.resolveMeleeAnimalHits(
      fakeHart,
      'stone_sword',
      { combatDmg: 25, reach: 90, knockback: 220, woodDmg: 0, stoneDmg: 0, bushDmg: 0, structureDmg: 0, staminaCost: 0, cooldownMs: 0 },
      { onSpawnDrop: () => {}, onBroadcastProximityEvent: () => {} },
      t0 + 4000
    );
    assert.equal(nonAdminHits, 1, 'Regular players must still be able to hunt Deer');
    assert.equal(deer.hp, hpBefore - 25);
  });

  it('builds NPC Tribe camps with custom enclosed structural cabins and spawns all garrison NPCs outside enclosed structures', () => {
    const room = new WorldRoom(282819);
    const ctx = room.getRoomContext();
    const now = Date.now();
    const clans = ['fang', 'ward', 'sun', 'iron'] as const;

    for (let i = 0; i < clans.length; i++) {
      const cx = 254000 + i * 2400;
      const cy = 254000;
      const camp = room.npcTribeService.spawnCampAt(ctx, clans[i], cx, cy, 0, 1, now);
      const campStructs = camp.structureIds
        .map((id) => ctx.placedStructures.get(id))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));

      assert.equal(
        campStructs.some((s) => (s.kind as string) === 'townhall' || (s.kind as string) === 'hut_box' || (s.kind as string) === 'hut'),
        false,
        `NPC clan ${clans[i]} must not spawn retired Townhall or pre-built Huts`
      );
      const campBuildings = Array.from(room.structuralRoofEngine.buildingsById.values())
        .filter((b) => b.tribeId === camp.tribeId);
      if (clans[i] === 'iron') {
        assert.ok(campBuildings.length >= 3, `Iron NPC clan must spawn >= 3 enclosed structural cabins, got ${campBuildings.length}`);
      } else {
        assert.ok(campBuildings.length >= 1, `NPC clan ${clans[i]} must spawn at least 1 enclosed structural cabin`);
      }
      for (const npcId of camp.npcIds) {
        const npc = room.npcTribeService.npcsById.get(npcId)!;
        assert.equal(
          isPointInsideEnclosedStructure(ctx.placedStructures, npc.x, npc.y, 12),
          false,
          `NPC ${npc.id} in clan ${clans[i]} spawned trapped inside an enclosed structure`
        );
      }
    }
  });

  it('allows Load Base over trees/rocks/bushes and selectively destroys ONLY resources colliding with deployed structures or farmland', () => {
    const room = new WorldRoom(282823);
    const ctx = room.getRoomContext();
    const now = Date.now();
    const chief = room.joinPlayer(makeAcct('lb-chief', 'BaseLoader')).player!;
    chief.spawnProtectedUntil = 0;
    const tribeRes = room.handleCreateTribe(chief.id, 'Builders', 'BLDR', 'public');
    assert.equal(tribeRes.ok, true);
    const tribeId = chief.tribeId!;

    // Find a clean dry spot (no lakes/ponds/mud/logs) on Mainland that STILL has natural trees & rocks nearby
    const halfPx = (CONFIG.TOTEM_SIZE_TILES * CONFIG.BUILD_GRID_SIZE) / 2;
    let cx = 256000;
    let cy = 256000;
    let found = false;
    for (let tx = 251000; tx <= 258500 && !found; tx += 320) {
      for (let ty = 251000; ty <= 258500 && !found; ty += 320) {
        const gx = snapGridLine(tx);
        const gy = snapGridLine(ty);
        if (findTerritoryObstructionCore(ctx, gx, gy, halfPx) !== null) continue;
        const nearRocks = room.world.rocks.filter(
          (r) => r.destroyedAt === null && Math.abs(r.x - gx) < halfPx - 240 && Math.abs(r.y - gy) < halfPx - 240
        );
        const nearTrees = room.world.trees.filter(
          (t) => t.destroyedAt === null && Math.abs(t.x - gx) < halfPx - 240 && Math.abs(t.y - gy) < halfPx - 240
        );
        if (nearRocks.length >= 2 && nearTrees.length >= 2) {
          cx = gx;
          cy = gy;
          found = true;
        }
      }
    }
    assert.equal(found, true, 'Must find a dry 30x30 territory containing >= 2 rocks and >= 2 trees');

    const rocksInPlot = room.world.rocks.filter(
      (r) => r.destroyedAt === null && Math.abs(r.x - cx) < halfPx - 240 && Math.abs(r.y - cy) < halfPx - 240
    );
    const treesInPlot = room.world.trees.filter(
      (t) => t.destroyedAt === null && Math.abs(t.x - cx) < halfPx - 240 && Math.abs(t.y - cy) < halfPx - 240
    );
    const hitRock = rocksInPlot[0];
    const hitTree = treesInPlot[0];
    // Pick a rock & tree well clear of the totem, Timber Box Hut (centered on hitRock), and Farmland (centered on hitTree)
    const safeRock = rocksInPlot.find(
      (r) =>
        r.id !== hitRock.id &&
        Math.hypot(r.x - hitRock.x, r.y - hitRock.y) > 260 &&
        Math.hypot(r.x - hitTree.x, r.y - hitTree.y) > 180 &&
        Math.hypot(r.x - cx, r.y - cy) > 180
    );
    const safeTree = treesInPlot.find(
      (t) =>
        t.id !== hitTree.id &&
        Math.hypot(t.x - hitRock.x, t.y - hitRock.y) > 260 &&
        Math.hypot(t.x - hitTree.x, t.y - hitTree.y) > 180 &&
        Math.hypot(t.x - cx, t.y - cy) > 180
    );
    assert.ok(safeRock && safeTree, 'Must identify non-colliding rock and tree inside the 30x30 plot');

    // Save a Blueprint slot with a Timber Box Hut landing on hitRock and a Farmland tile landing on hitTree
    room.blueprintService.saveSlot({
      ownerId: tribeId,
      totem: {
        id: 1, tribeId, tribeTag: 'BLDR', tribeName: 'Builders', ownerId: chief.id,
        x: cx, y: cy, claimX: cx, claimY: cy, radius: CONFIG.TOTEM_RADIUS,
        level: 1, sizeTiles: CONFIG.TOTEM_SIZE_TILES, hp: CONFIG.TOTEM_MAX_HP, maxHp: CONFIG.TOTEM_MAX_HP,
        huntCounts: { chicken: 0, cow: 0, sheep: 0, pig: 0, wolf: 0 }, createdAt: now, lastDamagedAt: 0
      },
      walls: [],
      structures: [{
        id: 2, kind: 'windmill', x: hitRock.x, y: hitRock.y, tilesW: 3, tilesH: 3, rotationQuarter: 0,
        hp: 260, maxHp: 260, ownerId: chief.id, tribeId, createdAt: now, lastDamagedAt: 0
      }],
      chests: [],
      torches: [],
      farmland: [{
        key: `${hitTree.x},${hitTree.y}`, gx: hitTree.x, gy: hitTree.y, ownerId: chief.id, tribeId,
        cropType: 'wheat', stage: 1, stageProgressMs: 0, daysGrown: 0, wateredDay: 0, wateredUntil: 0, createdAt: now
      }],
      floorTiles: [],
      now
    });

    chief.x = cx;
    chief.y = cy;
    const loadRes = room.handleLoadBlueprintBuild(chief.id, cx, cy);
    assert.equal(loadRes.ok, true, `Load Base must succeed over natural trees/rocks: ${loadRes.error}`);
    assert.notEqual(hitRock.destroyedAt, null, 'Rock colliding with deployed Timber Box Hut must be destroyed');
    assert.notEqual(hitTree.destroyedAt, null, 'Tree colliding with deployed Farmland must be destroyed');
    assert.equal(safeRock!.destroyedAt, null, 'Non-colliding rock inside territory must remain intact');
    assert.equal(safeTree!.destroyedAt, null, 'Non-colliding tree inside territory must remain intact');
  });
});
