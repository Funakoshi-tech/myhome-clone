import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../js/model.js';

function sourcePlan() {
  const plan = M.createEmptyPlan('元');
  const f = plan.floors[0];
  f.rooms = [
    { id: 'a', name: '洋室', type: 'room', polygon: [{ x: 0, z: 0 }, { x: 2730, z: 0 }, { x: 2730, z: 2730 }, { x: 0, z: 2730 }] },
    { id: 'b', name: '廊下', type: 'hall', polygon: [{ x: 2730, z: 0 }, { x: 3640, z: 0 }, { x: 3640, z: 2730 }, { x: 2730, z: 2730 }] },
  ];
  M.rebuildFloorWalls(f, plan);
  const wall = f.walls.find((w) => w.start.z === 0 && w.end.z === 0 && w.roomId === 'a');
  f.openings = [{ id: 'o', type: 'window', widthMM: 910, offsetMM: 910, wallId: wall.id, wallEdgeKey: M.wallEdgeKeyFromWall(wall) }];
  f.furniture = [{ id: 'f', type: 'sofa', x: 900, z: 900, w: 800, d: 800 }];
  return plan;
}

const site = (x, z) => [{ x, z }, { x: x + 9100, z }, { x: x + 9100, z: z + 9100 }, { x, z: z + 9100 }];

test('階の中身を別のプランに貼ると、ID は新しくなり参照はつながったまま', () => {
  const src = sourcePlan();
  const dst = M.createEmptyPlan('先');
  M.pasteFloorContents(dst, '1F', M.copyFloorContents(src.floors[0]));
  const f = dst.floors[0];
  assert.equal(f.rooms.length, 2);
  assert.ok(f.rooms.every((r) => r.id !== 'a' && r.id !== 'b'));
  assert.ok(f.walls.every((w) => f.rooms.some((r) => r.id === w.roomId)));
  const op = f.openings[0];
  assert.ok(f.walls.some((w) => w.id === op.wallId));
  assert.deepEqual(f.rooms[0].polygon, src.floors[0].rooms[0].polygon);
});

test('貼り付け先の敷地の外になる場合は、敷地の中へ建具・家具ごと寄せる', () => {
  const src = sourcePlan();
  const dst = M.createEmptyPlan('先');
  dst.site.boundary = site(20000, 20000);
  const items = M.pasteFloorContents(dst, '1F', M.copyFloorContents(src.floors[0]));
  const f = dst.floors[0];
  assert.equal(items.length, 3);
  const dx = f.rooms[0].polygon[0].x;
  assert.ok(dx > 20000);
  assert.equal(f.furniture[0].x, 900 + dx);
  const op = f.openings[0];
  const wall = f.walls.find((w) => w.id === op.wallId);
  assert.ok(wall && wall.start.x >= 20000);
});

test('貼り付けても控えと元のプランは変わらない', () => {
  const src = sourcePlan();
  const clip = M.copyFloorContents(src.floors[0]);
  const before = JSON.stringify([clip, src.floors[0]]);
  const dst = M.createEmptyPlan('先');
  dst.site.boundary = site(20000, 20000);
  M.pasteFloorContents(dst, '1F', clip);
  assert.equal(JSON.stringify([clip, src.floors[0]]), before);
});
