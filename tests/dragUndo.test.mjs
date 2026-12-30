// 2D エディタのドラッグ操作と部屋の頂点の追加・削除が 1 回の「元に戻す」で戻り、やり直せることの確認
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// three はブラウザの importmap で解決するので、テストでは空のモジュールにする（家具アイコンは空の実装に差し替える）
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== 'three') return nextResolve(specifier, context);
    return { url: 'data:text/javascript,', shortCircuit: true };
  },
  load(url, context, nextLoad) {
    if (!url.endsWith('/js/furnitureIcon2d.js')) return nextLoad(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export const getFurnitureIcon = () => null; export const requestFurnitureIcon = () => {};',
    };
  },
});

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, v),
};

const { Store } = await import('../js/store.js');
const { Editor2D } = await import('../js/editor2d.js');
const M = await import('../js/model.js');

const db = {
  getImage: async () => null,
  putImage: async () => true,
  listImageMeta: async () => [],
  deleteImages: async () => {},
  addBackup: async () => true,
  listBackups: async () => [],
  latestBackup: async () => null,
  deleteBackups: async () => {},
};

// 画面には触れず、ドラッグの移動と確定だけを本物のメソッドで動かす。ワールド座標 = 画面座標
function setup() {
  mem.clear();
  const store = new Store({ images: new Map(), db });
  const editor = Object.create(Editor2D.prototype);
  Object.assign(editor, {
    store,
    active: true,
    ui: { floorId: store.current().floors[0].id, tool: 'select', furnitureWallMagnet: false },
    draw() {},
    onUI() {},
    _mouse: (e) => ({ sx: e.x, sy: e.y }),
    screenToWorld: (x, z) => ({ x, z }),
    worldToScreen: (x, z) => ({ x, y: z }),
  });
  const floor = () => M.getFloor(store.current(), editor.ui.floorId);
  return { store, editor, floor };
}

function seed(store, editor) {
  store.update((plan) => {
    const floor = M.getFloor(plan, editor.ui.floorId);
    floor.rooms.push({
      id: 'r1', type: 'ldk', name: 'LDK',
      polygon: [{ x: 0, z: 0 }, { x: 3640, z: 0 }, { x: 3640, z: 2730 }, { x: 0, z: 2730 }],
    });
    floor.furniture.push({ id: 'f1', type: 'sofa', x: 910, z: 910, rotationDeg: 0, widthMM: 1800, depthMM: 800 });
    floor.stairs = [{ id: 's1', type: 'straight', x: 1820, z: 1820, rotationDeg: 0, widthMM: 910, depthMM: 2730 }];
    floor.partitions = [{ id: 'p1', x: 1820, z: 910, lengthMM: 1820, rotationDeg: 0 }];
    M.rebuildFloorWalls(floor, plan);
    const wall = floor.walls[0].id;
    floor.openings.push(
      { id: 'o1', type: 'window', wallId: wall, offsetMM: 910, widthMM: 910, wallFaceSign: 1 },
      { id: 'd1', type: 'door', wallId: wall, offsetMM: 2730, widthMM: 780, flipLR: false, flipUD: false },
    );
  });
  // 一度読み直して、保存済みプランと同じ形（建具の wallEdgeKey などが補われた状態）にそろえる
  store.undo();
  store.redo();
}

function assertUndoable({ store, editor, floor }, drag, to) {
  const before = JSON.stringify(floor());
  editor.drag = drag;
  editor._onMove({ x: to.x, y: to.z });
  editor._onUp({ x: to.x, y: to.z });
  const after = JSON.stringify(floor());
  assert.notEqual(after, before, 'ドラッグで変化していない');
  assert.equal(store.undo(), true);
  assert.equal(JSON.stringify(floor()), before, '元に戻らない');
  assert.equal(store.redo(), true);
  assert.equal(JSON.stringify(floor()), after, 'やり直せない');
}

