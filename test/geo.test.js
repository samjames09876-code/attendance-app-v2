import test from 'node:test';
import assert from 'node:assert/strict';
import { haversineMeters } from '../geo.js';

test('haversine returns zero for identical points', () => {
  assert.equal(haversineMeters(12.971599, 77.594566, 12.971599, 77.594566), 0);
});

test('haversine measures a known short distance', () => {
  const distance = haversineMeters(12.971599, 77.594566, 12.972599, 77.594566);
  assert.ok(distance > 110 && distance < 112);
});
