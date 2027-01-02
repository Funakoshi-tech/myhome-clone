// model.js
// データ構造の定義／座標変換／面積・畳の計算（純粋関数中心）。
// 描画には一切依存しない。editor2d / viewer3d は同じ store の同じデータを読むだけ。

import { normalizeRoofSettings } from './roofSettings.js';
import { normalizeHeightLimit } from './heightLimit.js';

// 1P = 910mm（1マス）
export const P_MM = 910;
export const DEFAULT_CEILING_MM = 2400;
export const DEFAULT_WALL_THICKNESS_MM = 120;

// ---- ID 生成 ----------------------------------------------------------------
let _seq = 0;
export function uid(prefix = 'id') {
  _seq += 1;
  return `${prefix}_${Date.now().toString(36)}${_seq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

// ---- スナップ ---------------------------------------------------------------
// snapDivisions = 4 → 910/4 = 227.5mm（0.25P）。2 → 455mm（0.5P）。
export function snapUnit(snapDivisions) {
  return P_MM / snapDivisions;
}
export function snap(valueMM, snapDivisions) {
  const u = snapUnit(snapDivisions);
  return Math.round(valueMM / u) * u;
}
export function snapPoint(pt, snapDivisions) {
  return { x: snap(pt.x, snapDivisions), z: snap(pt.z, snapDivisions) };
}

// ---- 構造モード・壁厚プリセット --------------------------------------------
export const CONSTRUCTION_METHODS = {
  post_and_beam: {
    id: 'post_and_beam',
    label: '木造軸組',
    exteriorMM: 180,
    interiorMM: 120,
  },
  two_by_six: {
    id: 'two_by_six',
    label: '2×6',
    exteriorMM: 140,
    interiorMM: 89,
  },
};

export function getConstructionMethod(plan) {
  const m = plan?.meta?.constructionMethod;
  return m === 'post_and_beam' ? 'post_and_beam' : 'two_by_six';
}

export function wallThicknessPreset(plan, exterior) {
  const method = getConstructionMethod(plan);
  const preset = CONSTRUCTION_METHODS[method];
  return exterior ? preset.exteriorMM : preset.interiorMM;
}

function _wallEdgeKey(a, b) {
  return wallEdgeKey(a, b);
}

export function pointToSegmentDist(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-6) return Math.hypot(p.x - a.x, p.z - a.z);
  let t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
}

function _pointToSegmentDist(p, a, b) {
  return pointToSegmentDist(p, a, b);
}

function _segmentsParallel(a1, a2, b1, b2, angEps = 0.05) {
  const dax = a2.x - a1.x, daz = a2.z - a1.z;
  const dbx = b2.x - b1.x, dbz = b2.z - b1.z;
  const la = Math.hypot(dax, daz), lb = Math.hypot(dbx, dbz);
  if (la < 1 || lb < 1) return false;
  const dot = Math.abs((dax / la) * (dbx / lb) + (daz / la) * (dbz / lb));
  return dot > 1 - angEps;
}

function _wallTouchesSiteBoundary(wall, boundary, eps = 25) {
  if (!Array.isArray(boundary) || boundary.length < 2) return false;
  for (let i = 0; i < boundary.length; i++) {
    const ba = boundary[i];
    const bb = boundary[(i + 1) % boundary.length];
    if (!_segmentsParallel(wall.start, wall.end, ba, bb)) continue;
    const mid = {
      x: (wall.start.x + wall.end.x) / 2,
      z: (wall.start.z + wall.end.z) / 2,
    };
    const d1 = _pointToSegmentDist(wall.start, ba, bb);
    const d2 = _pointToSegmentDist(wall.end, ba, bb);
    const dm = _pointToSegmentDist(mid, ba, bb);
    if (Math.min(d1, d2, dm) > eps) continue;
    const len = Math.hypot(bb.x - ba.x, bb.z - ba.z);
    if (len < 1) continue;
    const ux = (bb.x - ba.x) / len, uz = (bb.z - ba.z) / len;
    const t = (p) => p.x * ux + p.z * uz;
    const wLo = Math.min(t(wall.start), t(wall.end));
    const wHi = Math.max(t(wall.start), t(wall.end));
    const bLo = Math.min(t(ba), t(bb));
    const bHi = Math.max(t(ba), t(bb));
    if (Math.max(0, Math.min(wHi, bHi) - Math.max(wLo, bLo)) > eps) return true;
  }
  return false;
}

function _isBuildingPerimeterWall(wall, walls) {
  const key = _wallEdgeKey(wall.start, wall.end);
  let count = 0;
  for (const w of walls) {
    if (_wallEdgeKey(w.start, w.end) === key) count++;
  }
  return count === 1;
}

/** 外壁判定：敷地境界・建物外周・屋外（バルコニー等）に面する壁 */
export function isExteriorWall(wall, floor, plan) {
  if (wall.partition) return isPartitionOnExterior(wall, floor, plan);
  if (_wallTouchesSiteBoundary(wall, plan?.site?.boundary)) return true;
  if (_isBuildingPerimeterWall(wall, floor.walls || [])) return true;
  return _wallAdjoinsOutdoorRoom(wall, floor);
}

/** 屋外扱いの部屋（バルコニー・吹抜け・ポーチなど） */
export const OUTDOOR_ROOM_TYPES = new Set(['balcony', 'fukinuke', 'porch']);

/** 床板のみ（壁・天井なし）の部屋種別 */
export const FLOOR_ONLY_ROOM_TYPES = new Set(['porch']);

export function isOutdoorRoom(room) {
  return OUTDOOR_ROOM_TYPES.has(room?.type);
}

export function isFloorOnlyRoom(room) {
  return FLOOR_ONLY_ROOM_TYPES.has(room?.type);
}

/** 室内と屋外が接する共有壁か */
function _wallAdjoinsOutdoorRoom(wall, floor) {
  const key = wallEdgeKeyFromWall(wall);
  const wallRoomId = inferWallRoomId(wall);
  const wallRoom = floor.rooms?.find((r) => r.id === wallRoomId);
  const wallOutdoor = wallRoom ? isOutdoorRoom(wallRoom) : false;
  for (const w of floor.walls || []) {
    if (inferWallRoomId(w) === wallRoomId) continue;
    if (wallEdgeKeyFromWall(w) !== key) continue;
    const other = floor.rooms?.find((r) => r.id === inferWallRoomId(w));
    if (!other) continue;
    if (isOutdoorRoom(other) !== wallOutdoor) return true;
  }
  return false;
}

function _matchWallGeometry(a, b) {
  const same = (p, q) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.z - q.z) < 0.5;
  return (same(a.start, b.start) && same(a.end, b.end))
    || (same(a.start, b.end) && same(a.end, b.start));
}

function _findMatchingOldWall(oldWalls, newWall) {
  const rid = inferWallRoomId(newWall);
  return oldWalls.find((ow) => _matchWallGeometry(ow, newWall) && inferWallRoomId(ow) === rid);
}

/** 全壁の外壁フラグ（wall.id → boolean） */
export function classifyExteriorWalls(floor, plan) {
  const map = new Map();
  for (const wall of floor.walls || []) {
    map.set(wall.id, isExteriorWall(wall, floor, plan));
  }
  return map;
}

/** 構造モードのプリセットを全壁に一括適用 */
export function applyConstructionWallThickness(plan) {
  for (const floor of plan.floors || []) {
    const exterior = classifyExteriorWalls(floor, plan);
    for (const wall of floor.walls || []) {
      wall.thicknessMM = wallThicknessPreset(plan, exterior.get(wall.id));
    }
    // 追加壁は、外壁の線上にあれば外壁の厚み、それ以外は内壁の厚み
    for (const p of floor.partitions || []) {
      const onOuter = isPartitionOnExterior(partitionWall(floor, p), floor, plan);
      p.thicknessMM = wallThicknessPreset(plan, onOuter);
    }
  }
}

// ---- 面積・畳 ---------------------------------------------------------------
// シューレース公式。polygon: [{x,z}, ...]（mm）。戻り値は mm²。
export function shoelaceAreaMM2(polygon) {
  if (!polygon || polygon.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return Math.abs(sum) / 2;
}

export function mm2ToM2(mm2) {
  return mm2 / 1_000_000;
}

export function polygonAreaM2(polygon) {
  return mm2ToM2(shoelaceAreaMM2(polygon));
}

// 畳数 = 面積(m²) ÷ 基準値（既定 1.62）。
export function tatamiCount(areaM2, tatamiM2 = 1.62) {
  if (!tatamiM2) return 0;
  return areaM2 / tatamiM2;
}

// 「7.6畳（12.4㎡）」形式
export function formatAreaLabel(areaM2, tatamiM2 = 1.62) {
  const m2 = areaM2.toFixed(1);
  const jo = tatamiCount(areaM2, tatamiM2).toFixed(1);
  return `${jo}畳（${m2}㎡）`;
}

// 1坪 = 3.305785… m²（日本の法制）
export const TSUBO_M2 = 3.30578578298473;

export function tsuboCount(areaM2) {
  return areaM2 / TSUBO_M2;
}

/** 階段フットプリント面積（m²） */
export function stairFootprintAreaM2(stair) {
  const area = (stair.widthMM || 0) * (stair.depthMM || 0);
  if (stair.type === 'l_shape') {
    const s = stairLegWidthMM(stair);
    return mm2ToM2(area - (stair.widthMM - s) * (stair.depthMM - s)); // L字は角の内側が空く
  }
  return mm2ToM2(stair.type === 'u_open' ? area * 5 / 6 : area); // コの字（中央が空く）は 1/2 × 1/3 が空く
}

/** 階段がどの部屋にあるかを調べる点。ふつうは中心。中央が空くコの字は中心が階段の縁なので、中央の直進部の中心 */
export function stairProbePoint(stair) {
  if (stair.type !== 'u_open' && stair.type !== 'l_shape') return { x: stair.x, z: stair.z };
  const rad = (stair.rotationDeg || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  let lx = (stair.mirror ? 1 : -1) * (stair.widthMM || 0) / 4;
  let lz = 0;
  if (stair.type === 'l_shape') { // 角の正方形の中心
    const s = stairLegWidthMM(stair);
    lx = (stair.mirror ? -1 : 1) * ((stair.widthMM || 0) - s) / 2;
    lz = (s - (stair.depthMM || 0)) / 2;
  }
  return { x: stair.x + lx * cos - lz * sin, z: stair.z + lx * sin + lz * cos };
}

/** L字階段の通路の幅（mm）。ふつうは 1P で、それより小さくしたときは幅・奥行に合わせる */
export function stairLegWidthMM(stair) {
  return Math.min(P_MM, stair.widthMM || 0, stair.depthMM || 0);
}

/** 階段の代表点が部屋ポリゴン内にあるか */
export function stairInsideRoom(stair, floor) {
  return (floor.rooms || []).some(
    (room) => room.polygon && pointInPolygon(stairProbePoint(stair), room.polygon),
  );
}

/** 全フロアの部屋面積合計（延床面積）。部屋に含まれない独立階段のフットプリントも加算。 */
export function planTotalAreaM2(plan, opts = {}) {
  const excludeGarage = opts.excludeGarage === true;
  let total = 0;
  for (const floor of plan.floors) {
    for (const room of floor.rooms) {
      if (excludeGarage && room.type === 'garage') continue;
      total += polygonAreaM2(room.polygon);
    }
    for (const stair of floor.stairs || []) {
      if (!stairInsideRoom(stair, floor)) {
        total += stairFootprintAreaM2(stair);
      }
    }
  }
  return total;
}

/** プラン一覧用の ㎡ / 畳 / 坪 表示 */
export function formatTotalAreaTriple(areaM2, tatamiM2 = 1.62) {
  return {
    m2: areaM2.toFixed(2),
    jo: tatamiCount(areaM2, tatamiM2).toFixed(1),
    tsubo: tsuboCount(areaM2).toFixed(2),
  };
}

/** プラン一覧カード用の統計 */
export function planStats(plan) {
  const tatami = plan.meta.tatamiM2 || 1.62;
  const areaWithGarage = planTotalAreaM2(plan);
  const areaExGarage = planTotalAreaM2(plan, { excludeGarage: true });
  let roomCount = 0;
  let floorsWithRooms = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const floor of plan.floors) {
    if (floor.rooms.length) floorsWithRooms += 1;
    roomCount += floor.rooms.length;
    for (const room of floor.rooms) {
      for (const p of room.polygon) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
      }
    }
  }
  const hasBounds = Number.isFinite(minX);
  const widthM = hasBounds ? (maxX - minX) / 1000 : 0;
  const depthM = hasBounds ? (maxZ - minZ) / 1000 : 0;
  const floorCount = floorsWithRooms || plan.floors.length;
  return {
    areaM2: areaWithGarage,
    areaExGarageM2: areaExGarage,
    tatami,
    roomCount,
    floorCount,
    widthM,
    depthM,
    areasWithGarage: formatTotalAreaTriple(areaWithGarage, tatami),
    areasExGarage: formatTotalAreaTriple(areaExGarage, tatami),
    // 後方互換
    areas: formatTotalAreaTriple(areaWithGarage, tatami),
  };
}

/** 建蔽率・容積率の計算で床面積に数えない部屋（屋外・床の無い所） */
const RATIO_EXCLUDED_ROOM_TYPES = new Set(['porch', 'balcony', 'fukinuke']);

/**
 * 建蔽率・容積率の概算（プラン一覧用）。
 * 建築面積 ≒ 床面積が最も大きい階の面積、延床面積 = 全階の合計（ポーチ・バルコニー・吹抜けは除く、ガレージは含む）。
 * 敷地面積は手入力（meta.siteAreaM2）を優先し、無ければ描いた敷地の面積。どちらも無ければ siteM2 = 0 で、率は null。
 */
export function planRatioStats(plan) {
  const boundary = plan.site?.boundary || [];
  const drawnSiteM2 = boundary.length >= 3 ? polygonAreaM2(boundary) : 0;
  const enteredSiteM2 = Number(plan.meta?.siteAreaM2) > 0 ? Number(plan.meta.siteAreaM2) : 0;
  const siteM2 = enteredSiteM2 || drawnSiteM2;
  let buildingM2 = 0;
  let floorM2 = 0;
  for (const floor of plan.floors) {
    let a = 0;
    for (const room of floor.rooms) {
      if (!RATIO_EXCLUDED_ROOM_TYPES.has(room.type)) a += polygonAreaM2(room.polygon);
    }
    for (const stair of floor.stairs || []) {
      if (!stairInsideRoom(stair, floor)) a += stairFootprintAreaM2(stair);
    }
    buildingM2 = Math.max(buildingM2, a);
    floorM2 += a;
  }
  const ok = siteM2 > 0;
  return {
    siteM2,
    drawnSiteM2,
    buildingM2,
    floorM2,
    coveragePct: ok ? (buildingM2 / siteM2) * 100 : null,
    farPct: ok ? (floorM2 / siteM2) * 100 : null,
  };
}

// ---- 幾何 -------------------------------------------------------------------
// 矩形ポリゴン（時計回り）を 2点から作る。
export function rectPolygon(x1, z1, x2, z2) {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minZ = Math.min(z1, z2);
  const maxZ = Math.max(z1, z2);
  return [
    { x: minX, z: minZ },
    { x: maxX, z: minZ },
    { x: maxX, z: maxZ },
    { x: minX, z: maxZ },
  ];
}

export function polygonCentroid(polygon) {
  if (!polygon || polygon.length === 0) return { x: 0, z: 0 };
  let cx = 0, cz = 0, a = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p0 = polygon[i];
    const p1 = polygon[(i + 1) % polygon.length];
    const cross = p0.x * p1.z - p1.x * p0.z;
    a += cross;
    cx += (p0.x + p1.x) * cross;
    cz += (p0.z + p1.z) * cross;
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-6) {
    // 退化時は単純平均
    const n = polygon.length;
    return {
      x: polygon.reduce((s, p) => s + p.x, 0) / n,
      z: polygon.reduce((s, p) => s + p.z, 0) / n,
    };
  }
  return { x: cx / (6 * a), z: cz / (6 * a) };
}

export function polygonBounds(polygon) {
  const xs = polygon.map((p) => p.x);
  const zs = polygon.map((p) => p.z);
  return {
    minX: Math.min(...xs), maxX: Math.max(...xs),
    minZ: Math.min(...zs), maxZ: Math.max(...zs),
  };
}

// 点がポリゴン内部にあるか（レイキャスト）
export function pointInPolygon(pt, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x, zi = polygon[i].z;
    const xj = polygon[j].x, zj = polygon[j].z;
    const intersect = (zi > pt.z) !== (zj > pt.z)
      && pt.x < ((xj - xi) * (pt.z - zi)) / (zj - zi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// 軸並行の矩形（中心・サイズ・回転角）への内外判定（家具ヒット用）
export function pointInOrientedRect(pt, cx, cz, w, d, rotationDeg) {
  const rad = (-rotationDeg * Math.PI) / 180;
  const dx = pt.x - cx;
  const dz = pt.z - cz;
  const lx = dx * Math.cos(rad) - dz * Math.sin(rad);
  const lz = dx * Math.sin(rad) + dz * Math.cos(rad);
  return Math.abs(lx) <= w / 2 && Math.abs(lz) <= d / 2;
}

// ---- 屋根自動生成（部屋単位・上階重なり判定）--------------------------------
/** 屋根を付けない部屋種別 */
export const NO_AUTO_ROOF_TYPES = new Set(['balcony', 'fukinuke', 'porch']);
/** 上階で「構造」とみなさない部屋（下階への遮蔽なし） */
export const UPPER_OPEN_ROOF_TYPES = new Set(['balcony', 'fukinuke', 'porch']);

function _cross2D(o, a, b) {
  return (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
}

function _onSegment2D(a, b, c) {
  return Math.min(a.x, c.x) - 1e-6 <= b.x && b.x <= Math.max(a.x, c.x) + 1e-6
    && Math.min(a.z, c.z) - 1e-6 <= b.z && b.z <= Math.max(a.z, c.z) + 1e-6;
}

function _segmentsIntersect2D(a1, a2, b1, b2) {
  const d1 = _cross2D(a1, a2, b1);
  const d2 = _cross2D(a1, a2, b2);
  const d3 = _cross2D(b1, b2, a1);
  const d4 = _cross2D(b1, b2, a2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))
    && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (Math.abs(d1) < 1e-9 && _onSegment2D(a1, b1, a2)) return true;
  if (Math.abs(d2) < 1e-9 && _onSegment2D(a1, b2, a2)) return true;
  if (Math.abs(d3) < 1e-9 && _onSegment2D(b1, a1, b2)) return true;
  if (Math.abs(d4) < 1e-9 && _onSegment2D(b1, a2, b2)) return true;
  return false;
}

/** 2 ポリゴン（XZ）が重なるか */
export function polygonsOverlapXZ(polyA, polyB) {
  if (!polyA?.length || !polyB?.length || polyA.length < 3 || polyB.length < 3) return false;
  for (const p of polyA) {
    if (pointInPolygon(p, polyB)) return true;
  }
  for (const p of polyB) {
    if (pointInPolygon(p, polyA)) return true;
  }
  const ca = polygonCentroid(polyA);
  const cb = polygonCentroid(polyB);
  if (pointInPolygon(ca, polyB) || pointInPolygon(cb, polyA)) return true;
  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i], a2 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const b1 = polyB[j], b2 = polyB[(j + 1) % polyB.length];
      if (_segmentsIntersect2D(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/** 上階にこの部屋と重なる構造（部屋・階段）があるか */
export function roomHasUpperStructureOverlap(room, upperFloor) {
  if (!room?.polygon || room.polygon.length < 3 || !upperFloor) return false;
  for (const ur of upperFloor.rooms || []) {
    if (UPPER_OPEN_ROOF_TYPES.has(ur.type)) continue;
    if (ur.polygon?.length >= 3 && polygonsOverlapXZ(room.polygon, ur.polygon)) return true;
  }
  for (const stair of upperFloor.stairs || []) {
    if (polygonsOverlapXZ(room.polygon, stairOutlinePolygon(stair))) return true;
  }
  return false;
}

/** 平板屋根を自動生成すべき部屋か（バルコニー・吹抜け除外、上階構造なし） */
export function roomNeedsAutoRoof(room, floor, plan) {
  if (!room?.polygon || room.polygon.length < 3) return false;
  if (NO_AUTO_ROOF_TYPES.has(room.type)) return false;
  const upper = getUpperFloor(plan, floor.id);
  if (!upper) return true;
  return !roomHasUpperStructureOverlap(room, upper);
}

export function wallThicknessMM(wall, fallback = DEFAULT_WALL_THICKNESS_MM) {
  return wall?.thicknessMM ?? fallback;
}

export function floorCeilingMM(floor, fallback = DEFAULT_CEILING_MM) {
  return floor?.ceilingHeightMM ?? fallback;
}

/** バルコニーの屋外側の壁（手すり壁）の既定の高さ（mm） */
export const BALCONY_PARAPET_MM = 1500;
/** 手すり壁の高さの下限（mm） */
export const MIN_BALCONY_PARAPET_MM = 300;

/**
 * バルコニーの手すり壁の高さ（mm）。部屋ごとに room.parapetHeightMM で指定でき、未指定なら既定値。
 * 下限（300mm）と階の天井高の範囲に収める。
 */
export function balconyParapetMM(room, ceilingMM) {
  const v = Number(room?.parapetHeightMM);
  const h = Number.isFinite(v) && v > 0 ? v : BALCONY_PARAPET_MM;
  return Math.min(Math.max(Math.round(h), MIN_BALCONY_PARAPET_MM), ceilingMM);
}

/**
 * 壁の高さを部屋の種類から決める。
 * バルコニーの屋外側の辺だけ手すり壁の高さ、それ以外（居室の壁・バルコニーと居室が共有する建物側の壁）は階の天井高。
 * 「居室と共有する辺」は、辺の座標が居室の壁と一致するか、辺の中点が居室の壁の上にある（同一直線上）辺とみなす。
 * バルコニーが 2 つ並んで 1 つの居室の壁に接する場合のように、辺の一部だけが居室の壁と重なる場合にも対応するが、
 * 辺の途中で共有と屋外が切り替わる場合（バルコニーが居室より長い等）は、辺全体を中点の側に揃える。
 */
export function applyWallHeights(floor) {
  const ceiling = floorCeilingMM(floor);
  const roomById = new Map((floor.rooms || []).map((r) => [r.id, r]));
  const indoorWalls = (floor.walls || []).filter((w) => {
    const room = roomById.get(inferWallRoomId(w));
    return room && !isOutdoorRoom(room);
  });
  const indoorEdgeKeys = new Set(indoorWalls.map((w) => wallEdgeKeyFromWall(w)));
  const sharedWithIndoor = (w) => {
    if (indoorEdgeKeys.has(wallEdgeKeyFromWall(w))) return true;
    const mid = { x: (w.start.x + w.end.x) / 2, z: (w.start.z + w.end.z) / 2 };
    return indoorWalls.some((iw) =>
      _segmentsParallel(w.start, w.end, iw.start, iw.end) && pointToSegmentDist(mid, iw.start, iw.end) < 5);
  };
  for (const w of floor.walls || []) {
    const room = roomById.get(inferWallRoomId(w));
    const parapet = room?.type === 'balcony' && !sharedWithIndoor(w);
    w.heightMM = parapet ? balconyParapetMM(room, ceiling) : ceiling;
  }
}

// ---- 壁の自動生成 -----------------------------------------------------------
/** 壁辺の決定論的キー（共有壁の同一判定に使用） */
export function wallEdgeKey(start, end) {
  const r = (v) => Math.round(v);
  const p1 = `${r(start.x)},${r(start.z)}`;
  const p2 = `${r(end.x)},${r(end.z)}`;
  return p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`;
}

