import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../js/model.js';
import { openingWallFor } from '../js/openingModel.js';

function setup() {
  const plan = M.createEmptyPlan('t');
  const floor = M.getFloor(plan, '1F');
  floor.partitions = [{ id: 'pt1', x: 1000, z: 0, lengthMM: 1820, rotationDeg: 0, thicknessMM: 89 }];
  floor.openings = [{ id: 'op1', type: 'door', wallId: 'pt1', wallEdgeKey: 'part:pt1', offsetMM: 910, widthMM: 800 }];
  return { plan, floor };
}

test('追加壁の建具は、壁を動かしても付いたまま', () => {
  const { floor } = setup();
  floor.partitions[0].x += 5000;
  floor.partitions[0].rotationDeg = 90;
  assert.equal(openingWallFor(floor, floor.openings[0]).id, 'pt1');
});

test('追加壁を消すと建具も消え、縮めると壁の中に収まる', () => {
  const { floor } = setup();
  floor.partitions[0].lengthMM = 600;
  M.fitPartitionOpenings(floor);
  assert.equal(floor.openings[0].widthMM, 600);
  assert.equal(floor.openings[0].offsetMM, 300);
  floor.partitions = [];
  M.fitPartitionOpenings(floor);
  assert.equal(floor.openings.length, 0);
});

test('部屋の壁を消しても追加壁の建具は残る', () => {
  const { floor } = setup();
  M.removeWallEdges(floor, ['0,0|910,0']);
  assert.equal(floor.openings.length, 1);
});

test('描画用の一覧に追加壁とその建具が入る', () => {
  const { floor } = setup();
  const entry = M.wallsAndPartitionsToRender(floor).find((e) => e.wall.id === 'pt1');
  assert.deepEqual(entry.ops.map((o) => o.id), ['op1']);
});

test('階を貼り付けても建具は新しい追加壁に付く', () => {
  const { plan, floor } = setup();
  M.pasteFloorContents(plan, '2F', M.copyFloorContents(floor));
  const to = M.getFloor(plan, '2F');
  assert.notEqual(to.partitions[0].id, 'pt1');
  assert.equal(to.openings[0].wallId, to.partitions[0].id);
  assert.equal(to.openings[0].wallEdgeKey, `part:${to.partitions[0].id}`);
});

test('構造の切り替えで追加壁の厚みも変わる', () => {
  const { plan, floor } = setup();
  plan.meta.constructionMethod = 'post_and_beam';
  M.applyConstructionWallThickness(plan);
  assert.equal(floor.partitions[0].thicknessMM, M.wallThicknessPreset(plan, false));
});

test('長さを変えても建具は同じ場所に残る', () => {
  const { floor } = setup();
  const p = floor.partitions[0];
  const worldX = () => M.partitionEndpoints(p).start.x + floor.openings[0].offsetMM;
  const before = worldX();
  M.setPartitionLength(floor, p, 2730);
  assert.equal(worldX(), before);
});

test('2 部屋の外壁にまたがる追加壁は外壁扱い', () => {
  const { plan, floor } = setup();
  floor.rooms = [0, 910].map((x, i) => ({
    id: `r${i}`, type: 'western', polygon: [{ x, z: 0 }, { x: x + 910, z: 0 }, { x: x + 910, z: 910 }, { x, z: 910 }],
  }));
  M.rebuildFloorWalls(floor, plan);
  floor.partitions[0].x = 910;
  assert.equal(M.isPartitionOnExterior(M.partitionWall(floor, floor.partitions[0]), floor, plan), true);
});

test('追加壁の端を伸縮しても、反対側の端と建具の位置は変わらない', () => {
  const { floor } = setup(); // 長さ 1820（x: 90〜1910）、建具は中央
  const p = floor.partitions[0];
  const doorX = () => M.partitionEndpoints(p).start.x + floor.openings[0].offsetMM;
  M.resizePartitionEnd(floor, p, 'end', 2730);
  assert.equal(M.partitionEndpoints(p).start.x, 90);
  assert.equal(M.partitionEndpoints(p).end.x, 2820);
  assert.equal(doorX(), 1000);
  M.resizePartitionEnd(floor, p, 'start', 3640);
  assert.equal(M.partitionEndpoints(p).end.x, 2820);
  assert.equal(doorX(), 1000);
  // 建具がはみ出る長さには縮まない
  M.resizePartitionEnd(floor, p, 'start', 0);
  assert.equal(M.partitionEndpoints(p).start.x, 600);
  assert.equal(floor.openings[0].widthMM, 800);
  assert.equal(doorX(), 1000);
});
