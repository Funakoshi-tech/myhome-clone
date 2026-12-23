// L字階段（2P × 3P の角が空く形）の外形・出入口・外壁の単体テスト。実行: npm test

import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../js/model.js';
import { getStairType, stairCanMirror, STAIR_TREADS } from '../js/catalog.js';

const P = M.P_MM;
// 回転 270°: 右端から西へ登り、角で南へ曲がる。外形は x 0..2P / z 0..3P
const stair = (extra = {}) => ({ id: 's1', type: 'l_shape', widthMM: 3 * P, depthMM: 2 * P, x: P, z: 1.5 * P, rotationDeg: 270, ...extra });
const round = (seg) => [seg.start, seg.end]
  .map((p) => [Math.round(p.x) + 0, Math.round(p.z) + 0])
  .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

test('既定は 3P × 2P を 270° 回した向きで、踏面は 14・左右反転できる', () => {
  const def = getStairType('l_shape');
  assert.deepEqual([def.defaultW, def.defaultD, def.defaultRotationDeg], [3 * P, 2 * P, 270]);
  assert.equal(STAIR_TREADS.lShape + 2, 14);
  assert.ok(stairCanMirror('l_shape'));
});

test('外形は通路の幅 1P の L 字で、角の内側（右下 1P × 2P）は含まない', () => {
  assert.equal(M.stairOutlinePolygon(stair()).length, 6);
  assert.ok(M.pointOnStair({ x: P / 2, z: 2.5 * P }, stair()), '縦の通路');
  assert.ok(M.pointOnStair({ x: 1.5 * P, z: P / 2 }, stair()), '横の通路');
  assert.ok(!M.pointOnStair({ x: 1.5 * P, z: 2 * P }, stair()), '空いている角');
  assert.ok(M.pointOnStair(M.stairProbePoint(stair()), stair()));
  assert.ok(Math.abs(M.stairFootprintAreaM2(stair()) - M.mm2ToM2(4 * P * P)) < 1e-9);
});

test('登り口は横の通路の右端、出口は縦の通路の下端', () => {
  const [entry, exit] = M.stairOpenEdgeSegments(stair());
  assert.deepEqual(round(entry), [[2 * P, 0], [2 * P, P]]);
  assert.deepEqual(round(exit), [[0, 3 * P], [P, 3 * P]]);
});

test('左右反転しても出入口は通路の端にある', () => {
  for (const seg of M.stairOpenEdgeSegments(stair({ mirror: true }))) {
    assert.ok(Math.abs(Math.hypot(seg.end.x - seg.start.x, seg.end.z - seg.start.z) - P) < 1);
    const mid = { x: (seg.start.x + seg.end.x) / 2, z: (seg.start.z + seg.end.z) / 2 };
    const inward = { x: mid.x + Math.sign(P - mid.x) * 1, z: mid.z + Math.sign(1.5 * P - mid.z) * 1 };
    assert.ok(M.pointOnStair(inward, stair({ mirror: true })), JSON.stringify(mid));
  }
});

test('外壁は空いている角に面した区間には立てない', () => {
  for (const mirror of [false, true]) {
    const s = stair({ mirror });
    const floor = { rooms: [], walls: [], partitions: [], stairs: [s] };
    const c = M.stairFootprintCorners(s);
    for (const { edge, t0, t1 } of M.stairExteriorWallSpans(s, floor)) {
      const a = c[edge];
      const b = c[(edge + 1) % 4];
      const t = (t0 + t1) / 2;
      const mid = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      const inward = { x: mid.x + (s.x - mid.x) * 0.01, z: mid.z + (s.z - mid.z) * 0.01 };
      assert.ok(M.pointOnStair(inward, s), `edge ${edge} ${t0}-${t1}`);
    }
  }
});

test('旧形状の自動間口が残った保存データは、読み込み時に今の出入口へ付け直す', () => {
  const plan = M.createEmptyPlan('t');
  const floor = plan.floors[0];
  // 2P × 2P の旧データ。登り口（下の辺）側の部屋 E
  floor.rooms.push({ id: 'E', type: 'genkan', name: 'E', polygon: M.rectPolygon(0, 2 * P, 2 * P, 3 * P), labelVisible: true });
  floor.stairs = [{ id: 's1', type: 'l_shape', widthMM: 2 * P, depthMM: 2 * P, x: P, z: P, rotationDeg: 0 }];
  M.rebuildFloorWalls(floor, plan);
  M.syncStairWallOpenings(floor, plan);
  const fresh = floor.openings.filter((op) => op.autoStairId);
  assert.equal(fresh.length, 1);
  assert.ok(Math.abs(fresh[0].widthMM - P) < 1);

  // 合っている間口はそのまま
  const kept = M.normalizePlan(structuredClone(plan)).floors[0].openings.filter((op) => op.autoStairId);
  assert.deepEqual(kept.map((op) => op.id), [fresh[0].id]);

  // 旧形状の全幅の間口は付け直す
  const old = structuredClone(plan);
  Object.assign(old.floors[0].openings.find((op) => op.autoStairId), { widthMM: 2 * P - 1, offsetMM: P });
  const after = M.normalizePlan(old).floors[0].openings.filter((op) => op.autoStairId);
  assert.equal(after.length, 1);
  assert.ok(Math.abs(after[0].widthMM - P) < 1);
});
