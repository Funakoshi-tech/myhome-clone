// 2D エディタでマウスを押したときに、何が選ばれ、どのドラッグが始まるかと、範囲選択の結果の確認
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, M } from './editorHarness.mjs';

// 座標はすべてワールド座標（mm）。画面は 1px = 10mm
const SCALE = 0.1;
// 回転ハンドルは、中心から上へ「長いほうの辺 × 0.55 + 280mm」の位置
const handle = (x, z, longSideMM) => ({ x, z: z - longSideMM * 0.55 - 280 });

function ready(selection = null) {
  const ctx = setup({ scale: SCALE });
  const { store, editor } = ctx;
  store.update((plan) => {
    const floor = M.getFloor(plan, editor.ui.floorId);
    floor.rooms.push({
      id: 'r1', type: 'ldk', name: 'LDK',
      polygon: [{ x: 0, z: 0 }, { x: 9100, z: 0 }, { x: 9100, z: 9100 }, { x: 0, z: 9100 }],
    });
    floor.furniture.push({ id: 'f1', catalogId: 'sofa', x: 2000, z: 3000, rotationDeg: 0, wMM: 1800, dMM: 800, hMM: 800 });
    floor.stairs = [{ id: 's1', type: 'straight', x: 7000, z: 4000, rotationDeg: 0, widthMM: 910, depthMM: 2730 }];
    floor.partitions = [{ id: 'p1', x: 3000, z: 7000, lengthMM: 1820, thicknessMM: 120, rotationDeg: 0 }];
    plan.site.boundary = [{ x: -3000, z: -3000 }, { x: 12000, z: -3000 }, { x: 12000, z: 12000 }, { x: -3000, z: 12000 }];
    M.rebuildFloorWalls(floor, plan);
    const wall = floor.walls.find((w) => w.start.z === 0 && w.end.z === 0).id;
    floor.openings.push(
      { id: 'o1', type: 'window', wallId: wall, offsetMM: 2000, widthMM: 1600, heightMM: 1000, sillMM: 900, wallFaceSign: 1 },
      { id: 'd1', type: 'door', wallId: wall, offsetMM: 6000, widthMM: 800, heightMM: 2000, sillMM: 0, flipLR: false, flipUD: false },
    );
  });
  store.undo();
  store.redo();
  editor.ui.selection = selection;
  editor.drag = null;
  let menus = 0;
  editor._showContextMenu = () => { menus += 1; };
  globalThis.document = { getElementById: () => null };
  const press = (at, { button = 0, shiftKey = false } = {}) => {
    editor._onDown({ x: at.x * SCALE, y: at.z * SCALE, button, shiftKey, clientX: 0, clientY: 0 });
    return editor.drag;
  };
  return { ...ctx, press, menus: () => menus };
}

const FURN = { x: 2000, z: 3000 };
const STAIR = { x: 7000, z: 4000 };
const PART = { x: 3000, z: 7000 };
const ROOM = { x: 5000, z: 5500 };
const OUTSIDE = { x: -6000, z: -6000 };

// 家具・階段・追加壁は、同じ決まりで選択・移動・回転が始まる
for (const [kind, id, at, longSide] of [
  ['furniture', 'f1', FURN, 1800],
  ['stair', 's1', STAIR, 2730],
  ['partition', 'p1', PART, 1820],
]) {
  test(`${kind}: 未選択で本体を押すと、選んで移動が始まる`, () => {
    const { editor, press } = ready();
    assert.deepEqual(press(at), {
      kind: `move-${kind}`, id, startW: at, ox: at.x, oz: at.z, clickSx: at.x * SCALE, clickSy: at.z * SCALE,
    });
    assert.deepEqual(editor.ui.selection, { kind, id });
  });

  test(`${kind}: 選択済みの本体を押しても、同じ移動が始まる`, () => {
    const { press } = ready({ kind, id });
    const drag = press(at);
    assert.equal(drag.kind, `move-${kind}`);
    assert.equal(drag.id, id);
  });

  for (const [label, selection] of [['未選択', null], ['選択済み', { kind, id }], ['別のものを選択中', { kind: 'room', id: 'r1' }]]) {
    test(`${kind}: ${label}で回転ハンドルを押すと、選んで回転が始まる`, () => {
      const { editor, press } = ready(selection);
      assert.deepEqual(press(handle(at.x, at.z, longSide)), {
        kind: `rotate-${kind}`, id, centerW: at, origRotationDeg: 0,
      });
      assert.deepEqual(editor.ui.selection, { kind, id });
    });
  }

  test(`${kind}: Shift を押しながらだと、ドラッグせず複数選択に足す`, () => {
    const { editor, press } = ready({ kind: 'room', id: 'r1' });
    // 壁から離れた本体の上を押す
    assert.equal(press(at, { shiftKey: true }), null);
    assert.deepEqual(editor.ui.selection, { kind: 'group', items: [{ kind: 'room', id: 'r1' }, { kind, id }] });
  });

  test(`${kind}: 右クリックで選んでメニューが出る`, () => {
    const { editor, press, menus } = ready();
    assert.equal(press(at, { button: 2 }), null);
    assert.deepEqual(editor.ui.selection, { kind, id });
    assert.equal(menus(), 1);
  });
}

