// catalog.js
// 部屋種別・家具・建具・住設の定義（データ）。ここを増やせば項目が増える。
// 実体は catalogId で結ぶ。

import { P_MM } from './model.js';

// ---- 部屋種別 ---------------------------------------------------------------
// color は 2D の塗り／3D の床色に使う。
export const ROOM_TYPES = [
  { id: 'yoshitsu', name: '洋室', color: '#3b6ea5' },
  { id: 'washitsu', name: '和室', color: '#7a8b3a' },
  { id: 'genkan', name: '玄関', color: '#8a6d3b' },
  { id: 'porch', name: 'ポーチ', color: '#6b5b4b' },
  { id: 'garage', name: 'ガレージ', color: '#555a60' },
  { id: 'L', name: 'L（リビング）', color: '#2f8f6b' },
  { id: 'D', name: 'D（ダイニング）', color: '#3a9b85' },
  { id: 'K', name: 'K（キッチン）', color: '#4aa0a0' },
  { id: 'LD', name: 'LD', color: '#2f8f7f' },
  { id: 'LDK', name: 'LDK', color: '#2e9e7a' },
  { id: 'bath', name: '浴室', color: '#2d7fa6' },
  { id: 'toilet', name: 'トイレ', color: '#9a5b8a' },
  { id: 'washroom', name: '洗面所', color: '#5b8aa6' },
  { id: 'corridor', name: '廊下', color: '#6a6a72' },
  { id: 'balcony', name: 'バルコニー', color: '#7d7d55' },
  { id: 'tokonoma', name: '床の間', color: '#8a7340' },
  { id: 'hiroen', name: '広縁', color: '#80764a' },
  { id: 'fukinuke', name: '吹抜け', color: '#4a5570' },
  { id: 'closet', name: '収納', color: '#7a6a55' },
  { id: 'doma', name: '土間', color: '#6e6258' },
];

export function getRoomType(id) {
  return ROOM_TYPES.find((r) => r.id === id) || ROOM_TYPES[0];
}

// ---- 家具 -------------------------------------------------------------------
// w=間口(X), d=奥行(Z), h=高さ(Y)（mm）。model3d は 3D 表示用（Kenney Furniture Kit）。
const KENNEY_GLB = 'assets/kenney-furniture/Models/GLTF format';
const KENNEY_CARS_GLB = 'assets/kenney-cars/models_glb';