export function wallEdgeKeyFromWall(wall) {
  // 追加壁は動かしても建具が付いたままになるように、位置ではなく ID で識別する
  if (wall.partition) return partitionKey(wall.id);
  return wallEdgeKey(wall.start, wall.end);
}

const PARTITION_KEY = 'part:';
const partitionKey = (id) => `${PARTITION_KEY}${id}`;

/** 建具が追加壁に付いているか */
export function isPartitionOpening(op) {
  return !!op?.wallEdgeKey?.startsWith(PARTITION_KEY);
}

/** 追加壁を、建具を付けられる「壁」の形にする */
export function partitionWall(floor, p) {
  return {
    id: p.id,
    partition: true,
    ...partitionEndpoints(p),
    thicknessMM: p.thicknessMM || 120,
    heightMM: floor.ceilingHeightMM || 2400,
  };
}

/** 壁の両端と中点がすべて部屋の辺の上にあるか */
export function isWallOnRoomEdge(wall, room) {
  const poly = room?.polygon || [];
  return _wallSamples(wall).every((pt) => poly.some((a, i) => pointToSegmentDist(pt, a, poly[(i + 1) % poly.length]) < 5));
}

function _wallSamples({ start, end }) {
  return [start, { x: (start.x + end.x) / 2, z: (start.z + end.z) / 2 }, end];
}

