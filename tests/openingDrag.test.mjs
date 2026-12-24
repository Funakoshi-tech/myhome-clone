import test from 'node:test';
import assert from 'node:assert/strict';
import { dragTargetWall, dragOpeningOffset } from '../js/openingModel.js';

// LDK の壁（下向き・長い）と、同じ直線で逆向きのバルコニーの壁
const ldk = { id: 'ldk', start: { x: 3640, z: 0 }, end: { x: 3640, z: 9100 } };
const bal = { id: 'bal', start: { x: 3640, z: 5460 }, end: { x: 3640, z: 1820 } };
const side = { id: 'side', start: { x: 0, z: 9100 }, end: { x: 3640, z: 9100 } };

test('重なった壁がカーソル下にあっても、今の壁にとどまる', () => {
  const t = dragTargetWall(ldk, bal, { x: 3640, z: 3850 });
  assert.equal(t.wall.id, 'ldk');
  assert.equal(t.mode, 'delta');
});

test('今の壁の範囲を出たら、つかんだ位置との差を保って重なった壁へ移る', () => {
  const w = { x: 3640, z: 6000 };
  const t = dragTargetWall(bal, ldk, w);
  assert.equal(t.wall.id, 'ldk');
  assert.equal(t.mode, 'delta');
  // 中心 4000 を z=4800 でつかみ、z=6000 まで動かすと中心は 5200
  const offset = dragOpeningOffset(bal, 5460 - 4000, { x: 3640, z: 4800 }, w, t.wall);
  assert.equal(offset, 5200);
});

test('逆向きの壁に移っても中心は飛ばない', () => {
  const p = { x: 3640, z: 3800 };
  assert.equal(dragOpeningOffset(ldk, 3185, p, p, bal), 5460 - 3185);
});

test('向きの違う壁の上では、その壁へ移る', () => {
  const t = dragTargetWall(ldk, side, { x: 1000, z: 9100 });
  assert.equal(t.wall.id, 'side');
  assert.equal(t.mode, 'project');
});
