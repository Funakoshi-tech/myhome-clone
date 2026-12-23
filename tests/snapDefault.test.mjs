import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../js/model.js';

test('新しいプランの既定スナップは 0.5P', () => {
  assert.equal(M.createEmptyPlan().meta.snapDivisions, 2);
});

test('以前の既定のまま保存されたプランは 0.5P になる', () => {
  const old = M.createEmptyPlan();
  old.meta.snapDivisions = 4;
  delete old.meta.snapDefaultRev;
  assert.equal(M.normalizePlan(old).meta.snapDivisions, 2);
});

test('切り替えた 0.25P は読み込み直しても残る', () => {
  const plan = M.createEmptyPlan();
  plan.meta.snapDivisions = 4;
  assert.equal(M.normalizePlan(plan).meta.snapDivisions, 4);
});