/** 追加壁が外壁の線上にあるか（複数の外壁にまたがってもよい） */
export function isPartitionOnExterior(wall, floor, plan) {
  const outer = (floor.walls || []).filter((w) => isExteriorWall(w, floor, plan));
  return _wallSamples(wall).every((pt) => outer.some((w) => pointToSegmentDist(pt, w.start, w.end) < 5));
}

/** 追加壁の長さを変える。中心は固定なので、建具がその場に残るよう offset をずらす */
export function setPartitionLength(floor, p, lengthMM) {
  const shift = (lengthMM - p.lengthMM) / 2;
  p.lengthMM = lengthMM;
  for (const op of openingsForPartition(floor, p.id)) op.offsetMM += shift;
  fitPartitionOpenings(floor);
}

/**
 * 追加壁の片端（end = 'start' | 'end'）を動かして長さを変える。反対側の端は固定し、建具はその場に残す。
 * 建具がはみ出る長さや 0.5P 未満には縮めない。
 */
export function resizePartitionEnd(floor, p, end, lengthMM) {
  const ops = openingsForPartition(floor, p.id);
  // 固定する端から見て、いちばん遠い建具の端まで
  const occupied = ops.map((op) => (end === 'end'
    ? op.offsetMM + op.widthMM / 2
    : p.lengthMM - (op.offsetMM - op.widthMM / 2)));
  const len = Math.max(P_MM / 2, lengthMM, ...occupied);
  const delta = len - p.lengthMM;
  if (!delta) return;
  const rad = (p.rotationDeg || 0) * Math.PI / 180;
  const shift = (end === 'end' ? delta : -delta) / 2;
  p.x += Math.cos(rad) * shift;
  p.z += Math.sin(rad) * shift;
  p.lengthMM = len;
  if (end === 'start') for (const op of ops) op.offsetMM += delta;
}

/** 部屋の壁と追加壁 */
export function allWalls(floor) {
  return [...(floor.walls || []), ...(floor.partitions || []).map((p) => partitionWall(floor, p))];
}

export function findWall(floor, id) {
  const wall = (floor.walls || []).find((w) => w.id === id);
  if (wall) return wall;
  const p = (floor.partitions || []).find((x) => x.id === id);
  return p ? partitionWall(floor, p) : undefined;
}

/** 追加壁に付く建具（offsetMM 順） */
export function openingsForPartition(floor, id) {
  return (floor.openings || []).filter((op) => op.wallId === id).sort((a, b) => a.offsetMM - b.offsetMM);
}

/** 描画・衝突に使う壁と建具の組（部屋の壁 + 追加壁） */
export function wallsAndPartitionsToRender(floor) {
  return [
    ...wallsToRender(floor),
    ...(floor.partitions || []).map((p) => ({ wall: partitionWall(floor, p), ops: openingsForPartition(floor, p.id) })),
  ];
}

