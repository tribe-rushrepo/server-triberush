import type { AnimalKind, WorldAnimalEntity } from '../../models/types.js';
import type { SeededWorld } from '../SeededWorld.js';
import {
  ARCHIPELAGO_ISLANDS,
  getIslandPointAt,
  getNormalizedIslandRadialRatio,
  type IslandSpec
} from '../terrain/islandArchipelago.js';
import { ANIMAL_SPECIES } from './animalConfig.js';
import type { CreateAnimalFn } from './animalSpawner.js';
import {
  createRandomizedWildlifeRng,
  isPointBlockedByPlayerBase,
  type WildlifeExclusionZones
} from './wildlifePlacementHelper.js';

/**
 * Randomized Biome Wildlife Spawner across all Archipelago Continents & Islands:
 * - Snow Biome Islands: Polar Bear + Cub pairs, Snow Leopard, 10% Rare Arctic Owl on snowy tree tops,
 *   Arctic Fox, Penguins (on Frozen Lakes AND Snowy Sand with Walrus), Arctic Rabbit, Arctic Tern,
 *   Wolverine (near snowy trees), Reindeer herds, and Walrus (on Snowy Sand with Penguins).
 * - Oak Biome Continents: Crocodiles strictly in Crocodile Lakes (zero ducks),
 *   Ant Colonies (mound + foraging workers), Venomous Cobras (hiding under trees & roaming),
 *   Rabbits, Horses, Peacocks, Tigers, Deer, Night Panthers (hidden until night), and Grizzly Bears.
 */