const wallId = (floor) => floor().walls[0].id;
const CASES = {
  'move-furniture': () => [{ id: 'f1', startW: { x: 0, z: 0 }, ox: 910, oz: 910 }, { x: 455, z: 455 }],
  'rotate-furniture': () => [{ id: 'f1', centerW: { x: 910, z: 910 }, origRotationDeg: 0 }, { x: 2000, z: 910 }],
  'move-stair': () => [{ id: 's1', startW: { x: 0, z: 0 }, ox: 1820, oz: 1820 }, { x: 910, z: 0 }],
  'move-stair-edge': () => [{
    id: 's1', edgeIndex: 1, startW: { x: 2275, z: 1820 },
    orig: { x: 1820, z: 1820, widthMM: 910, depthMM: 2730, rotationDeg: 0 },
  }, { x: 2730, z: 1820 }],
  'rotate-stair': () => [{ id: 's1', centerW: { x: 1820, z: 1820 }, origRotationDeg: 0 }, { x: 4000, z: 1820 }],
  'move-partition': () => [{ id: 'p1', startW: { x: 0, z: 0 }, ox: 1820, oz: 910 }, { x: 0, z: 910 }],
  'rotate-partition': () => [{ id: 'p1', centerW: { x: 1820, z: 910 }, origRotationDeg: 0 }, { x: 4000, z: 910 }],
  'move-room': () => [{ id: 'r1', startW: { x: 0, z: 0 } }, { x: 910, z: 910 }],
  vertex: () => [{ roomId: 'r1', index: 2 }, { x: 4550, z: 3640 }],
  'move-edge': () => [{
    roomId: 'r1', idxA: 1, idxB: 2, startW: { x: 3640, z: 910 },
    origA: { x: 3640, z: 0 }, origB: { x: 3640, z: 2730 },
  }, { x: 4550, z: 910 }],
  'move-opening': (floor) => [{
    id: 'o1', wallId: wallId(floor), startW: { x: 910, z: 0 }, origOffset: 910, origWallId: wallId(floor),
  }, { x: 1365, z: 0 }],
  'resize-opening': (floor) => [{
    id: 'o1', wallId: wallId(floor), end: 'end', fixedStartMM: 455, fixedEndMM: 1365, wallLenMM: 3640,
  }, { x: 1820, z: 0 }],
  'rotate-opening': (floor) => [{
    id: 'o1', wallId: wallId(floor), centerW: { x: 910, z: 0 }, origWallFaceSign: 1,
  }, { x: 910, z: -1000 }],
  'rotate-door': (floor) => [{
    id: 'd1', wallId: wallId(floor), centerW: { x: 2730, z: 0 }, origFlipLR: false, origFlipUD: false,
  }, { x: 1000, z: -2000 }],
};

for (const [kind, make] of Object.entries(CASES)) {
  test(`${kind} は 1 回で元に戻せる`, () => {
    const ctx = setup();
    seed(ctx.store, ctx.editor);
    const [drag, to] = make(ctx.floor);
    assertUndoable(ctx, { kind, ...drag }, to);
  });
}

test('元の位置に戻して離したドラッグは履歴に積まない', () => {
  const { store, editor, floor } = setup();
  seed(store, editor);
  const depth = () => store._undo[store.currentId].length;
  const n = depth();
  editor.drag = { kind: 'move-partition', id: 'p1', startW: { x: 0, z: 0 }, ox: 1820, oz: 910 };
  editor._onMove({ x: 910, y: 0 });
  editor._onMove({ x: 0, y: 0 });
  editor._onUp({ x: 0, y: 0 });
  assert.equal(depth(), n);
  assert.equal(floor().partitions[0].x, 1820);
});

for (const [name, edit] of [
  ['頂点の追加', (editor, room) => editor._insertRoomVertex(room, 0, { x: 1820, z: 0 })],
  ['頂点の削除', (editor, room) => editor._deleteRoomVertex(room, 4)],
]) {
  test(`${name}は 1 回で元に戻せる`, () => {
    const { store, editor, floor } = setup();
    seed(store, editor);
    // 削除できる頂点（追加した頂点）を用意する
    if (name === '頂点の削除') editor._insertRoomVertex(floor().rooms[0], 3, { x: 0, z: 1365 });
    const before = JSON.stringify(floor());
    edit(editor, floor().rooms[0]);
    const after = JSON.stringify(floor());
    assert.notEqual(after, before, '変化していない');
    assert.equal(store.undo(), true);
    assert.equal(JSON.stringify(floor()), before, '元に戻らない');
    assert.equal(store.redo(), true);
    assert.equal(JSON.stringify(floor()), after, 'やり直せない');
  });
}