/** 追加壁を消した・縮めた後に、建具を壁の中に収める（壁が無くなった建具は消す） */
export function fitPartitionOpenings(floor) {
  const byId = new Map((floor.partitions || []).map((p) => [p.id, p]));
  floor.openings = (floor.openings || []).filter((op) => !isPartitionOpening(op) || byId.has(op.wallId));
  for (const op of floor.openings) {
    if (!isPartitionOpening(op)) continue;
    const len = byId.get(op.wallId).lengthMM;
    op.widthMM = Math.min(op.widthMM, len);
    op.offsetMM = Math.max(op.widthMM / 2, Math.min(len - op.widthMM / 2, op.offsetMM));
  }
}

export function isWallEdgeRemoved(floor, wall) {
  return (floor.removedWallEdges || []).includes(wallEdgeKeyFromWall(wall));
}

export function removeWallEdges(floor, edgeKeys) {
  if (!edgeKeys?.length) return;
  if (!floor.removedWallEdges) floor.removedWallEdges = [];
  for (const key of edgeKeys) {
    if (!floor.removedWallEdges.includes(key)) floor.removedWallEdges.push(key);
  }
  const removed = new Set(edgeKeys);
  floor.openings = (floor.openings || []).filter((op) => {
    if (isPartitionOpening(op)) return true;
    const w = floor.walls.find((wl) => wl.id === op.wallId);
    return w && !removed.has(wallEdgeKeyFromWall(w));
  });
}

export function pruneRemovedWallEdges(floor) {
  if (!floor.removedWallEdges?.length) return;
  const live = new Set((floor.walls || []).map(wallEdgeKeyFromWall));
  floor.removedWallEdges = floor.removedWallEdges.filter((k) => live.has(k));
}

/** 壁再生成後も建具の wallId を幾何＋部屋で追従させる */
export function remapOpeningWallIds(floor, oldWalls) {
  for (const op of floor.openings || []) {
    const ow = oldWalls.find((w) => w.id === op.wallId);
    if (!ow) continue;
    const owRoom = inferWallRoomId(ow);
    const nw = floor.walls.find(
      (w) => _matchWallGeometry(w, ow) && inferWallRoomId(w) === owRoom,
    );
    if (nw) {
      op.wallId = nw.id;
      op.wallEdgeKey = wallEdgeKeyFromWall(nw);
    }
  }
  // 古いデータ: wallEdgeKey 未設定の建具を補完
  for (const op of floor.openings || []) {
    if (op.wallEdgeKey) continue;
    const w = floor.walls.find((wl) => wl.id === op.wallId);
    if (w) op.wallEdgeKey = wallEdgeKeyFromWall(w);
  }
}

/** 1 本の壁に紐づく建具（共有壁は edgeKey、幾何フォールバック付き） */
export function openingsForWall(floor, wall) {
  const key = wallEdgeKeyFromWall(wall);
  const seen = new Set();
  const ops = [];
  for (const op of floor.openings || []) {
    if (seen.has(op.id)) continue;
    const ref = floor.walls.find((w) => w.id === op.wallId);
    let include = false;
    if (op.wallId === wall.id || op.wallEdgeKey === key) {
      include = true;
    } else if (ref && wallEdgeKeyFromWall(ref) === key) {
      include = true;
    } else if (ref && _pointOnWallSegment(wall, openingWorldPoint(ref, op))) {
      include = true;
    }
    if (!include) continue;
    seen.add(op.id);
    ops.push(op);
  }
  return ops.sort((a, b) => a.offsetMM - b.offsetMM);
}

export function wallsSameDirection(a, b) {
  const same = (p, q) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.z - q.z) < 0.5;
  return same(a.start, b.start) && same(a.end, b.end);
}

/** 建具配置点の世界座標 */
export function openingWorldPoint(wall, opening) {
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  const len = Math.hypot(dx, dz);
  if (len < 1) return { x: wall.start.x, z: wall.start.z };
  const ux = dx / len, uz = dz / len;
  return {
    x: wall.start.x + ux * opening.offsetMM,
    z: wall.start.z + uz * opening.offsetMM,
  };
}

/** 世界座標を壁の offsetMM に変換 */
export function offsetOnWallFromPoint(wall, pt) {
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  const len = Math.hypot(dx, dz);
  if (len < 1) return 0;
  const ux = dx / len, uz = dz / len;
  return (pt.x - wall.start.x) * ux + (pt.z - wall.start.z) * uz;
}

/** 建具の offset を描画壁の向きに合わせて変換（世界座標で投影） */
export function openingOffsetOnWall(opening, floor, renderWall) {
  const ref = floor.walls.find((w) => w.id === opening.wallId)
    || floor.walls.find((w) => opening.wallEdgeKey && wallEdgeKeyFromWall(w) === opening.wallEdgeKey);
  if (!ref) return opening.offsetMM;
  const pt = openingWorldPoint(ref, opening);
  return offsetOnWallFromPoint(renderWall, pt);
}

function _wallSpan(wall) {
  const EPS = 0.5;
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  if (Math.abs(dz) < EPS) {
    const z = Math.round((wall.start.z + wall.end.z) / 2);
    return {
      kind: 'H', fixed: z,
      min: Math.min(wall.start.x, wall.end.x),
      max: Math.max(wall.start.x, wall.end.x),
      wall,
    };
  }
  if (Math.abs(dx) < EPS) {
    const x = Math.round((wall.start.x + wall.end.x) / 2);
    return {
      kind: 'V', fixed: x,
      min: Math.min(wall.start.z, wall.end.z),
      max: Math.max(wall.start.z, wall.end.z),
      wall,
    };
  }
  return {
    kind: 'D',
    fixed: 0,
    min: 0,
    max: Math.hypot(dx, dz),
    wall,
  };
}

function _pointOnWallSegment(wall, pt, tol = 2) {
  const off = offsetOnWallFromPoint(wall, pt);
  const len = Math.hypot(wall.end.x - wall.start.x, wall.end.z - wall.start.z);
  if (off < -tol || off > len + tol) return false;
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  const len2 = Math.hypot(dx, dz);
  if (len2 < 1) return true;
  const ux = dx / len2, uz = dz / len2;
  const px = wall.start.x + ux * off;
  const pz = wall.start.z + uz * off;
  return Math.hypot(px - pt.x, pz - pt.z) < tol;
}

function _syntheticWallFromInterval(interval, template) {
  let start, end;
  if (interval.kind === 'H') {
    start = { x: interval.min, z: interval.fixed };
    end = { x: interval.max, z: interval.fixed };
  } else if (interval.kind === 'V') {
    start = { x: interval.fixed, z: interval.min };
    end = { x: interval.fixed, z: interval.max };
  } else {
    return { ...template };
  }
  return {
    ...template,
    start,
    end,
  };
}

function _spansTouchOrOverlap(a, b, tol = 5) {
  return a.min <= b.max + tol && b.min <= a.max + tol;
}

function _openingsForChain(floor, chainWalls, renderWall) {
  const seen = new Set();
  const wallIds = new Set(chainWalls.map((w) => w.id));
  const edgeKeys = new Set(chainWalls.map((w) => wallEdgeKeyFromWall(w)));
  const ops = [];
  for (const op of floor.openings || []) {
    if (seen.has(op.id)) continue;
    const ref = floor.walls.find((w) => w.id === op.wallId);
    let include = false;
    if (ref && (wallIds.has(ref.id) || edgeKeys.has(wallEdgeKeyFromWall(ref)))) {
      include = true;
    } else if (op.wallEdgeKey && edgeKeys.has(op.wallEdgeKey)) {
      include = true;
    } else if (ref) {
      const pt = openingWorldPoint(ref, op);
      include = _pointOnWallSegment(renderWall, pt);
    }
    if (!include) continue;
    seen.add(op.id);
    ops.push({
      ...op,
      offsetMM: openingOffsetOnWall(op, floor, renderWall),
    });
  }
  return ops.sort((a, b) => a.offsetMM - b.offsetMM);
}

/** 同一直線上でつながる壁を結合して 3D 描画用リストを作る */
export function wallsToRender(floor) {
  const floorOnlyIds = new Set(
    (floor.rooms || []).filter(isFloorOnlyRoom).map((r) => r.id),
  );
  const outdoorIds = new Set(
    (floor.rooms || []).filter(isOutdoorRoom).map((r) => r.id),
  );
  const active = (floor.walls || []).filter((w) => {
    if (isWallEdgeRemoved(floor, w)) return false;
    const rid = inferWallRoomId(w);
    return !rid || !floorOnlyIds.has(rid);
  });
  const diagChains = [];
  const lineGroups = new Map();

  for (const wall of active) {
    const span = _wallSpan(wall);
    if (span.kind === 'D') {
      diagChains.push({
        wall,
        ops: _openingsForChain(floor, [wall], wall),
      });
      continue;
    }
    // 高さの違う壁（バルコニーの手すり壁と居室の壁など）は同じ直線上でも合成しない
    const gkey = `${span.kind}:${span.fixed}:${wall.heightMM ?? ''}`;
    if (!lineGroups.has(gkey)) lineGroups.set(gkey, []);
    lineGroups.get(gkey).push(span);
  }

  const result = [...diagChains];

  for (const spans of lineGroups.values()) {
    spans.sort((a, b) => a.min - b.min);
    const merged = [];
    for (const s of spans) {
      const prev = merged[merged.length - 1];
      if (!prev || !_spansTouchOrOverlap(prev, s)) {
        merged.push({ kind: s.kind, fixed: s.fixed, min: s.min, max: s.max, walls: [s.wall] });
      } else {
        prev.min = Math.min(prev.min, s.min);
        prev.max = Math.max(prev.max, s.max);
        prev.walls.push(s.wall);
      }
    }
    for (const interval of merged) {
      // 合成後の壁に付く部屋は、屋内の部屋を優先する（バルコニーの名が付くと日射の遮蔽から外れてしまうため）
      const template = interval.walls.find((w) => !outdoorIds.has(inferWallRoomId(w))) || interval.walls[0];
      const renderWall = _syntheticWallFromInterval(interval, template);
      result.push({
        wall: renderWall,
        ops: _openingsForChain(floor, interval.walls, renderWall),
      });
    }
  }

  return result;
}