export function spawnBiomeWildlifeEntities(
  world: SeededWorld,
  createAnimal: CreateAnimalFn,
  exclusionZones?: WildlifeExclusionZones
): void {
  const rng = createRandomizedWildlifeRng(0x28a4f913);
  const now = Date.now();
  const isArch = world.size >= 50000;
  const blocked = (x: number, y: number, pad = 64): boolean =>
    isPointBlockedByPlayerBase(x, y, pad, exclusionZones);

  const sampleIslandTurf = (
    isl: IslandSpec,
    _maxFrac: number
  ): { x: number; y: number } | null => {
    const bb = isl.bbox;
    const bbW = bb.maxX - bb.minX;
    const bbH = bb.maxY - bb.minY;
    const limitRatio = isl.biome === 'snow' ? Math.min(0.86, isl.greenRatio + 0.02) : isl.greenRatio - 0.03;
    for (let tries = 0; tries < 28; tries++) {
      const x = Math.round(bb.minX + rng() * bbW);
      const y = Math.round(bb.minY + rng() * bbH);
      if (getNormalizedIslandRadialRatio(isl, x, y) > limitRatio) continue;
      if (blocked(x, y, 64)) continue;
      if (world.overlapsWaterOrMud(x, y, 42)) continue;
      if (world.overlapsAnySolid(x, y, 36)) continue;
      return { x, y };
    }
    return null;
  };

  const spawnOnTurf = (
    isl: IslandSpec,
    kind: AnimalKind,
    count: number,
    homeRadius: number
  ): WorldAnimalEntity[] => {
    const out: WorldAnimalEntity[] = [];
    for (let i = 0; i < count; i++) {
      const pt = sampleIslandTurf(isl, isl.greenRatio - 0.04);
      if (!pt) continue;
      const ent = createAnimal(kind, pt.x, pt.y, pt.x, pt.y, homeRadius, rng);
      ent.islandId = isl.id;
      if (kind === 'panther') ent.isHiddenByCycle = true; // Night-only!
      if (kind === 'tiger' || kind === 'panther') ent.lionSneakReady = true;
      if (kind === 'bear') ent.bearInsidePlayerIds = new Set();
      if (kind === 'ant_mound') ent.storedFoodItems = [];
      if (kind === 'arctic_tern') {
        ent.isAirborne = true;
        ent.birdPhaseUntil = now + 4000 + Math.floor(rng() * 5000);
      }
      out.push(ent);
    }
    return out;
  };

  // 1. CROCODILES in every designated Crocodile Lake (strictly ZERO Ducks!)
  //    & PENGUINS around every Frozen Lake on Snow Biome islands!
  let totalCrocLakes = 0;
  let totalFrozenLakes = 0;
  for (let i = 0; i < world.lakes.length; i++) {
    if (world.lakes[i].lakeType === 'crocodile') totalCrocLakes++;
    else if (world.lakes[i].lakeType === 'frozen') totalFrozenLakes++;
  }
  const denseCrocMode = totalCrocLakes > 60;
  const denseFrozenMode = totalFrozenLakes > 80;
  for (let i = 0; i < world.lakes.length; i++) {
    const lake = world.lakes[i];
    if (lake.lakeType === 'crocodile') {
      const crocCount = denseCrocMode ? (rng() < 0.5 ? 2 : 3) : (rng() < 0.45 ? 3 : 4);
      for (let c = 0; c < crocCount; c++) {
        const a = (c / crocCount) * Math.PI * 2 + rng() * 0.8;
        const d = lake.outerRadius * (0.28 + rng() * 0.32);
        const sx = Math.round(lake.x + Math.cos(a) * d);
        const sy = Math.round(lake.y + Math.sin(a) * d);
        const croc = createAnimal('crocodile', sx, sy, lake.x, lake.y, lake.outerRadius + 150, rng, {
          waterKind: 'lake',
          waterId: lake.id
        });
        croc.grabCooldownUntil = 0;
      }
    } else if (lake.lakeType === 'frozen') {
      const pengCount = denseFrozenMode ? (rng() < 0.6 ? 2 : 3) : (4 + Math.floor(rng() * 3));
      for (let p = 0; p < pengCount; p++) {
        const a = (p / pengCount) * Math.PI * 2 + rng() * 0.6;
        const d = lake.outerRadius * (0.25 + rng() * 0.68);
        const sx = Math.round(lake.x + Math.cos(a) * d);
        const sy = Math.round(lake.y + Math.sin(a) * d);
        createAnimal('penguin', sx, sy, lake.x, lake.y, lake.outerRadius + 220, rng, {
          waterKind: 'lake',
          waterId: lake.id
        });
      }
    }
  }

  // Group trees by island using unified polygon bbox for Arctic Owl, Wolverine & Cobra under-tree ambushes
  const snowTreesByIsland = new Map<number, typeof world.trees>();
  const oakTreesByIsland = new Map<number, typeof world.trees>();
  for (let i = 0; i < world.trees.length; i++) {
    const t = world.trees[i];
    if (t.isSnow) {
      if (i % 2 !== 0) continue;
      for (let idx = 1; idx < ARCHIPELAGO_ISLANDS.length; idx++) {
        const isl = ARCHIPELAGO_ISLANDS[idx];
        if (isl.biome !== 'snow') continue;
        const bb = isl.bbox;
        if (t.x >= bb.minX && t.x <= bb.maxX && t.y >= bb.minY && t.y <= bb.maxY) {
          let arr = snowTreesByIsland.get(isl.id);
          if (!arr) { arr = []; snowTreesByIsland.set(isl.id, arr); }
          arr.push(t);
          break;
        }
      }
    } else if (i % 2 === 0) {
      for (let idx = 0; idx < ARCHIPELAGO_ISLANDS.length; idx++) {
        const isl = ARCHIPELAGO_ISLANDS[idx];
        if (isl.biome !== 'oak') continue;
        const bb = isl.bbox;
        if (t.x >= bb.minX && t.x <= bb.maxX && t.y >= bb.minY && t.y <= bb.maxY) {
          let arr = oakTreesByIsland.get(isl.id);
          if (!arr) { arr = []; oakTreesByIsland.set(isl.id, arr); }
          arr.push(t);
          break;
        }
      }
    }
  }

  const islandsToPopulate = isArch ? ARCHIPELAGO_ISLANDS : [ARCHIPELAGO_ISLANDS[0]];

  for (let idx = 0; idx < islandsToPopulate.length; idx++) {
    const isl = islandsToPopulate[idx];
    const scale = isArch ? Math.min(4.2, Math.max(0.7, isl.areaPxSq / (Math.PI * 14000 * 14000))) : 0.6;

    if (isl.biome === 'snow') {
      // ---- ALL 10 SNOW BIOME SPECIES (densely populated across every Snow Biome island!) ----
      // 1. Polar Bear + Small Polar Bear Cub pairs
      const bearPairs = Math.max(8, Math.round(11 * scale));
      for (let p = 0; p < bearPairs; p++) {
        const pt = sampleIslandTurf(isl, isl.greenRatio);
        if (!pt) continue;
        const adult = createAnimal('polar_bear', pt.x, pt.y, pt.x, pt.y, 1450, rng);
        adult.islandId = isl.id;
        const cub = createAnimal('polar_bear_cub', pt.x + 48, pt.y + 22, pt.x, pt.y, 1450, rng);
        cub.islandId = isl.id;
        cub.parentAnimalId = adult.id;
      }

      // 2. Snow Leopard (neutral unless provoked)
      spawnOnTurf(isl, 'snow_leopard', Math.max(7, Math.round(10 * scale)), 1500);

      // 3. Arctic Owl: 10% RARITY SPAWN hanging on top of Snowy Trees!
      const snowTrees = snowTreesByIsland.get(isl.id) || [];
      const owlCandidates = Math.min(60, Math.max(15, Math.floor(snowTrees.length / 45)));
      let owlsSpawned = 0;
      for (let c = 0; c < owlCandidates && owlsSpawned < 8; c++) {
        if (rng() >= 0.1) continue; // Strict 10% rarity roll!
        const tree = snowTrees[Math.floor(rng() * snowTrees.length)];
        if (!tree || blocked(tree.x, tree.y, 48)) continue;
        const owl = createAnimal('arctic_owl', tree.x, tree.y, tree.x, tree.y, 900, rng);
        owl.islandId = isl.id;
        owl.perchTreeId = tree.id;
        owl.isAirborne = true; // Renders ON TOP of tree canopy!
        owl.birdPhaseUntil = now + 8000 + Math.floor(rng() * 8000);
        owlsSpawned++;
      }

      // 4. Arctic Fox, Arctic Rabbit, Arctic Tern, Wolverine, Reindeer
      spawnOnTurf(isl, 'arctic_fox', Math.max(12, Math.round(16 * scale)), 1350);
      spawnOnTurf(isl, 'arctic_rabbit', Math.max(18, Math.round(24 * scale)), 1100);
      spawnOnTurf(isl, 'arctic_tern', Math.max(10, Math.round(14 * scale)), 1900);
      spawnOnTurf(isl, 'wolverine', Math.max(8, Math.round(11 * scale)), 1450);
      spawnOnTurf(isl, 'reindeer', Math.max(14, Math.round(20 * scale)), 1750);

      // 5. Walrus & Penguins spawning together on Snowy Sand beaches!
      const beachPairs = Math.max(8, Math.round(12 * scale));
      for (let b = 0; b < beachPairs; b++) {
        const ang = (b / beachPairs) * Math.PI * 2 + rng() * 0.55;
        const shoreRatio = isl.greenRatio + (1.0 - isl.greenRatio) * (0.28 + rng() * 0.52);
        const pt = getIslandPointAt(isl, ang, shoreRatio);
        if (blocked(pt.x, pt.y, 64)) continue;
        if (world.overlapsAnySolid(pt.x, pt.y, ANIMAL_SPECIES.walrus.radius + 14)) continue;
        const walrus = createAnimal('walrus', pt.x, pt.y, pt.x, pt.y, 720, rng);
        walrus.islandId = isl.id;
        // Spawn 2 Penguins right beside each Walrus rookery on snowy sand!
        for (let pg = 0; pg < 2; pg++) {
          const px = pt.x + Math.round((rng() - 0.5) * 140);
          const py = pt.y + Math.round((rng() - 0.5) * 140);
          const peng = createAnimal('penguin', px, py, pt.x, pt.y, 800, rng);
          peng.islandId = isl.id;
        }
      }
    } else {
      // ---- ALL OAK BIOME SPECIES (True continent-scale density across Hearthland, outer continents & islands!) ----
      const isMain = isl.id === 0;
      const oakScale = isArch ? Math.min(16, Math.max(1.0, isl.areaPxSq / 900_000_000)) : 0.65;

      // Ant Colonies (mound + 2 ambient roaming foraging ants per mound)
      const mounds = spawnOnTurf(isl, 'ant_mound', Math.max(4, Math.round(4.5 * oakScale)), 40);
      for (let m = 0; m < mounds.length; m++) {
        const mound = mounds[m];
        for (let w = 0; w < 2; w++) {
          const a = rng() * Math.PI * 2;
          const worker = createAnimal(
            'ant_swarm',
            mound.x + Math.round(Math.cos(a) * 44),
            mound.y + Math.round(Math.sin(a) * 44),
            mound.x,
            mound.y,
            340,
            rng
          );
          worker.islandId = isl.id;
          worker.antColonyId = mound.id;
        }
      }

      // Venomous Cobra Snakes (55% hiding directly under trees, 45% roaming everywhere)
      const oakTrees = oakTreesByIsland.get(isl.id) || [];
      const cobraTarget = Math.max(6, Math.round(8.5 * oakScale));
      const treeCobras = Math.min(oakTrees.length, Math.ceil(cobraTarget * 0.55));
      for (let c = 0; c < treeCobras; c++) {
        const tree = oakTrees[Math.floor(rng() * oakTrees.length)];
        const sx = tree.x + Math.round((rng() - 0.5) * 52);
        const sy = tree.y + Math.round((rng() - 0.5) * 52);
        if (blocked(sx, sy, 64)) continue;
        const cobra = createAnimal('cobra', sx, sy, tree.x, tree.y, 520, rng);
        cobra.islandId = isl.id;
        cobra.perchTreeId = tree.id;
      }
      spawnOnTurf(isl, 'cobra', Math.max(2, cobraTarget - treeCobras), 1000);

      // Rabbit, Horse, Peacock, Tiger, Deer, Night Panther, Grizzly Bear
      spawnOnTurf(isl, 'rabbit', Math.max(6, Math.round(7.0 * oakScale)), 950);
      spawnOnTurf(isl, 'horse', Math.max(4, Math.round(5.0 * oakScale)), 1500);
      spawnOnTurf(isl, 'peacock', Math.max(4, Math.round(4.5 * oakScale)), 1100);
      spawnOnTurf(isl, 'tiger', Math.max(4, Math.round(5.0 * oakScale)), 1550);
      spawnOnTurf(isl, 'deer', Math.max(5, Math.round(6.5 * oakScale)), 1450);
      spawnOnTurf(isl, 'panther', Math.max(4, Math.round(5.0 * oakScale)), 1550);
      spawnOnTurf(isl, 'bear', Math.max(4, Math.round(6.5 * oakScale)), 1100);

      // Guarantee lively Oak wildlife & predators in outer rings around Spawn on Colossal Hearthland
      if (isMain) {
        const spawnX = isArch ? 260000 : world.size * 0.5;
        const spawnY = isArch ? 260000 : world.size * 0.5;
        const starterOakRoster: ReadonlyArray<readonly [AnimalKind, number, number, number]> = [
          ['rabbit', 3, 720, 1400],
          ['deer', 3, 820, 1650],
          ['horse', 2, 860, 1800],
          ['peacock', 2, 860, 1700],
          ['ant_mound', 2, 920, 1800],
          ['cobra', 3, 980, 2100],
          ['bear', 2, 1180, 2350],
          ['tiger', 2, 1280, 2450],
          ['panther', 2, 1250, 2450]
        ];
        for (const [kind, cnt, minR, maxR] of starterOakRoster) {
          for (let n = 0; n < cnt; n++) {
            for (let tries = 0; tries < 18; tries++) {
              const ang = rng() * Math.PI * 2;
              const dist = minR + rng() * (maxR - minR);
              const px = Math.round(spawnX + Math.cos(ang) * dist);
              const py = Math.round(spawnY + Math.sin(ang) * dist);
              if (blocked(px, py, 64) || world.overlapsWaterOrMud(px, py, 42) || world.overlapsAnySolid(px, py, 36)) continue;
              const ent = createAnimal(kind, px, py, px, py, kind === 'ant_mound' ? 40 : 1250, rng);
              ent.islandId = isl.id;
              if (kind === 'panther') ent.isHiddenByCycle = true;
              if (kind === 'tiger' || kind === 'panther') ent.lionSneakReady = true;
              if (kind === 'bear') ent.bearInsidePlayerIds = new Set();
              if (kind === 'ant_mound') {
                ent.storedFoodItems = [];
                for (let w = 0; w < 2; w++) {
                  const wa = rng() * Math.PI * 2;
                  const worker = createAnimal('ant_swarm', px + Math.round(Math.cos(wa) * 44), py + Math.round(Math.sin(wa) * 44), px, py, 340, rng);
                  worker.islandId = isl.id;
                  worker.antColonyId = ent.id;
                }
              }
              break;
            }
          }
        }
      }
    }
  }
}