export const FURNITURE = [
  { id: 'kitchen', name: 'キッチン', wMM: 2580, dMM: 970, hMM: 850, color: '#4aa0a0', model3d: `${KENNEY_GLB}/kitchenBar.glb` },
  // 柱。fullHeight は 3D で常に床〜天井（その階の天井高）になる。0.5P 角
  { id: 'column', name: '柱（455角）', wMM: P_MM / 2, dMM: P_MM / 2, hMM: 2400, color: '#8a8f98', fullHeight: true },
  { id: 'uppercabinet', name: '上吊り棚', wMM: P_MM, dMM: 350, hMM: 720, yMM: 1400, color: '#4aa0a0', wallMounted: true, model3d: `${KENNEY_GLB}/kitchenCabinetUpper.glb` },
  { id: 'cupboard', name: 'カップボード', wMM: 1800, dMM: 450, hMM: 900, color: '#4aa0a0', model3d: `${KENNEY_GLB}/kitchenCabinetUpperDouble.glb` },
  { id: 'table', name: 'ダイニングテーブル', wMM: 1600, dMM: 850, hMM: 700, color: '#b9770e', model3d: `${KENNEY_GLB}/table.glb` },
  { id: 'sofaL', name: 'L字ソファ', wMM: 2400, dMM: 1800, hMM: 800, color: '#c0392b', model3d: `${KENNEY_GLB}/loungeSofaCorner.glb` },
  { id: 'tv', name: 'TV', wMM: 1300, dMM: 400, hMM: 700, color: '#333333', model3d: `${KENNEY_GLB}/televisionModern.glb` },
  { id: 'bed', name: 'シングルベッド', wMM: 1000, dMM: 2000, hMM: 450, color: '#2471a3', model3d: `${KENNEY_GLB}/bedSingle.glb` },
  { id: 'bedsemi', name: 'セミダブルベッド', wMM: 1200, dMM: 2000, hMM: 450, color: '#1f618d', model3d: `${KENNEY_GLB}/bedDouble.glb` },
  { id: 'desk', name: '勉強デスク', wMM: 1100, dMM: 600, hMM: 700, color: '#9c640c', model3d: `${KENNEY_GLB}/desk.glb` },
  { id: 'chair', name: '椅子', wMM: 900, dMM: 500, hMM: 800, color: '#7d6608', model3d: `${KENNEY_GLB}/chair.glb` },
  { id: 'vanity', name: '洗面化粧台', wMM: 1200, dMM: 450, hMM: 800, color: '#5b8aa6', model3d: `${KENNEY_GLB}/bathroomCabinetDrawer.glb` },
  { id: 'tansu', name: 'タンス', wMM: 900, dMM: 500, hMM: 800, color: '#6e2c00', model3d: `${KENNEY_GLB}/sideTableDrawers.glb` },
  { id: 'livingChest', name: 'リビング収納', wMM: 1060, dMM: 430, hMM: 850, color: '#a9744a', procedural: 'chest' },
  { id: 'washer', name: '洗濯機', wMM: 640, dMM: 720, hMM: 1000, color: '#566573', model3d: `${KENNEY_GLB}/washer.glb` },
  { id: 'carSuv', name: '車（SUV）', wMM: 1840, dMM: 4650, hMM: 1700, color: '#1a1a1a', modelBodyColor: '#1a1a1a', kind: 'vehicle', model3d: `${KENNEY_CARS_GLB}/suv.glb` },
  { id: 'carKei', name: '車（軽自動車）', wMM: 1475, dMM: 3395, hMM: 1525, color: '#fffffa', modelBodyColor: '#fffffa', kind: 'vehicle', model3d: `${KENNEY_CARS_GLB}/hatchback-sports.glb` },
  // 自転車は 3D 素材が無いので、2D は bicycleDraw2d.js・3D は bicycleModel3d.js で描く
  { id: 'bicycle', name: '自転車', wMM: 600, dMM: 1900, hMM: 1100, color: '#2e86c1', kind: 'vehicle', procedural: 'bicycle' },
  // 電動三輪は trikeSpec.js の寸法。2D は trikeDraw2d.js・3D は trikeModel3d.js で描く
  { id: 'urbanTriker', name: 'アーバントライカー', wMM: 1190, dMM: 2300, hMM: 1520, color: '#1c1d22', kind: 'vehicle', procedural: 'trike:urban' },
  { id: 'evTuktuk', name: 'EVトゥクトゥク', wMM: 995, dMM: 2010, hMM: 1600, color: '#f2f3ef', kind: 'vehicle', procedural: 'trike:tuktuk' },
  // 植栽（左パネルの「外構」に並ぶ）。鉢植え以外は 2D を plantDraw2d.js、3D を plantModel3d.js で描く。色は葉の色
  { id: 'plantTree', name: 'シンボルツリー', wMM: 2000, dMM: 2000, hMM: 3500, color: '#4f8a3a', category: 'planting', procedural: 'plant:tree' },
  { id: 'plantConifer', name: 'コニファー', wMM: 900, dMM: 900, hMM: 2500, color: '#2f6b3a', category: 'planting', procedural: 'plant:conifer' },
  { id: 'plantShrub', name: '低木', wMM: 800, dMM: 800, hMM: 700, color: '#5a9a40', category: 'planting', procedural: 'plant:shrub' },
  { id: 'plantHedge', name: '生垣', wMM: 1800, dMM: 500, hMM: 1200, color: '#3f7a35', category: 'planting', procedural: 'plant:hedge' },
  { id: 'plantPot', name: '鉢植え', wMM: 450, dMM: 450, hMM: 1000, color: '#5a8f3c', category: 'planting', model3d: `${KENNEY_GLB}/pottedPlant.glb` },
  { id: 'plantFlowerbed', name: '花壇', wMM: 1800, dMM: 600, hMM: 300, color: '#4f8a3a', category: 'planting', procedural: 'plant:flowerbed' },
  { id: 'plantLawn', name: '芝生', wMM: 2000, dMM: 2000, hMM: 20, color: '#7cb342', category: 'planting', procedural: 'plant:lawn' },
  // 庭に置くもの（左パネルの「外構」に並ぶ）。2D は poolDraw2d.js、3D は poolModel3d.js で描く。色は縁のチューブの色
  { id: 'vinylPool', name: 'ビニールプール', wMM: 2970, dMM: 1930, hMM: 500, color: '#2f7fd0', category: 'yard', procedural: 'pool' },
  // その他
  { id: 'beddouble', name: 'ダブルベッド', wMM: 1400, dMM: 2000, hMM: 450, color: '#1a5276', model3d: `${KENNEY_GLB}/bedDouble.glb` },
  { id: 'sofa', name: 'ソファ', wMM: 1800, dMM: 800, hMM: 700, color: '#c0392b', model3d: `${KENNEY_GLB}/loungeSofa.glb` },
  { id: 'sofa1', name: '1人ソファ', wMM: 800, dMM: 800, hMM: 700, color: '#a93226', model3d: `${KENNEY_GLB}/loungeChair.glb` },
  { id: 'lowtable', name: 'ローテーブル', wMM: 1000, dMM: 500, hMM: 380, color: '#8e6310', model3d: `${KENNEY_GLB}/tableCoffee.glb` },
  { id: 'shelf', name: '本棚', wMM: 900, dMM: 300, hMM: 1800, color: '#6e2c00', model3d: `${KENNEY_GLB}/bookcaseClosedDoors.glb` },
  // カラーボックス（3段・A4 サイズ）。2D は colorBoxDraw2d.js、3D は colorBoxModel3d.js で描く
  { id: 'colorbox', name: 'カラーボックス', wMM: 420, dMM: 300, hMM: 880, color: '#d9c29c', procedural: 'colorbox' },
  { id: 'fridge', name: '冷蔵庫', wMM: 750, dMM: 750, hMM: 1800, color: '#566573', model3d: `${KENNEY_GLB}/kitchenFridge.glb` },
  { id: 'freezer', name: 'セカンド冷凍庫', wMM: 360, dMM: 600, hMM: 1000, color: '#7f8c9a', model3d: `${KENNEY_GLB}/kitchenFridge.glb` },
  { id: 'vacuum', name: '掃除機（シャーク）', wMM: 280, dMM: 340, hMM: 1100, color: '#26282d', procedural: 'vacuum' },
  // ピアノは 2D を pianoDraw2d.js、3D を pianoModel3d.js で描く
  { id: 'piano', name: 'アップライトピアノ', wMM: 1500, dMM: 600, hMM: 1200, color: '#16161a', procedural: 'piano' },
  { id: 'tvboard', name: 'TVボード', wMM: 1500, dMM: 400, hMM: 450, color: '#515a5a', model3d: `${KENNEY_GLB}/cabinetTelevision.glb` },
  { id: 'dining', name: 'ダイニングセット', wMM: 1500, dMM: 900, hMM: 720, color: '#9a7d0a', model3d: `${KENNEY_GLB}/tableCross.glb` },
  // 住設（3D モデル付き）
  { id: 'toilet', name: '便器', wMM: 400, dMM: 650, hMM: 400, color: '#9a5b8a', model3d: `${KENNEY_GLB}/toilet.glb` },
  { id: 'unitbath', name: 'ユニットバス', wMM: P_MM * 2, dMM: P_MM, hMM: 700, color: '#2d7fa6', model3d: `${KENNEY_GLB}/bathtub.glb` },
];