// 部屋ポリゴンの外周に沿って壁セグメントを生成する（MVP）。
export function wallsFromPolygon(polygon, {
  thicknessMM = DEFAULT_WALL_THICKNESS_MM,
  heightMM = DEFAULT_CEILING_MM,
} = {}) {
  const walls = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    walls.push({
      id: uid('w'),
      start: { x: a.x, z: a.z },
      end: { x: b.x, z: b.z },
      thicknessMM,
      heightMM,
    });
  }
  return walls;
}

// フロアの壁を全部屋ポリゴンから作り直す。
// 壁IDは "w_${roomId}_${edgeIndex}" と決定論的に付与するため
// openings の wallId が再生成後も有効であり続ける。
export function rebuildFloorWalls(floor, plan = null) {
  const oldWalls = (floor.walls || []).slice();
  const walls = [];
  for (const room of floor.rooms) {
    if (isFloorOnlyRoom(room)) continue;
    const poly = room.polygon;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      walls.push({
        id: `w_${room.id}_${i}`,
        roomId: room.id,
        start: { x: a.x, z: a.z },
        end: { x: b.x, z: b.z },
        thicknessMM: 120,
        heightMM: floor.ceilingHeightMM,
      });
    }
  }

  const tmpFloor = { ...floor, walls };
  const exterior = classifyExteriorWalls(tmpFloor, plan);
  for (const wall of walls) {
    const matched = _findMatchingOldWall(oldWalls, wall);
    if (matched && typeof matched.thicknessMM === 'number') {
      wall.thicknessMM = matched.thicknessMM;
    } else {
      wall.thicknessMM = wallThicknessPreset(plan, exterior.get(wall.id));
    }
  }
  floor.walls = walls;
  applyWallHeights(floor);
  remapOpeningWallIds(floor, oldWalls);
  pruneRemovedWallEdges(floor);
  syncStairWallOpenings(floor, plan);
}

// ポリゴン全体を平行移動
export function translatePolygon(polygon, dx, dz) {
  return polygon.map((p) => ({ ...p, x: p.x + dx, z: p.z + dz }));
}

/**
 * 階の中の部屋・家具・階段・追加壁をまとめて平行移動する。
 * 移動する部屋の壁は太さや建具を引き継ぎ、消した壁（間口）の辺も一緒に動かす。
 * @param {{ kind: string, id: string }[]} items
 */
export function translateFloorItems(floor, items, dx, dz, plan = null) {
  const idsOf = (kind) => new Set(items.filter((it) => it.kind === kind).map((it) => it.id));
  const roomIds = idsOf('room');
  const moved = (floor.rooms || []).filter((r) => roomIds.has(r.id));

  if (moved.length) {
    // 辺のキーは丸めてあるので、計算し直しではなく部屋の実際の座標から移動後のキーを求める
    const movedKeys = new Map();
    for (const r of moved) {
      r.polygon.forEach((a, i) => {
        const b = r.polygon[(i + 1) % r.polygon.length];
        movedKeys.set(wallEdgeKey(a, b), wallEdgeKey(
          { x: a.x + dx, z: a.z + dz },
          { x: b.x + dx, z: b.z + dz },
        ));
      });
    }
    const otherKeys = new Set();
    for (const r of floor.rooms || []) {
      if (roomIds.has(r.id)) continue;
      r.polygon.forEach((a, i) => otherKeys.add(wallEdgeKey(a, r.polygon[(i + 1) % r.polygon.length])));
    }
    const removed = new Set();
    for (const key of floor.removedWallEdges || []) {
      if (movedKeys.has(key)) removed.add(movedKeys.get(key));
      if (otherKeys.has(key) || !movedKeys.has(key)) removed.add(key);
    }
    floor.removedWallEdges = [...removed];
    for (const room of moved) room.polygon = translatePolygon(room.polygon, dx, dz);
    // 先に壁も動かしておくと、作り直しで太さと建具の割り当てが引き継がれる
    for (const wall of floor.walls || []) {
      if (!roomIds.has(inferWallRoomId(wall))) continue;
      wall.start = { ...wall.start, x: wall.start.x + dx, z: wall.start.z + dz };
      wall.end = { ...wall.end, x: wall.end.x + dx, z: wall.end.z + dz };
    }
  }

  const shift = (list, ids) => {
    for (const o of list || []) {
      if (!ids.has(o.id)) continue;
      o.x += dx;
      o.z += dz;
    }
  };
  shift(floor.furniture, idsOf('furniture'));
  shift(floor.stairs, idsOf('stair'));
  shift(floor.partitions, idsOf('partition'));

  if (moved.length) rebuildFloorWalls(floor, plan);
  else syncStairWallOpenings(floor, plan);
}

// ---- 既定データ -------------------------------------------------------------
export function defaultFloor(id, level) {
  return {
    id,
    level,
    ceilingHeightMM: DEFAULT_CEILING_MM,
    rooms: [],
    walls: [],
    openings: [], // フェーズAでは空（スキーマのみ）
    removedWallEdges: [], // 消去済み壁辺（edgeKey の配列）
    furniture: [],
    stairs: [],   // 独立した階段カテゴリ
    partitions: [], // 追加壁（間口の逆：1P 等の独立壁段）
  };
}

const FLOOR_CONTENT_KEYS = ['rooms', 'walls', 'openings', 'removedWallEdges', 'furniture', 'stairs', 'partitions'];

/** 階の中身（部屋・壁・建具・家具・階段・追加壁・天井高）の控えを作る。敷地と下絵は含めない */
export function copyFloorContents(floor) {
  const clip = { ceilingHeightMM: floor.ceilingHeightMM };
  for (const key of FLOOR_CONTENT_KEYS) clip[key] = JSON.parse(JSON.stringify(floor[key] || []));
  return clip;
}

export function hasFloorContents(floor) {
  return FLOOR_CONTENT_KEYS.some((key) => key !== 'removedWallEdges' && (floor[key] || []).length > 0);
}

/**
 * 控えた中身で階を置き換える。同じプランの別の階に貼っても ID が重ならないよう振り直す。
 * 敷地があって建物がその外に出る場合だけ、敷地の中央へ 0.5P 刻みで寄せる。
 * @returns 貼り付けた部屋・家具・階段・追加壁（まとめて選択するための一覧）
 */
export function pasteFloorContents(plan, floorId, clip) {
  const floor = getFloor(plan, floorId);
  const data = JSON.parse(JSON.stringify(clip));
  const ids = new Map();
  for (const [key, prefix] of [['rooms', 'room'], ['openings', 'op'], ['furniture', 'fur'], ['stairs', 'stair'], ['partitions', 'part']]) {
    for (const o of data[key]) ids.set(o.id, uid(prefix));
  }
  const roomIds = data.rooms.map((r) => r.id);
  for (const w of data.walls) {
    const rid = roomIds.find((id) => w.id.includes(id));
    ids.set(w.id, rid ? w.id.replace(rid, ids.get(rid)) : uid('w'));
  }
  const renew = (v) => {
    if (typeof v === 'string') {
      if (v.startsWith(PARTITION_KEY)) return partitionKey(renew(v.slice(PARTITION_KEY.length)));
      return ids.get(v) ?? v;
    }
    if (Array.isArray(v)) return v.map(renew);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renew(x)]));
    return v;
  };
  for (const key of FLOOR_CONTENT_KEYS) floor[key] = renew(data[key]);
  floor.ceilingHeightMM = data.ceilingHeightMM;

  const items = [['rooms', 'room'], ['furniture', 'furniture'], ['stairs', 'stair'], ['partitions', 'partition']]
    .flatMap(([key, kind]) => floor[key].map((o) => ({ kind, id: o.id })));

  const site = plan.site?.boundary || [];
  const points = floor.rooms.flatMap((r) => r.polygon);
  if (site.length >= 3 && points.length) {
    const b = polygonBounds(points);
    const center = { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 };
    if (!pointInPolygon(center, site)) {
      const s = polygonBounds(site);
      const dx = snap((s.minX + s.maxX) / 2 - center.x, 2);
      const dz = snap((s.minZ + s.maxZ) / 2 - center.z, 2);
      translateFloorItems(floor, items, dx, dz, plan);
    }
  }
  applyWallHeights(floor);
  return items;
}

