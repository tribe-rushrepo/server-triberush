import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANIMAL_CODE_TO_KIND,
  ANIMAL_KIND_TO_CODE,
  type AnimalKind,
  type WorldAnimalEntity
} from '../src/models/types.js';
import {
  createMonomorphicAnimalEntity,
  encodeBinaryAnimalSnapshotBuffer
} from '../src/world/animals/animalConfig.js';
import { decodeBinarySnapshotToJson } from '../src/world/handlers/player/SnapshotHandler.js';

test('ANIMAL_KIND_TO_CODE and ANIMAL_CODE_TO_KIND form a complete contiguous bijection', () => {
  const entries = Object.entries(ANIMAL_KIND_TO_CODE) as Array<[AnimalKind, number]>;
  assert.equal(ANIMAL_CODE_TO_KIND.length, entries.length);
  for (const [kind, code] of entries) {
    assert.equal(ANIMAL_CODE_TO_KIND[code], kind, `Mismatch at code ${code} for ${kind}`);
  }
  assert.equal(ANIMAL_CODE_TO_KIND[ANIMAL_KIND_TO_CODE.cobra], 'cobra');
});

test('decodeBinarySnapshotToJson preserves every wildlife species including cobra without falling back to pig', () => {
  const allKinds = Object.keys(ANIMAL_KIND_TO_CODE) as AnimalKind[];
  const rng = () => 0.5;
  const entities: WorldAnimalEntity[] = allKinds.map((kind, idx) =>
    createMonomorphicAnimalEntity(idx + 1, kind, 1000 + idx * 10, 2000 + idx * 10, 1000, 2000, 400, rng)
  );

  const binaryFrame = encodeBinaryAnimalSnapshotBuffer(entities, 42, Date.now());
  const decoded = decodeBinarySnapshotToJson(binaryFrame) as {
    type: string;
    serverTick: number;
    animals: Array<{ id: number; kind: AnimalKind }>;
  } | null;

  assert.ok(decoded, 'Expected valid JSON_ANIMAL_SNAPSHOT payload');
  assert.equal(decoded.type, 'JSON_ANIMAL_SNAPSHOT');
  assert.equal(decoded.animals.length, allKinds.length);

  for (let i = 0; i < allKinds.length; i++) {
    const expectedKind = allKinds[i];
    const rec = decoded.animals[i];
    assert.equal(rec.id, i + 1);
    assert.equal(
      rec.kind,
      expectedKind,
      `Expected ${expectedKind} (code ${ANIMAL_KIND_TO_CODE[expectedKind]}), got ${rec.kind}`
    );
  }
});
