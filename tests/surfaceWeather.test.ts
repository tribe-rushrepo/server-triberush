import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../src/config/index.js';
import { getSurfaceWeather } from '../src/world/terrain/surfaceWeather.js';
import { WorldRoom } from '../src/world/WorldRoom.js';

describe('Surface weather', () => {
  it('provides bounded, smooth showers with drying time and dry day boundaries', () => {
    for (const seed of [-1, 0, 20261122]) {
      for (const day of [1, 2, 99]) {
        let wetAfterRain = false;
        let peak = 0;
        let previous = { rain: 0, wetness: 0 };
        for (let tick = 0; tick < CONFIG.DAY_CYCLE_TICKS; tick += 20) {
          const sample = getSurfaceWeather(seed, day, tick);
          for (const key of ['rain', 'wetness'] as const) {
            assert.ok(sample[key] >= 0 && sample[key] <= 1);
            assert.ok(Math.abs(sample[key] - previous[key]) < 0.07);
          }
          peak = Math.max(peak, sample.rain);
          if (!sample.rain && sample.wetness > 0.2) wetAfterRain = true;
          previous = sample;
        }
        assert.ok(peak >= 0.55 && wetAfterRain);
        assert.deepEqual(previous, { rain: 0, wetness: 0 });
      }
    }
  });

  it('reconstructs the same weather on sync and restore without adding persistent fields', () => {
    const room = new WorldRoom(71, null, { deferInitialWorldGen: true });
    const meta = room.getPersistenceMeta();
    let tick = 0;
    while (tick < 12000 && getSurfaceWeather(71, 3, tick).rain === 0) tick += 200;
    room.setPersistenceMeta({ ...meta, dayNumber: 3, tickAccumulator: tick });
    const snapshot = room.getDayCycleSnapshot();
    assert.ok(snapshot.weather && snapshot.weather.rain > 0);
    assert.deepEqual(snapshot.weather, getSurfaceWeather(71, 3, tick));
    assert.deepEqual(snapshot, room.getDayCycleSnapshot());
    assert.equal('weather' in room.getPersistenceMeta(), false);
    room.setPersistenceMeta(meta);
    assert.equal(room.getDayCycleSnapshot().weather?.rain, 0);
  });
});