/** 追加壁の端点（世界座標 mm） */
export function partitionEndpoints(p) {
  const rad = (p.rotationDeg || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = p.lengthMM / 2;
  return {
    start: { x: p.x - cos * hw, z: p.z - sin * hw },
    end: { x: p.x + cos * hw, z: p.z + sin * hw },
  };
}

export function createEmptyPlan(name = '新しいプラン') {
  const now = Date.now();
  return {
    meta: {
      name,
      schemaVersion: 1,
      unitMM: P_MM,
      snapDivisions: 2,
      // 既定のスナップを 0.5P に変えた版の印（無い保存データは一度だけ 0.5P にする）
      snapDefaultRev: 1,
      tatamiM2: 1.62,
      createdAt: now,
      updatedAt: now,
      // 日射計算用の緯度経度（既定: 板橋区赤塚）。将来変更可能。
      lat: 35.775,
      lng: 139.679,
      constructionMethod: 'two_by_six',
      // プラン一覧のメモ（周辺環境・土地の感想など自由記述）
      memo: '',
      // プラン一覧のフォルダ名（'' は未分類）。同じ土地の派生プランをまとめる用
      folder: '',
      // 敷地面積（㎡）の手入力。未入力は null（敷地を描いていればその面積を使う）
      siteAreaM2: null,
      // 建蔽率・容積率の上限（%）。未入力は null
      coverageLimitPct: null,
      farLimitPct: null,
    },
    site: {
      boundary: [],
      azimuth: 0,
      backgroundImage: null,
      // 北側斜線・高度地区の高さ制限（heightLimit.js）。既定は無効
      heightLimit: normalizeHeightLimit(null),
    },
    floors: [
      defaultFloor('1F', 0),
      defaultFloor('2F', 1),
      defaultFloor('3F', 2),
    ],
    exterior: [], // フェーズAでは空（スキーマのみ）
  };
}

// floor を id で取得（無ければ作る）
export function getFloor(plan, floorId) {
  let f = plan.floors.find((fl) => fl.id === floorId);
  if (!f) {
    const level = { '1F': 0, '2F': 1, '3F': 2 }[floorId] ?? plan.floors.length;
    f = defaultFloor(floorId, level);
    plan.floors.push(f);
  }
  return f;
}

export function getFloorByLevel(plan, level) {
  return plan.floors.find((f) => f.level === level) || null;
}

/** 1つ下の階 */
export function getLowerFloor(plan, floorId) {
  const cur = plan.floors.find((f) => f.id === floorId);
  if (!cur) return null;
  return getFloorByLevel(plan, cur.level - 1);
}

/** 1つ上の階 */
export function getUpperFloor(plan, floorId) {
  const cur = plan.floors.find((f) => f.id === floorId);
  if (!cur) return null;
  return getFloorByLevel(plan, cur.level + 1);
}

/**
 * 階段ローカル辺インデックス（editor2d の _stairEdgeAt と同じ）
 * 0 = −Z（上り先）, 1 = +X, 2 = +Z（登り口）, 3 = −X
 */
export function stairOpenEdgeIndices(stair) {
  const type = stair.type || 'straight';
  switch (type) {
    case 'l_shape': return [2, stair.mirror ? 1 : 3]; // 登り口 +Z / 出口は横の辺の上端（stairOpenEdgeSpans）
    case 'u_shape': return [0, 2];       // 出口 −Z / 登り口 +Z
    case 'l_winder': return [2, stair.mirror ? 3 : 1]; // 登り口 +Z / 出口は横の辺の上端（stairOpenEdgeSpans）
    case 'l_winder_bottom': return [stair.mirror ? 3 : 1, 0]; // 登り口は横の辺の下端（stairOpenEdgeSpans）/ 出口 −Z
    case 'u_open':
    case 'u_winder': return [stair.mirror ? 3 : 1]; // 登り口は横の辺の下端・出口は同じ辺の上端（stairOpenEdgeSpans）
    case 'straight':
    default: return [0, 2];
  }
}

/** 回り段の正方形の一辺（mm）。L字は幅と奥行の短いほう。コの字は上下に 2 つ入るので奥行の半分まで */
export function stairWinderSizeMM(stair) {
  if (stair.type === 'u_winder') return Math.min(stair.widthMM || 0, (stair.depthMM || 0) / 2);
  return Math.min(stair.widthMM || 0, stair.depthMM || 0);
}

/**
 * 階段の出入り口になる辺の区間。t0 / t1 は辺の始点（stairFootprintCorners[edge]）からの割合（0〜1）。
 * ほとんどの種類は辺の全長。L字（上で回る）の出口は横の辺の上端、L字（下で回る）の登り口は横の辺の下端だけ
 * （どちらも回り段の正方形に面する部分）。
 * @returns {{ edge: number, t0: number, t1: number }[]}
 */
export function stairOpenEdgeSpans(stair) {
  const type = stair.type || 'straight';
  if (type === 'u_winder' || type === 'u_open') {
    // 同じ辺の両端が出入り口。辺の向きは +X 辺が上端 → 下端、−X 辺が下端 → 上端
    const frac = type === 'u_open' ? 1 / 3 : Math.min(0.5, stairWinderSizeMM(stair) / (stair.depthMM || 1));
    const edge = stair.mirror ? 3 : 1;
    const low = { edge, t0: 1 - frac, t1: 1 };
    const high = { edge, t0: 0, t1: frac };
    return stair.mirror ? [high, low] : [low, high]; // [登り口, 出口]
  }
  if (type === 'l_shape') {
    const s = stairLegWidthMM(stair);
    const fx = Math.min(1, s / (stair.widthMM || 1));
    const fz = Math.min(1, s / (stair.depthMM || 1));
    // +Z 辺は +X → −X の向き。−X 辺は下端 → 上端、+X 辺は上端 → 下端
    return stair.mirror
      ? [{ edge: 2, t0: 1 - fx, t1: 1 }, { edge: 1, t0: 0, t1: fz }]
      : [{ edge: 2, t0: 0, t1: fx }, { edge: 3, t0: 1 - fz, t1: 1 }];
  }
  if (type === 'l_winder' || type === 'l_winder_bottom') {
    const frac = Math.min(1, stairWinderSizeMM(stair) / (stair.depthMM || 1));
    // +X 辺は −Z（上端）→ +Z（下端）、−X 辺は +Z（下端）→ −Z（上端）の向き
    if (type === 'l_winder') {
      const exit = stair.mirror ? { edge: 3, t0: 1 - frac, t1: 1 } : { edge: 1, t0: 0, t1: frac };
      return [{ edge: 2, t0: 0, t1: 1 }, exit];
    }
    const entry = stair.mirror ? { edge: 3, t0: 0, t1: frac } : { edge: 1, t0: 1 - frac, t1: 1 };
    return [entry, { edge: 0, t0: 0, t1: 1 }];
  }
  return stairOpenEdgeIndices(stair).map((edge) => ({ edge, t0: 0, t1: 1 }));
}

/** 階段の出入り口辺を世界座標の線分で返す */
export function stairOpenEdgeSegments(stair) {
  const corners = stairFootprintCorners(stair);
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
  return stairOpenEdgeSpans(stair).map(({ edge, t0, t1 }) => {
    const a = corners[edge];
    const b = corners[(edge + 1) % 4];
    return { start: lerp(a, b, t0), end: lerp(a, b, t1) };
  });
}

const STAIR_EXT_SAMPLE_MM = 50;     // 辺を調べる刻み
const STAIR_EXT_PROBE_MM = 300;     // 辺の外側を調べる距離（壁厚＋余裕）
const STAIR_EXT_COVER_TOL_MM = 200; // この距離内に平行な部屋壁があれば、その壁が外壁を担う

/** 階段の辺の近くにある、外壁の代わりになる壁（室内の部屋の壁・追加壁）の線分 */
function _stairCoverSegments(floor) {
  const roomById = new Map((floor.rooms || []).map((r) => [r.id, r]));
  const segs = [];
  for (const w of floor.walls || []) {
    if (isWallEdgeRemoved(floor, w)) continue;
    const room = roomById.get(inferWallRoomId(w));
    if (!room || isOutdoorRoom(room) || isFloorOnlyRoom(room)) continue;
    segs.push({ start: w.start, end: w.end });
  }
  for (const p of floor.partitions || []) {
    const rad = (p.rotationDeg || 0) * Math.PI / 180;
    const hx = Math.cos(rad) * (p.lengthMM || 0) / 2;
    const hz = Math.sin(rad) * (p.lengthMM || 0) / 2;
    segs.push({ start: { x: p.x - hx, z: p.z - hz }, end: { x: p.x + hx, z: p.z + hz } });
  }
  return segs;
}

/** 点が線分の真横（端より外側を除く）で、線分から tolMM 以内にあるか */
function _alongsideSegment(p, seg, tolMM) {
  const dx = seg.end.x - seg.start.x;
  const dz = seg.end.z - seg.start.z;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1) return false;
  const t = ((p.x - seg.start.x) * dx + (p.z - seg.start.z) * dz) / len2;
  if (t < 0 || t > 1) return false;
  return Math.abs((p.x - seg.start.x) * dz - (p.z - seg.start.z) * dx) / Math.sqrt(len2) <= tolMM;
}

/**
 * 階段の辺のうち、外（部屋の無い側・バルコニー等の屋外）に面していて、
 * 部屋の壁も無い区間。3D ではここに外壁を立てる。
 * 辺の番号は stairOpenEdgeIndices と同じ（0 = −Z, 1 = +X, 2 = +Z, 3 = −X）。
 * t0 / t1 は辺の始点（stairFootprintCorners[edge]）からの割合（0〜1）。
 * @returns {{ edge: number, t0: number, t1: number }[]}
 */
