// openingModel.js
// 建具の壁スナップ・軸計算（純関数。2D/3D 共通ロジックの核）

import * as M from './model.js';

/** 建具が参照する壁（wallId / wallEdgeKey で解決） */
export function openingWallFor(floor, op) {
  if (!op) return null;
  let wall = floor.walls.find((w) => w.id === op.wallId);
  if (wall && !M.isWallEdgeRemoved(floor, wall)) return wall;
  if (op.wallEdgeKey) {
    wall = floor.walls.find((w) => M.wallEdgeKeyFromWall(w) === op.wallEdgeKey);
    if (wall && !M.isWallEdgeRemoved(floor, wall)) return wall;
  }
  return null;
}

/** 壁ローカル座標系（ux/nx, 開口端 oStart/oEnd, 半厚 halfT） */
export function openingWallAxes(wall, opening) {
  const ax = wall.start.x, az = wall.start.z;
  const dx = wall.end.x - ax, dz = wall.end.z - az;
  const lenMM = Math.hypot(dx, dz);
  if (lenMM < 1) return null;
  const ux = dx / lenMM, uz = dz / lenMM;
  const nx = -uz, nz = ux;
  const halfT = M.wallThicknessMM(wall) / 2;
  const oStart = opening.offsetMM - opening.widthMM / 2;
  const oEnd = opening.offsetMM + opening.widthMM / 2;
  return { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd, lenMM };
}

/**
 * ドアの丁番と開き角（ラジアン）。開き角は保存せず、壁の向きと反転の指定から毎回求める。
 * 保存すると、壁が変わったときに古い角度が残り、90°でない弧になる。
 */
export function doorSwing(wall, opening) {
  // doorFlipV2: flipLR = 内開き/外開き、flipUD = 左開き/右開き。それより古いデータは逆
  const swingOut = opening.doorFlipV2 ? !!opening.flipLR : !!(opening.flipUD ?? opening.flipIO);
  const hingeRight = opening.doorFlipV2 ? !!opening.flipUD : !!opening.flipLR;
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  const len = Math.hypot(dx, dz) || 1;
  const at = (mm) => ({ x: wall.start.x + (dx / len) * mm, z: wall.start.z + (dz / len) * mm });
  const oStart = opening.offsetMM - opening.widthMM / 2;
  const oEnd = opening.offsetMM + opening.widthMM / 2;
  const hingeW = at(hingeRight ? oEnd : oStart);
  const otherW = at(hingeRight ? oStart : oEnd);
  const closedAng = Math.atan2(otherW.z - hingeW.z, otherW.x - hingeW.x);
  const openAng = closedAng + (swingOut ? -1 : 1) * Math.PI / 2;
  return { swingOut, hingeRight, hingeW, otherW, closedAng, openAng };
}

/** 点と壁（線分）の距離 */
function distToWall(p, wall) {
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - wall.start.x) * dx + (p.z - wall.start.z) * dz) / len2)) : 0;
  return Math.hypot(p.x - wall.start.x - dx * t, p.z - wall.start.z - dz * t);
}

/** 2 枚の壁が同じ直線上にあるか（部屋の境目で重なっている壁など。向きは問わない） */
function sameWallLine(a, b) {
  const dx = a.end.x - a.start.x, dz = a.end.z - a.start.z;
  const len = Math.hypot(dx, dz);
  if (len < 1) return false;
  return [b.start, b.end].every((p) =>
    Math.abs((p.x - a.start.x) * dz - (p.z - a.start.z) * dx) / len < 5);
}

/**
 * 建具ドラッグ中の対象壁を決める。
 * mode: 'delta' = つかんだ位置との差を保って動かす / 'project' = 別の向きの壁なのでカーソル位置へ移す
 */
export function dragTargetWall(curWall, hitWall, w) {
  if (!curWall) return hitWall ? { wall: hitWall, mode: 'project' } : null;
  if (!hitWall || hitWall.id === curWall.id) return { wall: curWall, mode: 'delta' };
  if (!sameWallLine(curWall, hitWall)) return { wall: hitWall, mode: 'project' };
  // 重なった壁では今の壁にとどまり、今の壁の範囲を出たときだけ乗り移る
  const stay = distToWall(w, curWall) <= distToWall(w, hitWall) + 1;
  return { wall: stay ? curWall : hitWall, mode: 'delta' };
}

/** 差を保つドラッグの、移動先の壁での offsetMM（スナップ前） */
export function dragOpeningOffset(fromWall, fromOffsetMM, startW, w, toWall) {
  const from = openingWallAxes(fromWall, { offsetMM: fromOffsetMM, widthMM: 0 });
  const to = openingWallAxes(toWall, { offsetMM: 0, widthMM: 0 });
  const x = from.ax + from.ux * fromOffsetMM + (w.x - startW.x);
  const z = from.az + from.uz * fromOffsetMM + (w.z - startW.z);
  return (x - to.ax) * to.ux + (z - to.az) * to.uz;
}

/**
 * 建具を壁にスナップ（wallId / offsetMM / wallEdgeKey を更新）
 * @returns {boolean} 壁が変わったか
 */
export function applyOpeningToWall(op, wall, w, snapDivisions, opts = {}) {
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  const lenMM = Math.hypot(dx, dz);
  if (lenMM < 1) return false;
  const ux = dx / lenMM, uz = dz / lenMM;
  const halfW = op.widthMM / 2;
  let offsetMM = opts.offsetMM;
  if (offsetMM == null) {
    offsetMM = M.snap((w.x - wall.start.x) * ux + (w.z - wall.start.z) * uz, snapDivisions);
  }
  offsetMM = Math.max(halfW, Math.min(lenMM - halfW, offsetMM));
  const wallChanged = op.wallId !== wall.id;
  op.wallId = wall.id;
  op.wallEdgeKey = M.wallEdgeKeyFromWall(wall);
  op.offsetMM = offsetMM;
  if (wallChanged && w && op.type !== 'door' && op.type !== 'maguchi') {
    const nx = -uz, nz = ux;
    const onWall = { x: wall.start.x + ux * offsetMM, z: wall.start.z + uz * offsetMM };
    const side = nx * (w.x - onWall.x) + nz * (w.z - onWall.z);
    op.wallFaceSign = side > 0 ? 1 : -1;
  }
  return wallChanged;
}