export function getFurniture(id) {
  return FURNITURE.find((f) => f.id === id) || FURNITURE[0];
}

/** 90° 刻みではなく好きな角度に回せる家具か（車・自転車・植栽・プール） */
export function isFreeRotateFurniture(item) {
  const cat = typeof item === 'string' ? getFurniture(item) : getFurniture(item?.catalogId);
  return cat?.kind === 'vehicle' || cat?.category === 'planting' || cat?.category === 'yard';
}

/** 壁吊り家具（上吊り棚など）か */
export function isWallMountedFurniture(item) {
  const cat = typeof item === 'string' ? getFurniture(item) : getFurniture(item?.catalogId);
  return !!(cat?.wallMounted || item?.wallMounted);
}

// ---- 階段（独立カテゴリ） ---------------------------------------------------
// defaultW=間口(X mm), defaultD=奥行(Z mm)
// 直線系: 3.5P×1P / 折返し系: 2P×2P
export const STAIR_TYPES = [
  { id: 'straight', name: '直進階段',   icon: '↑', defaultW: 1 * P_MM, defaultD: 3.5 * P_MM },
  // 幅 1P の通路が L 字に曲がる形（角の内側は空く）。直進 → 角の 45° の回り段 2 段 → 直進。stair.mirror で右に曲がる
  { id: 'l_shape',  name: 'L字階段',    icon: '↳', defaultW: 3 * P_MM, defaultD: 2 * P_MM, defaultRotationDeg: 270 },
  // 直進のあと最上部の回り段（3 段）で 90° 曲がり、横の辺の上端から抜ける。stair.mirror で左に曲がる
  { id: 'l_winder', name: 'L字階段（上で回る）', icon: '↱', defaultW: 1 * P_MM, defaultD: 3.5 * P_MM },
  // 横の辺の下端から入り、最下部の回り段（3 段）で 90° 曲がって直進し、上の辺から抜ける。stair.mirror で左から入る
  { id: 'l_winder_bottom', name: 'L字階段（下で回る）', icon: '⤴', defaultW: 1 * P_MM, defaultD: 3.5 * P_MM },
  // 向かって左側から登り、踊り場で折り返して右側を登る。stair.mirror で右側から登る
  { id: 'u_shape',  name: 'U字折返し',  icon: '⇅', defaultW: 2 * P_MM, defaultD: 2 * P_MM },
  // 横の辺の下端から入り、回り段 3 段 → 直進 → 回り段 3 段で折り返して、同じ横の辺の上端から抜ける。stair.mirror で左の辺から出入りする
  { id: 'u_winder', name: 'コの字階段（上下で回る）', icon: '⊐', defaultW: 1 * P_MM, defaultD: 3.5 * P_MM },
  // 直進 → 回り段 3 段 → 直進 → 回り段 3 段 → 直進で折り返す。横の辺の中ほど（幅 1/2 × 奥行 1/3）は階段ではなく空く。stair.mirror で左の辺から出入りする
  { id: 'u_open',   name: 'コの字階段（中央が空く）', icon: '⊏', defaultW: 2 * P_MM, defaultD: 3 * P_MM },
];