export function stairExteriorWallSpans(stair, floor) {
  const corners = stairFootprintCorners(stair);
  const indoorRooms = (floor.rooms || []).filter(
    (r) => r.polygon?.length >= 3 && !isOutdoorRoom(r) && !isFloorOnlyRoom(r),
  );
  const covers = _stairCoverSegments(floor);
  const notchEdge = stair.type === 'u_open' ? (stair.mirror ? 3 : 1) : -1;
  // L字の空いている角に面した区間（下の辺と横の辺の一部）
  const leg = stair.type === 'l_shape' ? stairLegWidthMM(stair) : 0;
  const inLNotch = (edge, t) => {
    if (stair.type !== 'l_shape') return false;
    const fx = leg / (stair.widthMM || 1);
    const fz = leg / (stair.depthMM || 1);
    if (edge === 2) return stair.mirror ? t < 1 - fx : t > fx;
    if (!stair.mirror) return edge === 3 && t < 1 - fz;
    return edge === 1 && t > fz;
  };
  const spans = [];
  for (let edge = 0; edge < 4; edge++) {
    const a = corners[edge];
    const b = corners[(edge + 1) % 4];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1) continue;
    const ux = (b.x - a.x) / len;
    const uz = (b.z - a.z) / len;
    // 外向き法線（階段の中心から離れる向き）
    let nx = -uz;
    let nz = ux;
    if (((a.x + b.x) / 2 - stair.x) * nx + ((a.z + b.z) / 2 - stair.z) * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const covered = covers.filter((c) => _segmentsParallel(a, b, c.start, c.end));
    const n = Math.max(1, Math.ceil(len / STAIR_EXT_SAMPLE_MM));
    const isExterior = (i) => {
      const t = (i + 0.5) / n;
      if (notchEdge === edge && t > 1 / 3 && t < 2 / 3) return false; // 空いている所に辺は無い（囲い壁は 3D 側で立てる）
      if (inLNotch(edge, t)) return false;
      const p = { x: a.x + ux * len * t, z: a.z + uz * len * t };
      if (covered.some((c) => _alongsideSegment(p, c, STAIR_EXT_COVER_TOL_MM))) return false;
      const probe = { x: p.x + nx * STAIR_EXT_PROBE_MM, z: p.z + nz * STAIR_EXT_PROBE_MM };
      return !indoorRooms.some((r) => pointInPolygon(probe, r.polygon));
    };
    let start = null;
    for (let i = 0; i <= n; i++) {
      const ext = i < n && isExterior(i);
      if (ext && start === null) start = i;
      if (!ext && start !== null) {
        if ((i - start) / n * len >= 100) spans.push({ edge, t0: start / n, t1: i / n });
        start = null;
      }
    }
  }
  return spans;
}

/**
 * 下の階から上がってくる階段のうち、この階の同じ場所に階段が無いもの。
 * 最上階や特殊な間取りでは、上がってきた先の空間をこの階の高さで外壁で囲う（stairExteriorWallSpans をこの階に対して使う）。
 * この階に重なる階段があるときは、その階段が自分の階の外壁を受け持つので対象外。
 */
export function stairsEndingOnFloor(plan, floor) {
  const lower = plan && floor ? getLowerFloor(plan, floor.id) : null;
  if (!lower?.stairs?.length) return [];
  const own = (floor.stairs || []).map(stairOutlinePolygon);
  return lower.stairs.filter((s) => {
    const fp = stairOutlinePolygon(s);
    return !own.some((o) => polygonsOverlapXZ(fp, o));
  });
}

/**
 * 上がってきた階段の上（stairsEndingOnFloor のうち、この階の部屋が覆っていない所）に、
 * 天井と屋根を付けるための仮の部屋。床・壁・面積の計算には使わず、天井と屋根だけに使う（stairCap: true）。
 */
export function stairTopCapRooms(plan, floor) {
  const rooms = (floor?.rooms || []).filter((r) => r.polygon?.length >= 3);
  return stairsEndingOnFloor(plan, floor)
    .filter((s) => !rooms.some((r) => pointInPolygon(stairProbePoint(s), r.polygon)))
    .map((s) => ({ id: `stair-top-${s.id}`, type: 'rouka', name: '', polygon: stairOutlinePolygon(s), stairCap: true }));
}

/** 屋根の計算用に、階段の上の仮の部屋（stairTopCapRooms）を加えた階 */
export function floorWithStairCaps(plan, floor) {
  const caps = stairTopCapRooms(plan, floor);
  return caps.length ? { ...floor, rooms: [...(floor.rooms || []), ...caps] } : floor;
}

/** 壁と階段出入り口辺の重なり（あれば offsetMM / widthMM） */
function _wallOpeningOverlapForSegment(wall, seg, tolMM = 180) {
  const wdx = wall.end.x - wall.start.x;
  const wdz = wall.end.z - wall.start.z;
  const wlen = Math.hypot(wdx, wdz);
  if (wlen < 1) return null;
  const ux = wdx / wlen;
  const uz = wdz / wlen;
  const nx = -uz;
  const nz = ux;

  const proj = (p) => (p.x - wall.start.x) * ux + (p.z - wall.start.z) * uz;
  const t1 = proj(seg.start);
  const t2 = proj(seg.end);
  const segMin = Math.min(t1, t2);
  const segMax = Math.max(t1, t2);
  const overlapStart = Math.max(0, segMin);
  const overlapEnd = Math.min(wlen, segMax);
  const widthMM = overlapEnd - overlapStart;
  if (widthMM < 400) return null;

  const midT = (overlapStart + overlapEnd) / 2;
  const wallMid = {
    x: wall.start.x + ux * midT,
    z: wall.start.z + uz * midT,
  };
  const segMid = {
    x: (seg.start.x + seg.end.x) / 2,
    z: (seg.start.z + seg.end.z) / 2,
  };
  const dist = Math.abs(nx * (segMid.x - wallMid.x) + nz * (segMid.z - wallMid.z));
  if (dist > tolMM) return null;

  const halfW = widthMM / 2;
  const offsetMM = Math.max(halfW, Math.min(wlen - halfW, midT));
  return { offsetMM, widthMM: Math.min(widthMM, wlen - 1) };
}

/**
 * 階段から見て、この壁の向こうが外か（自動間口を開けると外へ抜けてしまうか）。
 * 階段がこの壁の部屋の中にあり、壁が外壁（建物外周・敷地境界・屋外に面する壁）のとき true。
 * 部屋の外に置いた階段から部屋へ入る壁は、部屋の外周でも外へは抜けないので false。
 */
export function stairOpeningLeadsOutside(stair, wall, floor, plan = null) {
  const room = (floor.rooms || []).find((r) => r.id === inferWallRoomId(wall));
  if (!room?.polygon || !pointInPolygon(stairProbePoint(stair), room.polygon)) return false;
  return isExteriorWall(wall, floor, plan);
}

/**
 * 階段の出入り口に接する部屋壁へ自動間口（maguchi）を付与・更新。
 * 外へ抜けてしまう壁（stairOpeningLeadsOutside）には開けない。
 */
export function syncStairWallOpenings(floor, plan = null) {
  const stairs = floor.stairs || [];
  const liveStairIds = new Set(stairs.map((s) => s.id));
  floor.openings = (floor.openings || []).filter(
    (op) => !op.autoStairId || liveStairIds.has(op.autoStairId),
  );

  for (const stair of stairs) {
    floor.openings = floor.openings.filter((op) => op.autoStairId !== stair.id);
    for (const seg of stairOpenEdgeSegments(stair)) {
      // 同じ壁でも出入り口ごとに開ける（コの字階段は 1 つの辺に登り口と出口がある）
      const seenEdgeKeys = new Set();
      for (const wall of floor.walls || []) {
        if (isWallEdgeRemoved(floor, wall)) continue;
        const key = wallEdgeKeyFromWall(wall);
        if (seenEdgeKeys.has(key)) continue;
        if (stairOpeningLeadsOutside(stair, wall, floor, plan)) continue;
        const hit = _wallOpeningOverlapForSegment(wall, seg);
        if (!hit) continue;
        seenEdgeKeys.add(key);
        floor.openings.push({
          id: uid('op'),
          type: 'maguchi',
          wallId: wall.id,
          wallEdgeKey: key,
          offsetMM: hit.offsetMM,
          widthMM: hit.widthMM,
          sillMM: 0,
          heightMM: floor.ceilingHeightMM || 2400,
          autoStairId: stair.id,
        });
      }
    }
  }
}

