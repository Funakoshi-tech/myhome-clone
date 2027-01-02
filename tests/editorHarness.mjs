// 2D エディタ（Editor2D）のメソッドを、画面なしの Node で動かすための準備。テスト本体ではない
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
export const M = await import('../js/model.js');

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

/**
 * 画面には触れず、ポインタ操作だけを本物のメソッドで動かす。
 * 画面座標 = ワールド座標 × scale（既定は等倍）
 */
export function setup({ scale = 1 } = {}) {
  mem.clear();
  const store = new Store({ images: new Map(), db });
  const editor = Object.create(Editor2D.prototype);
  Object.assign(editor, {
    store,
    active: true,
    ui: { floorId: store.current().floors[0].id, tool: 'select', furnitureWallMagnet: false },
    cam: { scale, panX: 0, panY: 0 },
    canvas: { style: {} },
    draw() {},
    onUI() {},
    _hideContextMenu() {},
    _showContextMenu() {},
    _mouse: (e) => ({ sx: e.x, sy: e.y }),
    screenToWorld: (x, y) => ({ x: x / scale, z: y / scale }),
    worldToScreen: (x, z) => ({ x: x * scale, y: z * scale }),
  });
  const floor = () => M.getFloor(store.current(), editor.ui.floorId);
  return { store, editor, floor };
}