/**
 * 階段の踏面の数（外形の中に並ぶ段。2D の記号と 3D で共通）。
 * 長さではなく階高で決まるので、階高 2900mm を想定して固定する（最後の 1 段ぶんは上階の床へ上がる）。
 * 蹴上の数は踏面の数 + 1。3D の高さは天井高のまま、この段数で等分する。
 *  - straight:  直進 13（蹴上 14）
 *  - lShape:    L字の直進 2 区間の合計 12（回り段 2 と合わせて踏面 14・蹴上 15。区間の長さで振り分ける）
 *  - lWinder:   L字の直進部 10（回り段 3 と合わせて蹴上 14）
 *  - uWinder:   コの字（上下で回る）の直進部 6（回り段 6 と合わせて蹴上 13）
 *  - uOpenLeg:  コの字（中央が空く）の直進 3 区間それぞれ 3（回り段 6 と合わせて蹴上 16）
 */
export const STAIR_TREADS = Object.freeze({ straight: 13, lShape: 12, lWinder: 10, uWinder: 6, uOpenLeg: 3 });

/**
 * L字階段の直進の踏面を 2 区間へ長さの比で振り分ける（2D と 3D で同じ結果になるよう mm で計算する）。
 * nV は登り口側、nH は出口側。
 */
export function lShapeTreadSplit(widthMM, depthMM, legMM) {
  const lenV = depthMM - legMM;
  const lenH = widthMM - legMM;
  const nV = lenV + lenH > 0 ? Math.round((STAIR_TREADS.lShape * lenV) / (lenV + lenH)) : 0;
  return { nV, nH: STAIR_TREADS.lShape - nV };
}