/** 階段の回転矩形フットプリント（mm） */
export function stairFootprintCorners(stair) {
  const rad = (stair.rotationDeg || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = stair.widthMM / 2;
  const hd = stair.depthMM / 2;
  return [
    { x: -hw, z: -hd }, { x: hw, z: -hd }, { x: hw, z: hd }, { x: -hw, z: hd },
  ].map((p) => ({
    x: stair.x + p.x * cos - p.z * sin,
    z: stair.z + p.x * sin + p.z * cos,
  }));
}

/** 階段の外形（階段ローカル座標 mm。回転前）。L字と中央が空くコの字は凹んだ形で、他は矩形 */
export function stairOutlineLocal(stair) {
  const hw = (stair.widthMM || 0) / 2;
  const hd = (stair.depthMM || 0) / 2;
  if (stair.type === 'l_shape') {
    const s = stairLegWidthMM(stair);
    const mx = stair.mirror ? -1 : 1;
    return [[-hw, -hd], [hw, -hd], [hw, hd], [hw - s, hd], [hw - s, s - hd], [-hw, s - hd]]
      .map(([x, z]) => ({ x: x * mx, z }));
  }
  if (stair.type !== 'u_open') {
    return [{ x: -hw, z: -hd }, { x: hw, z: -hd }, { x: hw, z: hd }, { x: -hw, z: hd }];
  }
  const sx = stair.mirror ? -1 : 1;
  return [[-hw, -hd], [hw, -hd], [hw, -hd / 3], [0, -hd / 3], [0, hd / 3], [hw, hd / 3], [hw, hd], [-hw, hd]]
    .map(([x, z]) => ({ x: x * sx, z }));
}

/** 階段が実際に占める外形（世界座標 mm）。L字と中央が空くコの字は凹んだ形。辺の番号を使う処理は stairFootprintCorners を使う */
export function stairOutlinePolygon(stair) {
  const rad = (stair.rotationDeg || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return stairOutlineLocal(stair).map((p) => ({
    x: stair.x + p.x * cos - p.z * sin,
    z: stair.z + p.x * sin + p.z * cos,
  }));
}

/**
 * 階段の中心を、外形の角がグリッドに乗る位置へ合わせる。
 * 中心そのものを合わせると、3.5P のように半端な長さの階段は辺がグリッドからずれる。
 * 直角でない向きでは角がそろわないので中心を合わせる。
 * ちょうど中間のときは向きによって寄せる側を変え、90° 回転を繰り返しても位置が流れないようにする。
 */
export function snapStairCenter(pt, stair, snapDivisions) {
  const deg = (((stair.rotationDeg || 0) % 360) + 360) % 360;
  if (deg % 90 !== 0) return snapPoint(pt, snapDivisions);
  const turned = deg % 180 !== 0;
  const hx = (turned ? stair.depthMM : stair.widthMM) / 2;
  const hz = (turned ? stair.widthMM : stair.depthMM) / 2;
  const u = snapUnit(snapDivisions);
  const fit = (v) => u * (turned ? Math.floor(v / u + 0.5) : Math.ceil(v / u - 0.5));
  return { x: fit(pt.x - hx) + hx, z: fit(pt.z - hz) + hz };
}

/** 点が階段の上にあるか（L字と中央が空くコの字の空いている所は含まない） */
export function pointOnStair(pt, stair) {
  if (!pointInOrientedRect(pt, stair.x, stair.z, stair.widthMM, stair.depthMM, stair.rotationDeg || 0)) return false;
  return (stair.type !== 'u_open' && stair.type !== 'l_shape') || pointInPolygon(pt, stairOutlinePolygon(stair));
}

/** 下階から上階へ突き抜ける階段の高さ（mm） */
export function stairRiseHeightMM(sourceFloor, upperFloor) {
  const rise = sourceFloor?.ceilingHeightMM || 2400;
  if (!upperFloor) return rise;
  return rise;
}

// 後付けのスキーマ補完（古いJSONを読み込んだとき用）
export function normalizePlan(plan) {
  const base = createEmptyPlan(plan?.meta?.name || 'プラン');
  const out = {
    meta: { ...base.meta, ...(plan.meta || {}) },
    site: {
      ...base.site,
      ...(plan.site || {}),
      backgroundImage: plan.site?.backgroundImage
        ? normalizeBackgroundImage(plan.site.backgroundImage)
        : (plan.site?.backgroundImage ?? null),
      // 旧データ（heightLimit なし）は無効の初期値で読み込む
      heightLimit: normalizeHeightLimit(plan.site?.heightLimit),
    },
    floors: Array.isArray(plan.floors) && plan.floors.length ? plan.floors : base.floors,
    exterior: Array.isArray(plan.exterior) ? plan.exterior : [],
  };
  // 以前の既定（0.25P）のまま保存されたプランは一度だけ 0.5P にする。以後の切替はそのまま残る
  if (!plan.meta?.snapDefaultRev) out.meta.snapDivisions = 2;
  if (!out.meta.createdAt) out.meta.createdAt = Date.now();
  if (!out.meta.updatedAt) out.meta.updatedAt = out.meta.createdAt;
  if (out.meta.constructionMethod !== 'post_and_beam') {
    out.meta.constructionMethod = 'two_by_six';
  }
  out.floors = out.floors.map((f) => ({
    id: f.id,
    level: f.level ?? 0,
    ceilingHeightMM: f.ceilingHeightMM ?? 2400,
    rooms: Array.isArray(f.rooms) ? f.rooms : [],
    walls: Array.isArray(f.walls) ? f.walls : [],
    openings: Array.isArray(f.openings) ? f.openings : [],
    removedWallEdges: Array.isArray(f.removedWallEdges) ? f.removedWallEdges : [],
    // 洗面化粧台の以前の既定の高さ（1800）は、今の 800 にする
    furniture: (Array.isArray(f.furniture) ? f.furniture : []).map((i) => (
      i.catalogId === 'vanity' && i.hMM === 1800 ? { ...i, hMM: 800 } : i
    )),
    // 廃止した種類（廻り階段・螺旋階段）は位置と大きさを保って直進階段にする
    stairs: (Array.isArray(f.stairs) ? f.stairs : []).map((s) => (
      s.type === 'winding' || s.type === 'spiral' ? { ...s, type: 'straight' } : s
    )),
    partitions: Array.isArray(f.partitions) ? f.partitions : [],
  }));
  // 屋根の設定は建物全体で 1 つ（既定は陸屋根）。
  // 旧データ（バージョンごとの floor.roof）が残っていれば、最初に見つかった値を引き継ぐ（後方互換）。
  const legacyFloorRoof = (Array.isArray(plan.floors) ? plan.floors : []).map((f) => f?.roof).find(Boolean);
  out.roofSettings = normalizeRoofSettings(plan.roofSettings ?? legacyFloorRoof);
  ensureWallRoomIds(out);
  for (const floor of out.floors) {
    if (!floor.rooms.length) continue;
    const missingRoomId = floor.walls.some((w) => !w.roomId);
    const wrongCount = floor.rooms.some((r) =>
      floor.walls.filter((w) => inferWallRoomId(w) === r.id).length !== r.polygon.length,
    );
    if (!missingRoomId && !wrongCount) continue;
    const oldWalls = floor.walls.slice();
    rebuildFloorWalls(floor, out);
    remapOpeningWallIds(floor, oldWalls);
  }
  for (const floor of out.floors) {
    refreshStaleLShapeOpenings(floor, out);
    applyWallHeights(floor);
    // 旧データ: 外壁に開いてしまった階段の自動間口を取り除く
    floor.openings = floor.openings.filter((op) => {
      if (!op.autoStairId) return true;
      const w = floor.walls.find((wl) => wl.id === op.wallId);
      const s = floor.stairs.find((st) => st.id === op.autoStairId);
      return !w || !s || !stairOpeningLeadsOutside(s, w, floor, out);
    });
    for (const op of floor.openings || []) {
      if (op.wallEdgeKey) continue;
      const w = floor.walls.find((wl) => wl.id === op.wallId);
      if (w) op.wallEdgeKey = wallEdgeKeyFromWall(w);
    }
  }
  return out;
}

/**
 * 旧データ: L字階段は形が変わったので、今の出入口に合わない自動間口が残っていれば付け直す。
 * 合っている間口（と、利用者が削除して無い間口）はそのままにする。
 */
function refreshStaleLShapeOpenings(floor, plan) {
  for (const stair of floor.stairs.filter((s) => s.type === 'l_shape')) {
    const current = floor.openings.filter((op) => op.autoStairId === stair.id);
    if (!current.length) continue;
    const probe = { ...floor, stairs: [stair], openings: [] };
    syncStairWallOpenings(probe, plan);
    const same = (a, b) => a.wallEdgeKey === b.wallEdgeKey
      && Math.abs(a.offsetMM - b.offsetMM) < 1 && Math.abs(a.widthMM - b.widthMM) < 1;
    const stale = current.some((op) => {
      const wall = floor.walls.find((w) => w.id === op.wallId);
      const key = op.wallEdgeKey || (wall && wallEdgeKeyFromWall(wall));
      return !probe.openings.some((p) => same({ ...op, wallEdgeKey: key }, p));
    });
    if (stale) floor.openings = [...floor.openings.filter((op) => op.autoStairId !== stair.id), ...probe.openings];
  }
}

/** site.backgroundImage の正規化（既存 null はそのまま） */
export function normalizeBackgroundImage(raw) {
  if (!raw || typeof raw !== 'object' || (!raw.dataUrl && !raw.imageRef)) return null;
  const scale = raw.scaleMMperPx;
  return {
    dataUrl: raw.dataUrl ?? null,
    // 画像本体をまだ読み込めていないときの参照（読み込めない間も参照を失わないように残す）
    ...(raw.dataUrl ? {} : { imageRef: raw.imageRef }),
    naturalWidthPx: raw.naturalWidthPx ?? 0,
    naturalHeightPx: raw.naturalHeightPx ?? 0,
    scaleMMperPx: typeof scale === 'number' && scale > 0 ? scale : null,
    offsetX: raw.offsetX ?? 0,
    offsetZ: raw.offsetZ ?? 0,
    rotationDeg: raw.rotationDeg ?? 0,
    opacity: typeof raw.opacity === 'number' ? raw.opacity : 0.5,
    visible: raw.visible !== false,
  };
}

/** 敷地写真が実寸スケール済みか */
export function isBackgroundImageScaled(bg) {
  return !!(bg && typeof bg.scaleMMperPx === 'number' && bg.scaleMMperPx > 0);
}

/** 壁に roomId が無い古いデータ向けに ID パターン w_{roomId}_{edge} から復元 */
export function inferWallRoomId(wall) {
  if (wall?.roomId) return wall.roomId;
  const m = wall?.id?.match(/^w_(.+)_\d+$/);
  return m ? m[1] : null;
}

/** 全フロアの壁 roomId を補完（開口紐付け用） */
export function ensureWallRoomIds(plan) {
  for (const floor of plan.floors || []) {
    for (const wall of floor.walls || []) {
      if (!wall.roomId) {
        const rid = inferWallRoomId(wall);
        if (rid) wall.roomId = rid;
      }
    }
  }
}
