import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../src/config/index.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

test('restored day and moon snapshots stay weather-free throughout the full day', () => {
  const room = new WorldRoom(71, null, { deferInitialWorldGen: true });
  const meta = room.getPersistenceMeta();
  for (const [tick, phase] of [
    [0, 'DAYTIME'], [CONFIG.DAYTIME_END_TICK - 1, 'DAYTIME'],
    [CONFIG.DAYTIME_END_TICK, 'SUNSET'], [CONFIG.SUNSET_END_TICK, 'NIGHTTIME'],
    [CONFIG.NIGHT_END_TICK, 'SUNRISE'], [CONFIG.DAY_CYCLE_TICKS - 1, 'SUNRISE']
  ] as const) {
    room.setPersistenceMeta({ ...meta, dayNumber: 13, tickAccumulator: tick });
    const expected = { dayNumber: 13, tickInDay: tick, phase, moonPhaseIndex: 4 };
    assert.deepEqual(room.getDayCycleSnapshot(), expected);
    room.setPersistenceMeta(room.getPersistenceMeta());
    assert.deepEqual(room.getDayCycleSnapshot(), expected);
  }
});