test('複数選択のどれかを押すと、まとめて移動が始まる', () => {
  const items = [{ kind: 'furniture', id: 'f1' }, { kind: 'stair', id: 's1' }];
  const { editor, press } = ready({ kind: 'group', items });
  const drag = press(FURN);
  assert.equal(drag.kind, 'move-group');
  assert.deepEqual(drag.grabbed, items[0]);
  assert.equal(editor.ui.selection.kind, 'group');
});

test('階段: 選択中に辺を押すと、辺の移動が始まる', () => {
  const { press } = ready({ kind: 'stair', id: 's1' });
  const drag = press({ x: 7455, z: 4000 });
  assert.equal(drag.kind, 'move-stair-edge');
  assert.deepEqual(drag.orig, { x: 7000, z: 4000, widthMM: 910, depthMM: 2730, rotationDeg: 0 });
});

test('追加壁: 選択中に端を押すと、伸縮が始まる', () => {
  const { press } = ready({ kind: 'partition', id: 'p1' });
  const drag = press({ x: 4000, z: 7000 });
  assert.equal(drag.kind, 'resize-partition');
  assert.equal(drag.end, 'end');
});

for (const [id, x] of [['o1', 2000], ['d1', 6000]]) {
  for (const selection of [null, { kind: 'opening', id }]) {
    test(`建具 ${id}: ${selection ? '選択済み' : '未選択'}で押すと、移動が始まる`, () => {
      const { editor, press, floor } = ready(selection);
      const op = floor().openings.find((o) => o.id === id);
      assert.deepEqual(press({ x, z: 0 }), {
        kind: 'move-opening', id, wallId: op.wallId, startW: { x, z: 0 },
        origOffset: op.offsetMM, origWallId: op.wallId, origWallEdgeKey: op.wallEdgeKey,
        clickSx: x * SCALE, clickSy: 0,
      });
      assert.deepEqual(editor.ui.selection, { kind: 'opening', id });
    });
  }
}

test('建具: 選択中に端を押すと、幅の伸縮が始まる', () => {
  const { press } = ready({ kind: 'opening', id: 'o1' });
  const drag = press({ x: 2800, z: 0 });
  assert.equal(drag.kind, 'resize-opening');
  assert.equal(drag.fixedStartMM, 1200);
  assert.equal(drag.fixedEndMM, 2800);
});

test('窓とドア: 選択中に回転ハンドルを押すと、向きの変更が始まる', () => {
  for (const [id, kind] of [['o1', 'rotate-opening'], ['d1', 'rotate-door']]) {
    const { editor, press, floor } = ready({ kind: 'opening', id });
    const op = floor().openings.find((o) => o.id === id);
    const wall = editor._openingWallFor(floor(), op);
    const g = id === 'd1' ? editor._doorLayout(wall, op) : editor._openingRotateLayout(wall, op);
    assert.equal(press(g.handleW).kind, kind);
  }
});

test('部屋: 内側を押すと選んで移動、選択中は頂点と辺のドラッグになる', () => {
  const { editor, press } = ready();
  assert.deepEqual(press(ROOM), { kind: 'move-room', id: 'r1', startW: ROOM });
  assert.deepEqual(editor.ui.selection, { kind: 'room', id: 'r1' });
  assert.deepEqual(press({ x: 9100, z: 9100 }), { kind: 'vertex', roomId: 'r1', index: 2 });
  const edge = press({ x: 9100, z: 7000 });
  assert.equal(edge.kind, 'move-edge');
  assert.deepEqual([edge.idxA, edge.idxB], [1, 2]);
});

