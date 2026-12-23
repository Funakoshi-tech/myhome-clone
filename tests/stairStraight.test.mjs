// 直進階段の既定の大きさと段の数の単体テスト。実行: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import { getStairType, STAIR_TREADS } from '../js/catalog.js';
import { P_MM, snapStairCenter } from '../js/model.js';

test('直進階段の既定の大きさは幅 1P × 奥行 3.5P（縦長）', () => {
  const def = getStairType('straight');
  assert.equal(def.defaultW, P_MM);
  assert.equal(def.defaultD, 3.5 * P_MM);
});

test('蹴上の数は直進 14・L字 14・コの字（上下）13（回り段を含む）', () => {
  assert.equal(STAIR_TREADS.straight + 1, 14);
  assert.equal(STAIR_TREADS.lWinder + 3 + 1, 14);
  assert.equal(STAIR_TREADS.uWinder + 6 + 1, 13);
});

test('階高 2900mm・既定の大きさで、蹴上 230mm 以下・踏面 150mm 以上に収まる', () => {
  const run = (type) => getStairType(type).defaultD;
  const cases = [
    // [種類, 蹴上の数, 直進部の踏面の数, 直進部の長さ]
    ['straight', STAIR_TREADS.straight + 1, STAIR_TREADS.straight, run('straight')],
    ['l_winder', STAIR_TREADS.lWinder + 4, STAIR_TREADS.lWinder, run('l_winder') - P_MM],
    ['l_winder_bottom', STAIR_TREADS.lWinder + 4, STAIR_TREADS.lWinder, run('l_winder_bottom') - P_MM],
    ['u_winder', STAIR_TREADS.uWinder + 7, STAIR_TREADS.uWinder, run('u_winder') - 2 * P_MM],
    ['u_open', 3 * STAIR_TREADS.uOpenLeg + 7, STAIR_TREADS.uOpenLeg, P_MM],
  ];
  for (const [type, risers, treads, length] of cases) {
    assert.ok(2900 / risers <= 230, `${type} 蹴上 ${2900 / risers}`);
    assert.ok(length / treads >= 150, `${type} 踏面 ${length / treads}`);
  }
});

test('3.5P の階段は、どの向きでも外形の角がグリッドに乗るように中心を合わせる', () => {
  for (const rotationDeg of [0, 90, 180, 270]) {
    const stair = { widthMM: P_MM, depthMM: 3.5 * P_MM, rotationDeg };
    const c = snapStairCenter({ x: 1234, z: 2345 }, stair, 2);
    const turned = rotationDeg % 180 !== 0;
    const left = c.x - (turned ? stair.depthMM : stair.widthMM) / 2;
    const top = c.z - (turned ? stair.widthMM : stair.depthMM) / 2;
    assert.equal(Math.abs(left % (P_MM / 2)), 0);
    assert.equal(Math.abs(top % (P_MM / 2)), 0);
  }
});

test('グリッドに合わせて 90° ずつ回しても、辺はグリッドに乗ったまま 1 周で元の位置に戻る', () => {
  const stair = { widthMM: P_MM, depthMM: 3.5 * P_MM, rotationDeg: 0 };
  Object.assign(stair, snapStairCenter({ x: 1234, z: 2345 }, stair, 2));
  const start = { x: stair.x, z: stair.z };
  for (const rotationDeg of [90, 180, 270, 0, 90, 180, 270, 0]) {
    stair.rotationDeg = rotationDeg;
    Object.assign(stair, snapStairCenter(stair, stair, 2));
    const turned = rotationDeg % 180 !== 0;
    const left = stair.x - (turned ? stair.depthMM : stair.widthMM) / 2;
    assert.equal(Math.abs(left % (P_MM / 2)), 0);
  }
  assert.deepEqual({ x: stair.x, z: stair.z }, start);
});