/** 左右反転（曲がる向き・登り口の切り替え）ができる階段の種類 */
export function stairCanMirror(type) {
  return type === 'l_shape' || type === 'l_winder' || type === 'l_winder_bottom' || type === 'u_shape' || type === 'u_winder' || type === 'u_open';
}

export function getStairType(id) {
  return STAIR_TYPES.find((s) => s.id === id) || STAIR_TYPES[0];
}

// ---- 建具（窓・ドア）--------------------------------------------------------
// sillMM=腰高, heightMM=開口高, widthMM=既定幅 (すべて mm)。1P = 910mm
export const OPENING_TYPES = [
  { id: 'window',  name: '窓',              sillMM: 800, heightMM: 1100, widthMM: 1650 },
  { id: 'sliding', name: '掃き出し窓',      sillMM: 0,   heightMM: 2000, widthMM: 1650 },
  { id: 'door',    name: 'ドア',            sillMM: 0,   heightMM: 2000, widthMM: 900  },
  { id: 'maguchi', name: '間口',            sillMM: 0,   heightMM: 2400, widthMM: P_MM    },
  { id: 'kabe',    name: '壁',              sillMM: 0,   heightMM: 2400, widthMM: P_MM    },
  { id: 'fix1',    name: 'FIX窓（1P）',     sillMM: 800, heightMM: 1100, widthMM: P_MM    },
  { id: 'highside', name: 'ハイサイドライト', sillMM: 1900, heightMM: 400, widthMM: P_MM * 2 },
  { id: 'jimado',   name: '地窓',            sillMM: 0,    heightMM: 400, widthMM: P_MM * 2 },
  { id: 'hikite',  name: '片引き（1.5P）',  sillMM: 0,   heightMM: 2000, widthMM: Math.round(P_MM * 1.5) },
  { id: 'hikichigai2', name: '引違2枚（2P）', sillMM: 0, heightMM: 2000, widthMM: P_MM * 2 },
  { id: 'hikichigai3', name: '引違3枚（3P）', sillMM: 0, heightMM: 2000, widthMM: P_MM * 3 },
  { id: 'oreto',   name: 'クローゼット折れ戸（両開き）', sillMM: 0, heightMM: 2000, widthMM: Math.round(P_MM * 1.5) },
  { id: 'oreto1',  name: 'クローゼット折れ戸（片開き）', sillMM: 0, heightMM: 2000, widthMM: P_MM },
];

/** ガラス面を描画する建具か */
export function openingHasGlass(type) {
  return type === 'window' || type === 'sliding' || type === 'fix1'
    || type === 'hikite' || type === 'hikichigai2' || type === 'hikichigai3'
    || type === 'highside' || type === 'jimado';
}

/** 3D サッシ中央柱の本数（0=なし, 1=中央1本, 2=3等分） */
export function openingMullionCount(type) {
  if (type === 'sliding' || type === 'hikichigai2') return 1;
  if (type === 'hikichigai3') return 2;
  if (type === 'hikite') return 1;
  return 0;
}

/** クローゼット折れ戸（両開き・片開き）か */
export function isFoldingDoor(type) {
  return type === 'oreto' || type === 'oreto1';
}

export function getOpeningType(id) {
  return OPENING_TYPES.find((o) => o.id === id) || OPENING_TYPES[0];
}