test('部屋: 選択中に辺を右クリックすると頂点が増え、その頂点の右クリックで消える', () => {
  const { press, floor, menus } = ready({ kind: 'room', id: 'r1' });
  press({ x: 9100, z: 4550 }, { button: 2 });
  assert.equal(floor().rooms[0].polygon.length, 5);
  press({ x: 9100, z: 4550 }, { button: 2 });
  assert.equal(floor().rooms[0].polygon.length, 4);
  assert.equal(menus(), 0);
});

test('壁: 未選択で押すと壁が選ばれ、ドラッグは始まらない', () => {
  const { editor, press } = ready();
  assert.equal(press({ x: 9100, z: 7000 }), null);
  assert.equal(editor.ui.selection.kind, 'wall');
});

test('敷地: 枠線を押すと選んで辺のドラッグが始まる', () => {
  const { editor, press } = ready();
  assert.equal(press({ x: 5000, z: -3000 }).kind, 'site-edge');
  assert.deepEqual(editor.ui.selection, { kind: 'site' });
});

test('何もない所を押すと、選択を外して範囲選択が始まる', () => {
  const { editor, press } = ready({ kind: 'furniture', id: 'f1' });
  assert.equal(press(OUTSIDE).kind, 'marquee');
  assert.equal(editor.ui.selection, null);
});

test('中ボタンと画面移動ツールは、どこを押しても画面の移動になる', () => {
  const a = ready();
  assert.equal(a.press(FURN, { button: 1 }).kind, 'pan');
  const b = ready();
  b.editor.ui.tool = 'pan';
  assert.equal(b.press(FURN).kind, 'pan');
});

test('部屋を描くツールは、グリッドに合わせた点から始まる', () => {
  const { editor, press } = ready();
  editor.ui.tool = 'room';
  assert.deepEqual(press({ x: 900, z: 20 }), { kind: 'room', start: { x: 910, z: 0 }, cur: { x: 910, z: 0 } });
});

// ---- 範囲選択 ----
/** from から to まで範囲ドラッグしたあとの選択 */
function marquee(selection, from, to, shiftKey) {
  const { editor, press } = ready(selection);
  // 部屋の内側を押すと部屋を掴むので、外側から囲む
  assert.equal(press(from, { shiftKey }).kind, 'marquee');
  editor._onMove({ x: to.x * SCALE, y: to.z * SCALE });
  editor._onUp({ x: to.x * SCALE, y: to.z * SCALE });
  assert.equal(editor.drag, null);
  return editor.ui.selection;
}
const keyOfWall = (side) => {
  const floor = ready().floor();
  return M.wallEdgeKeyFromWall(floor.walls.find((w) => w.start[side] === 0 && w.end[side] === 0));
};
const LEFT_TOP = { x: -1000, z: 1000 }; // 左の壁だけをまたぐ範囲の始点

test('範囲選択: Shift なら今の選択に足し、Shift なしなら置き換える', () => {
  const sel = { kind: 'stair', id: 's1' };
  const to = { x: 3500, z: 4000 }; // 左の壁をまたいで家具 f1 を囲む
  assert.deepEqual(marquee(sel, LEFT_TOP, to, true), {
    kind: 'group', items: [sel, { kind: 'furniture', id: 'f1' }],
  });
  assert.deepEqual(marquee(sel, LEFT_TOP, to, false), { kind: 'wall', edgeKeys: [keyOfWall('x')] });
});

test('範囲選択: Shift で複数選択に足しても、同じものは重複しない', () => {
  const items = [{ kind: 'furniture', id: 'f1' }, { kind: 'stair', id: 's1' }];
  const selection = marquee({ kind: 'group', items }, LEFT_TOP, { x: 4500, z: 7500 }, true);
  assert.deepEqual(selection, { kind: 'group', items: [...items, { kind: 'partition', id: 'p1' }] });
});

test('範囲選択: 壁を選んでいるときの Shift は、壁を足す', () => {
  const top = keyOfWall('z');
  const selection = marquee({ kind: 'wall', edgeKeys: [top] }, LEFT_TOP, { x: 500, z: 2000 }, true);
  assert.deepEqual(selection, { kind: 'wall', edgeKeys: [top, keyOfWall('x')] });
});

test('範囲選択: Shift で足すものがなければ、今の選択を残す', () => {
  const sel = { kind: 'furniture', id: 'f1' };
  // 壁に触れただけ / 何もない所 / 動かさずに離した
  assert.deepEqual(marquee(sel, LEFT_TOP, { x: 500, z: 2000 }, true), sel);
  assert.deepEqual(marquee(sel, OUTSIDE, { x: -5000, z: -5000 }, true), sel);
  assert.deepEqual(marquee(sel, OUTSIDE, OUTSIDE, true), sel);
});
