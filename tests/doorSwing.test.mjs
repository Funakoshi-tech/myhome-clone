import test from 'node:test';
import assert from 'node:assert/strict';
import { doorSwing } from '../js/openingModel.js';

const walls = [
  { start: { x: 0, z: 0 }, end: { x: 3640, z: 0 } },
  { start: { x: 3640, z: 0 }, end: { x: 3640, z: 3640 } },
  { start: { x: 3640, z: 3640 }, end: { x: 0, z: 3640 } },
];
const base = { type: 'door', offsetMM: 1820, widthMM: 900, doorFlipV2: true };

test('どの壁でも、どの開き方でも、開き角は 90°', () => {
  for (const wall of walls) {
    for (const flipLR of [false, true]) {
      for (const flipUD of [false, true]) {
        const s = doorSwing(wall, { ...base, flipLR, flipUD });
        assert.ok(Math.abs(Math.abs(s.openAng - s.closedAng) - Math.PI / 2) < 1e-9);
      }
    }
  }
});

test('保存データに残った古い開き角は使わない', () => {
  const s = doorSwing(walls[0], { ...base, flipLR: false, flipUD: false, doorSwingRad: Math.PI });
  assert.equal(s.openAng, Math.PI / 2);
});