// ---- 住設（設備）------------------------------------------------------------
export const PLUMBING_TYPES = [
  { id: 'toilet', name: '便器', color: '#9a5b8a', furnitureId: 'toilet' },
  { id: 'washbasin', name: '洗面台', color: '#5b8aa6', furnitureId: 'vanity' },
  { id: 'unitbath', name: 'ユニットバス', color: '#2d7fa6', furnitureId: 'unitbath' },
  { id: 'kitchen', name: 'キッチン', color: '#4aa0a0', furnitureId: 'kitchen' },
  { id: 'fridge', name: '冷蔵庫', color: '#566573', furnitureId: 'fridge' },
  { id: 'washer', name: '洗濯機', color: '#566573', furnitureId: 'washer' },
  { id: 'waterheater', name: '給湯器', color: '#566573' },
];

export function getPlumbingType(id) {
  return PLUMBING_TYPES.find((p) => p.id === id) || PLUMBING_TYPES[0];
}

/** 住設チップ → 家具カタログ ID（配置可能なもののみ） */
export function getPlumbingFurnitureId(plumbingId) {
  const t = PLUMBING_TYPES.find((p) => p.id === plumbingId);
  return t?.furnitureId || null;
}

// ---- 外構 -------------------------------------------------------------------
export const EXTERIOR_TYPES = [
  { id: 'parking', name: '駐車場', color: '#555a60' },
  { id: 'gate', name: '門扉', color: '#6b5b4b' },
  { id: 'fence', name: 'フェンス', color: '#7a6a55' },
  { id: 'deck', name: 'デッキ', color: '#8a7340' },
];

export function getExteriorType(id) {
  return EXTERIOR_TYPES.find((e) => e.id === id) || EXTERIOR_TYPES[0];
}

// ---- 床材（3D・内観モード）--------------------------------------------------

export const FLOORING_TYPES = [
  {
    id: 'whitewash_oak',
    name: 'ホワイトオーク',
    procedural: 'whitewash_oak',
    plankWidthMM: 180,
    plankLengthMM: 1200,
    roughness: 0.72,
  },
  {
    id: 'natural_oak',
    name: 'ナチュラルオーク',
    procedural: 'natural_oak',
    plankWidthMM: 180,
    plankLengthMM: 1200,
    roughness: 0.7,
  },
  {
    id: 'walnut',
    name: 'ウォルナット',
    procedural: 'walnut',
    plankWidthMM: 180,
    plankLengthMM: 1200,
    roughness: 0.68,
  },
  {
    id: 'tile_gray',
    name: 'グレータイル',
    procedural: 'tile_gray',
    tileSizeMM: 1350,
    roughness: 0.4,
    metalness: 0.06,
  },
  {
    id: 'tatami',
    name: '畳',
    procedural: 'tatami',
    plankWidthMM: P_MM,
    plankLengthMM: P_MM * 2,
    roughness: 0.9,
  },
  {
    id: 'tile_light',
    name: 'ライトタイル',
    color: '#e8ecef',
    roughness: 0.38,
    metalness: 0.04,
  },
  {
    id: 'concrete',
    name: 'コンクリート',
    color: '#b8b8b8',
    roughness: 0.92,
  },
];

/** 部屋種別ごとの既定床材（未指定時） */
export const DEFAULT_ROOM_FLOORING = {
  genkan: 'tile_gray',
  washitsu: 'tatami',
  bath: 'tile_light',
  toilet: 'tile_light',
  washroom: 'tile_light',
  garage: 'concrete',
  doma: 'concrete',
  parking: 'concrete',
  porch: 'concrete',
};

export function getFlooring(id) {
  return FLOORING_TYPES.find((f) => f.id === id) || FLOORING_TYPES[0];
}

/** 部屋に適用する床材定義を返す */
export function flooringForRoom(room) {
  const id = room?.flooringId || DEFAULT_ROOM_FLOORING[room?.type] || 'whitewash_oak';
  return getFlooring(id);
}
