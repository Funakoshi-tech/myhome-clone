// editor2d.js
// 2D 作図エディタ（Canvas）。グリッド・スナップ・部屋/壁/家具/階段の配置。
// store の同じデータを読み書きするだけ（描画専用ロジック）。

import * as M from './model.js';
import { getRoomType, getFurniture, getStairType, stairCanMirror, getOpeningType, isWallMountedFurniture, isFoldingDoor, isFreeRotateFurniture } from './catalog.js';
import { drawStair2d } from './stairDraw2d.js';
import { getFurnitureIcon, requestFurnitureIcon } from './furnitureIcon2d.js';
import { vehicleBodyColor } from './vehicleTint.js';
import { drawBicycle2d } from './bicycleDraw2d.js';
import { drawTrike2d } from './trikeDraw2d.js';
import { drawPlant2d } from './plantDraw2d.js';
import { drawChest2d } from './chestDraw2d.js';
import { drawVacuum2d } from './vacuumDraw2d.js';
import { drawPiano2d } from './pianoDraw2d.js';
import { drawPool2d } from './poolDraw2d.js';
import {
  ptSegDistScreen, pointInPolygonScreen, segIntersectsRect,
  wallCrossingDist, placeLabel,
} from './geometry2d.js';
import {
  openingWallFor, openingWallAxes, applyOpeningToWall as applyOpeningToWallModel,
  dragTargetWall, dragOpeningOffset, doorSwing,
} from './openingModel.js';
import * as SITE from './sitePolygon.js';
import { showAlert } from './dialog.js';
import * as ORI from './siteOrientation.js';

// 緑丸回転ハンドルのクリック判定半径（px）
const ROTATE_HANDLE_HIT_PX = 16;

function _wallExteriorNormal(wall, room) {
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
  const len = Math.hypot(dx, dz);
  if (len < 1) return null;
  const ux = dx / len, uz = dz / len;
  let nx = -uz, nz = ux;
  const mid = { x: (wall.start.x + wall.end.x) / 2, z: (wall.start.z + wall.end.z) / 2 };
  const c = M.polygonCentroid(room.polygon);
  // 法線が部屋重心から離れる方向（外側）を向くよう補正
  if (nx * (mid.x - c.x) + nz * (mid.z - c.z) < 0) { nx = -nx; nz = -nz; }
  return { nx, nz, ux, uz, len };
}

/** 全居室ポリゴンの外側を向く法線に確定（内側向きなら反転） */
function _resolveOutwardNormal(wall, room, floor) {
  const wn = _wallExteriorNormal(wall, room);
  if (!wn) return null;
  let { nx, nz } = wn;
  const mid = { x: (wall.start.x + wall.end.x) / 2, z: (wall.start.z + wall.end.z) / 2 };
  const probe = { x: mid.x + nx * 120, z: mid.z + nz * 120 };
  const insideAny = floor.rooms.some((r) => r.polygon && M.pointInPolygon(probe, r.polygon));
  if (insideAny) { nx = -nx; nz = -nz; }
  return { ...wn, nx, nz };
}

function _ptNear(a, b, eps = 2) {
  return Math.hypot(a.x - b.x, a.z - b.z) <= eps;
}

function _formatDimMm(mm) {
  return `${Math.round(mm).toLocaleString('ja-JP')}mm`;
}

const FURNITURE_MAGNET_MM = 60;
const FURNITURE_DIST_SHOW_MAX_MM = 4500;
const FREE_ROTATE_MAGNET_DEG = 3; // 車・自転車の自由回転で、直角に吸い付く範囲
const FURNITURE_EDGE_PARALLEL = 0.992;
const FURNITURE_EDGE_FACE = 0.88;
const FURNITURE_EDGE_OVERLAP_MIN_MM = 80;

function _furnitureCornersFrom(f) {
  const rad = ((f.rotationDeg || 0) * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const hw = f.wMM / 2, hd = f.dMM / 2;
  return [
    { x: -hw, z: -hd }, { x: hw, z: -hd }, { x: hw, z: hd }, { x: -hw, z: hd },
  ].map((p) => ({
    x: f.x + p.x * cos - p.z * sin,
    z: f.z + p.x * sin + p.z * cos,
  }));
}

function _furnitureEdgesFrom(f) {
  const corners = _furnitureCornersFrom(f);
  const edges = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    const tx = b.x - a.x, tz = b.z - a.z;
    const len = Math.hypot(tx, tz);
    if (len < 1e-6) continue;
    const ux = tx / len, uz = tz / len;
    let nx = -uz, nz = ux;
    const vx = mx - f.x, vz = mz - f.z;
    if (nx * vx + nz * vz < 0) { nx = -nx; nz = -nz; }
    edges.push({
      a, b,
      mid: { x: mx, z: mz },
      nx, nz, ux, uz,
      halfLen: len / 2,
    });
  }
  return edges;
}

function _axisOverlap1D(mid, halfLen, ptA, ptB, ux, uz) {
  const t = (p) => p.x * ux + p.z * uz;
  const lo1 = t(mid) - halfLen, hi1 = t(mid) + halfLen;
  const lo2 = Math.min(t(ptA), t(ptB)), hi2 = Math.max(t(ptA), t(ptB));
  return Math.max(0, Math.min(hi1, hi2) - Math.max(lo1, lo2));
}

function _collectWallInnerFaces(floor, furniturePos = null) {
  const faces = [];
  for (const wall of floor.walls) {
    const room = floor.rooms.find((r) => r.id === (wall.roomId || M.inferWallRoomId(wall)));
    if (!room?.polygon) continue;
    const wn = _wallExteriorNormal(wall, room);
    if (!wn) continue;
    const { nx, nz, ux, uz } = wn;
    const halfT = (wall.thicknessMM || 120) / 2;
    const mid = { x: (wall.start.x + wall.end.x) / 2, z: (wall.start.z + wall.end.z) / 2 };

    // 家具がある場合：この壁の部屋内側に家具がある面のみ（壁芯ではなく内側面）
    if (furniturePos) {
      const side = nx * (furniturePos.x - mid.x) + nz * (furniturePos.z - mid.z);
      if (side > 0) continue;
    }

    const a = { x: wall.start.x - nx * halfT, z: wall.start.z - nz * halfT };
    const b = { x: wall.end.x - nx * halfT, z: wall.end.z - nz * halfT };
    faces.push({
      a, b, outNx: nx, outNz: nz, ux, uz, roomId: room.id,
    });
  }
  return faces;
}

/** 家具辺と壁内面（平行・向き合い）の隙間 mm。吸着・距離表示共通 */
function _edgeToWallInnerGap(edge, face) {
  const parallel = Math.abs(edge.ux * face.ux + edge.uz * face.uz);
  if (parallel < FURNITURE_EDGE_PARALLEL) return null;
  const facing = edge.nx * face.outNx + edge.nz * face.outNz;
  if (facing < FURNITURE_EDGE_FACE) return null;
  const overlap = _axisOverlap1D(edge.mid, edge.halfLen, face.a, face.b, face.ux, face.uz);
  if (overlap < FURNITURE_EDGE_OVERLAP_MIN_MM) return null;
  const gap = edge.nx * (face.a.x - edge.mid.x) + edge.nz * (face.a.z - edge.mid.z);
  if (gap < 0) return null;
  const target = { x: edge.mid.x + edge.nx * gap, z: edge.mid.z + edge.nz * gap };
  return { gap, target, kind: 'wall' };
}

function _edgeToFurnitureGap(edge, otherEdge) {
  const parallel = Math.abs(edge.ux * otherEdge.ux + edge.uz * otherEdge.uz);
  if (parallel < FURNITURE_EDGE_PARALLEL) return null;
  const facing = edge.nx * otherEdge.nx + edge.nz * otherEdge.nz;
  if (facing > -FURNITURE_EDGE_FACE) return null;
  const overlap = _axisOverlap1D(edge.mid, edge.halfLen, otherEdge.a, otherEdge.b, edge.ux, edge.uz);
  if (overlap < FURNITURE_EDGE_OVERLAP_MIN_MM) return null;
  const gap = edge.nx * (otherEdge.mid.x - edge.mid.x) + edge.nz * (otherEdge.mid.z - edge.mid.z);
  if (gap < 0) return null;
  const target = { x: edge.mid.x + edge.nx * gap, z: edge.mid.z + edge.nz * gap };
  return { gap, target, kind: 'furniture' };
}

/** 壁内面への平行移動スナップ（回転補正なし・辺が壁と平行な場合のみ） */
function _snapFurnitureToWalls(x, z, f, floor) {
  const tmp = { ...f, x, z };
  let dx = 0, dz = 0;
  const faces = _collectWallInnerFaces(floor, { x, z });
  for (const edge of _furnitureEdgesFrom(tmp)) {
    let best = null;
    for (const face of faces) {
      const hit = _edgeToWallInnerGap(edge, face);
      if (!hit || hit.gap > FURNITURE_MAGNET_MM) continue;
      if (!best || hit.gap < best.gap) best = hit;
    }
    if (best) {
      dx -= best.gap * edge.nx;
      dz -= best.gap * edge.nz;
    }
  }
  return { x: x + dx, z: z + dz };
}

// ============================================================================
/** _onMove でフロアを直接書き換えるドラッグ（確定は _commitFloorDrag） */
const FLOOR_DRAG_KINDS = new Set([
  'move-furniture', 'move-stair', 'move-stair-edge', 'move-partition', 'move-room', 'move-edge', 'move-opening',
  'vertex', 'resize-opening', 'rotate-furniture', 'rotate-stair', 'rotate-partition', 'rotate-opening', 'rotate-door',
]);
/** 複数選択できる要素の種類 */
const GROUP_KINDS = new Set(['room', 'furniture', 'stair', 'partition']);
/** 未選択でも右クリックで選択してメニューを出せるもの */
const CONTEXT_MENU_KINDS = new Set(['room', 'furniture', 'stair', 'partition', 'opening']);

export class Editor2D {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {import('./store.js').Store} store
   * @param {object} ui  共有UI状態（main.js が保持）
   * @param {() => void} onUI  選択変更などで panel 再描画を促すコールバック
   */
  constructor(canvas, store, ui, onUI) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.store = store;
    this.ui = ui;
    this.onUI = onUI || (() => {});
    this.active = false;

    // カメラ（CSS px 基準）: screen = world * scale + pan
    this.cam = { scale: 0.05, panX: 0, panY: 0 };
    this.dpr = window.devicePixelRatio || 1;

    this.drag = null;

    // ホバー状態（選択中の部屋の頂点/辺）
    this.hoverVertex = null; // { id, index }
    this.hoverEdge = null;   // { id, index } — カーソル変更用（+ ハンドルは廃止）
    this.hoverWallKey = null; // 壁ホバー（edgeKey）

    this._space = false;
    this._bgImgCache = null;
    this._bgImgUrl = null;
    this._bgCalib = null; // { step: 1|2, p1?: {px,py}, p2?: {px,py} }
    this._bgPick = null;  // 下絵の2点指定 { mode: 'align'|'north', p1?: {x,z}, cur?: {x,z} }
    this._siteDraft = null; // 敷地作図中 { pts: [{x,z}], cur: {x,z} }
    this._clipboard = null;
    this._bind();
    this._initContextMenu();
  }

  _initContextMenu() {
    this.ctxMenu = document.createElement('div');
    this.ctxMenu.id = 'ctx-menu';
    this.ctxMenu.hidden = true;
    document.body.appendChild(this.ctxMenu);
    this._ctxMenuHide = (e) => {
      if (e.button !== 0) return;
      if (!this.ctxMenu.hidden && !this.ctxMenu.contains(e.target)) this._hideContextMenu();
    };
    window.addEventListener('pointerdown', this._ctxMenuHide);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') this._hideContextMenu(); });
  }

  _getContextMenuItems() {
    const sel = this.ui.selection;
    if (!sel) return [];
    const items = [];
    if (sel.kind === 'opening') {
      const op = (this._floor().openings || []).find((o) => o.id === sel.id);
      if (op?.type === 'door') {
        items.push({ label: '左右反転', action: () => this._toggleDoorFlip('flipLR') });
        items.push({ label: '上下反転', action: () => this._toggleDoorFlip('flipUD') });
      }
      if (op?.type === 'hikite' || op?.type === 'oreto1') {
        items.push({ label: '左右反転', action: () => this.flipSelectedHikite() });
      }
      if (isFoldingDoor(op?.type)) {
        items.push({ label: '開く向きを反転', action: () => this.flipSelectedFoldingSide() });
      }
    }
    if (sel.kind === 'furniture') {
      items.push({ label: '左右反転', action: () => this.flipSelectedFurniture('flipLR') });
      items.push({ label: '上下反転', action: () => this.flipSelectedFurniture('flipUD') });
    }
    if (sel.kind === 'stair') {
      const s = (this._floor().stairs || []).find((x) => x.id === sel.id);
      if (stairCanMirror(s?.type)) items.push({ label: '左右反転', action: () => this.flipSelectedStair() });
    }
    items.push({ label: '削除', action: () => this._deleteSelection(), danger: true });
    return items;
  }

  _normAng(a) {
    let x = a % (2 * Math.PI);
    if (x > Math.PI) x -= 2 * Math.PI;
    if (x < -Math.PI) x += 2 * Math.PI;
    return x;
  }

  // 中心からマウス方向を 90° 刻みにスナップ（階段・ドア共通）
  _snapRadialRad(centerW, w) {
    const raw = Math.atan2(w.z - centerW.z, w.x - centerW.x);
    return Math.round(raw / (Math.PI / 2)) * (Math.PI / 2);
  }

  // ドアの開き側に対応するハンドル方向（ラジアン）
  _doorNaturalHandleRad(g) {
    const openSide = Math.sign(Math.sin(this._normAng(g.openAng - g.closedAng))) || 1;
    return Math.atan2(g.nz * openSide, g.nx * openSide);
  }

  _doorHandleRadForConfig(wall, opening, hingeRight, swingOut) {
    const probe = { ...opening, flipUD: hingeRight, flipLR: swingOut, doorFlipV2: true };
    delete probe.flipIO;
    const g = this._doorLayout(wall, probe);
    if (!g) return 0;
    const natural = this._doorNaturalHandleRad(g);
    return Math.round(natural / (Math.PI / 2)) * (Math.PI / 2);
  }

  // 中心基準・90°スナップでドアの開き方向（4パターン）を決定
  _applyDoorRotationSnap(opening, wall, centerW, w) {
    const snappedRad = this._snapRadialRad(centerW, w);
    const candidates = [
      { hingeRight: false, swingOut: false },
      { hingeRight: false, swingOut: true },
      { hingeRight: true, swingOut: false },
      { hingeRight: true, swingOut: true },
    ];
    let best = candidates[0], bestDiff = Infinity;
    for (const c of candidates) {
      const handleRad = this._doorHandleRadForConfig(wall, opening, c.hingeRight, c.swingOut);
      const diff = Math.abs(this._normAng(handleRad - snappedRad));
      if (diff < bestDiff) { bestDiff = diff; best = c; }
    }
    opening.flipUD = best.hingeRight;
    opening.flipLR = best.swingOut;
    opening.doorFlipV2 = true;
    delete opening.flipIO;
  }

  // ドアの幾何（丁番・開き方向・回転ハンドル位置）
  _doorLayout(wall, opening, handleOverrideW = null) {
    const ax = wall.start.x, az = wall.start.z;
    const bx = wall.end.x, bz = wall.end.z;
    const dx = bx - ax, dz = bz - az;
    const lenMM = Math.hypot(dx, dz);
    if (lenMM < 1) return null;
    const ux = dx / lenMM, uz = dz / lenMM;
    const nx = -uz, nz = ux;
    const halfT = (wall.thicknessMM || 120) / 2;
    const oStart = opening.offsetMM - opening.widthMM / 2;
    const oEnd = opening.offsetMM + opening.widthMM / 2;
    const width = opening.widthMM;

    const centerW = { x: ax + ux * opening.offsetMM, z: az + uz * opening.offsetMM };
    const { hingeW, otherW, closedAng, openAng } = doorSwing(wall, opening);

    const leafEndW = {
      x: hingeW.x + Math.cos(openAng) * width,
      z: hingeW.z + Math.sin(openAng) * width,
    };

    let handleW;
    const stemLenMM = Math.max(opening.widthMM, (wall.thicknessMM || 120)) * 0.55 + 280;
    let handleRad;
    if (handleOverrideW) {
      handleRad = Math.atan2(handleOverrideW.z - centerW.z, handleOverrideW.x - centerW.x);
      handleRad = Math.round(handleRad / (Math.PI / 2)) * (Math.PI / 2);
    } else {
      const openSide = Math.sign(Math.sin(this._normAng(openAng - closedAng))) || 1;
      const natural = Math.atan2(nz * openSide, nx * openSide);
      handleRad = Math.round(natural / (Math.PI / 2)) * (Math.PI / 2);
    }
    handleW = {
      x: centerW.x + Math.cos(handleRad) * stemLenMM,
      z: centerW.z + Math.sin(handleRad) * stemLenMM,
    };

    return {
      ux, uz, nx, nz, halfT, oStart, oEnd, width, lenMM,
      hingeW, otherW, centerW, leafEndW, handleW, closedAng, openAng,
    };
  }

  _doorRotateHandleHit(op, wall, sx, sy) {
    const override = this.drag?.kind === 'rotate-door' && this.drag.id === op.id
      ? this.drag.tempHandleW : null;
    const g = this._doorLayout(wall, op, override);
    if (!g) return false;
    const hs = this.worldToScreen(g.handleW.x, g.handleW.z);
    return Math.hypot(sx - hs.x, sy - hs.y) <= 10;
  }

  /** 建具が参照する壁（openingModel.js に委譲） */
  _openingWallFor(floor, op) {
    return openingWallFor(floor, op);
  }

  /** クリック位置から建具までの距離（px）。ヒット外は Infinity */
  _openingHitDist(sx, sy, op, wall) {
    // 扉の線と弧は、壁の建具本体より狭い範囲（14 - 6 = 8px）で反応させる
    const SWING_PENALTY = 6;
    let best = Infinity;
    const consider = (d) => { if (d < best) best = d; };

    const pts = this._openingWorldPoints(wall, op);
    if (pts) {
      const sa = this.worldToScreen(pts.start.x, pts.start.z);
      const sb = this.worldToScreen(pts.end.x, pts.end.z);
      consider(ptSegDistScreen(sx, sy, sa, sb));
    }

    if (op.type === 'door') {
      const g = this._doorLayout(wall, op);
      if (g) {
        const ax = wall.start.x, az = wall.start.z;
        const { halfT, oStart, oEnd, ux, uz, nx, nz } = g;
        const corners = [
          [oStart, halfT], [oEnd, halfT], [oEnd, -halfT], [oStart, -halfT],
        ].map(([off, nt]) => this.worldToScreen(ax + ux * off + nx * nt, az + uz * off + nz * nt));
        if (pointInPolygonScreen(sx, sy, corners)) return 0;

        // 扇形の内側では反応させず、扉の線と開きの弧の近くだけにする（隣の家具を触れるように）
        const hingeS = this.worldToScreen(g.hingeW.x, g.hingeW.z);
        const leafS = this.worldToScreen(g.leafEndW.x, g.leafEndW.z);
        const otherS = this.worldToScreen(g.otherW.x, g.otherW.z);
        consider(ptSegDistScreen(sx, sy, hingeS, leafS) + SWING_PENALTY);

        const r = Math.hypot(otherS.x - hingeS.x, otherS.y - hingeS.y);
        const sweep = this._normAng(g.openAng - g.closedAng);
        const at = this._normAng(Math.atan2(sy - hingeS.y, sx - hingeS.x) - g.closedAng) * Math.sign(sweep);
        if (at >= 0 && at <= Math.abs(sweep)) {
          consider(Math.abs(Math.hypot(sx - hingeS.x, sy - hingeS.y) - r) + SWING_PENALTY);
        }
      }
    }

    return best;
  }

  /** 建具を壁に配置（openingModel.js に委譲） */
  _applyOpeningToWall(op, wall, w, opts = {}) {
    return applyOpeningToWallModel(op, wall, w, this._snapDiv(), opts);
  }

  /** 建具ドラッグ中の対象壁（カーソル下の壁を優先、なければ現在の壁でデルタ移動） */
  _openingDragWall(w, sx, sy, drag) {
    const floor = this._floor();
    const moving = (floor.openings || []).find((o) => o.id === drag.id);
    const hitWall = this._wallHitTest(sx, sy, 28, { minLenMM: moving?.widthMM });
    const cur = M.findWall(floor, drag.wallId);
    return dragTargetWall(cur && !M.isWallEdgeRemoved(floor, cur) ? cur : null, hitWall, w);
  }

  /** 家具の上を指していて、建具の壁部分の外なら、建具より家具を優先する */
  _openingYieldsToFurniture(sx, sy, op, wall) {
    const w = this.screenToWorld(sx, sy);
    const onFurniture = (this._floor().furniture || []).some((f) => (
      M.pointInOrientedRect(w, f.x, f.z, f.wMM, f.dMM, f.rotationDeg || 0)));
    if (!onFurniture) return false;
    const a = openingWallAxes(wall, op);
    if (!a) return true;
    const along = (w.x - a.ax) * a.ux + (w.z - a.az) * a.uz;
    const across = (w.x - a.ax) * a.nx + (w.z - a.az) * a.nz;
    return !(along >= a.oStart && along <= a.oEnd && Math.abs(across) <= a.halfT);
  }

  /** 画面上の建具ヒット（最も近いもの） */
  _openingAt(sx, sy) {
    const floor = this._floor();
    const HIT = 14;
    let best = null;
    let bestDist = HIT;
    for (let i = (floor.openings || []).length - 1; i >= 0; i--) {
      const op = floor.openings[i];
      const wall = this._openingWallFor(floor, op);
      if (!wall || this._openingYieldsToFurniture(sx, sy, op, wall)) continue;
      const d = this._openingHitDist(sx, sy, op, wall);
      if (d <= bestDist) {
        bestDist = d;
        best = op;
      }
    }
    return best;
  }

  _toggleDoorFlip(field) {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'opening') return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const o = (floor.openings || []).find((x) => x.id === sel.id);
      const wall = M.findWall(floor, o?.wallId);
      if (o && o.type === 'door' && wall) {
        o[field] = !o[field];
        o.doorFlipV2 = true;
        delete o.flipIO;
      }
    });
    this.onUI();
  }

  _showContextMenu(clientX, clientY) {
    const items = this._getContextMenuItems();
    if (!items.length) return;
    this.ctxMenu.innerHTML = '';
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      if (item.danger) btn.dataset.danger = '1';
      btn.addEventListener('click', () => {
        this._hideContextMenu();
        item.action();
      });
      this.ctxMenu.appendChild(btn);
    }
    this.ctxMenu.hidden = false;
    this.ctxMenu.style.left = `${clientX}px`;
    this.ctxMenu.style.top = `${clientY}px`;
  }

  _hideContextMenu() {
    if (this.ctxMenu) this.ctxMenu.hidden = true;
  }

  _clickStartMeta(sx, sy) {
    return { clickSx: sx, clickSy: sy };
  }

  _revertDrag(d) {
    const floor = this._floor();
    if (d.kind === 'move-opening') {
      const op = (floor.openings || []).find((o) => o.id === d.id);
      if (op) {
        op.offsetMM = d.origOffset;
        if (d.origWallId) op.wallId = d.origWallId;
        if (d.origWallEdgeKey) op.wallEdgeKey = d.origWallEdgeKey;
      }
    } else if (d.kind === 'move-furniture') {
      const f = floor.furniture.find((x) => x.id === d.id);
      if (f) { f.x = d.ox; f.z = d.oz; }
    } else if (d.kind === 'move-stair') {
      const s = (floor.stairs || []).find((x) => x.id === d.id);
      if (s) { s.x = d.ox; s.z = d.oz; }
    } else if (d.kind === 'move-partition') {
      const p = (floor.partitions || []).find((x) => x.id === d.id);
      if (p) { p.x = d.ox; p.z = d.oz; }
    } else if (d.kind === 'rotate-stair') {
      const s = (floor.stairs || []).find((x) => x.id === d.id);
      if (s) s.rotationDeg = d.origRotationDeg;
    } else if (d.kind === 'rotate-furniture') {
      const f = floor.furniture.find((x) => x.id === d.id);
      if (f) f.rotationDeg = d.origRotationDeg;
    } else if (d.kind === 'rotate-partition') {
      const p = (floor.partitions || []).find((x) => x.id === d.id);
      if (p) p.rotationDeg = d.origRotationDeg;
    } else if (d.kind === 'rotate-opening') {
      const op = (floor.openings || []).find((o) => o.id === d.id);
      if (op) op.wallFaceSign = d.origWallFaceSign;
    } else if (d.kind === 'rotate-door') {
      const op = (floor.openings || []).find((o) => o.id === d.id);
      if (op) {
        op.flipLR = d.origFlipLR;
        op.flipUD = d.origFlipUD;
      }
    }
  }

  // ---- ライフサイクル -------------------------------------------------------
  /**
   * 家具アイコンができたときの描き直し。毎回同じ関数を渡すので、待っている間に何度描いても
   * アイコン1つにつき予約は1件で済む（毎回新しい関数を渡すと、描くたびに予約が増えて連鎖的に描き直していた）。
   * いくつ同時にできても、描き直しは次のフレームで1回にまとめる
   */
  _onFurnitureIconReady = () => {
    if (this._iconRedrawRaf) return;
    this._iconRedrawRaf = requestAnimationFrame(() => {
      this._iconRedrawRaf = 0;
      this.draw();
    });
  };

  setActive(on) {
    this.active = on;
    if (on) { this.resize(); this.draw(); }
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    // window の resize と ResizeObserver の両方から呼ばれるので、同じ大きさなら描き直さない
    const dpr = window.devicePixelRatio || 1;
    if (r.width === this.cssW && r.height === this.cssH && dpr === this.dpr
      && this.canvas.width === Math.round(r.width * dpr)) return;
    this.dpr = dpr;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.cssW = r.width;
    this.cssH = r.height;
    if (this.active) this.draw();
  }

  // ---- 座標変換 -------------------------------------------------------------
  worldToScreen(x, z) {
    return { x: x * this.cam.scale + this.cam.panX, y: z * this.cam.scale + this.cam.panY };
  }
  screenToWorld(sx, sy) {
    return { x: (sx - this.cam.panX) / this.cam.scale, z: (sy - this.cam.panY) / this.cam.scale };
  }
  _mouse(e) {
    const r = this.canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  // ---- 全体表示 -------------------------------------------------------------
  zoomFit() {
    const floor = this._floor();
    let b = null;
    const expand = (pt) => {
      if (!b) b = { minX: pt.x, maxX: pt.x, minZ: pt.z, maxZ: pt.z };
      else {
        b.minX = Math.min(b.minX, pt.x); b.maxX = Math.max(b.maxX, pt.x);
        b.minZ = Math.min(b.minZ, pt.z); b.maxZ = Math.max(b.maxZ, pt.z);
      }
    };
    for (const room of floor.rooms) for (const p of room.polygon) expand(p);
    for (const f of floor.furniture) expand({ x: f.x, z: f.z });
    for (const s of (floor.stairs || [])) expand({ x: s.x, z: s.z });
    for (const p of this._siteBoundary()) expand(p);
    const bgBounds = this._bgWorldBounds(this._plan().site?.backgroundImage);
    if (bgBounds) {
      expand({ x: bgBounds.minX, z: bgBounds.minZ });
      expand({ x: bgBounds.maxX, z: bgBounds.maxZ });
    }

    if (!b) b = { minX: -1000, maxX: 11000, minZ: -1000, maxZ: 11000 };
    const pad = 800;
    const w = (b.maxX - b.minX) + pad * 2;
    const h = (b.maxZ - b.minZ) + pad * 2;
    this.cam.scale = Math.max(0.005, Math.min(this.cssW / w, this.cssH / h));
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    this.cam.panX = this.cssW / 2 - cx * this.cam.scale;
    this.cam.panY = this.cssH / 2 - cz * this.cam.scale;
    this.draw();
  }

  // ---- データ取得 -----------------------------------------------------------
  _plan() { return this.store.current(); }
  _floor() { return M.getFloor(this._plan(), this.ui.floorId); }
  _snapDiv() { return this._plan().meta.snapDivisions || 2; }

  // 1つ下の階のフロアを返す（フロア間連動用）
  _lowerFloor() {
    return M.getLowerFloor(this._plan(), this.ui.floorId);
  }

  // ---- 入力 -----------------------------------------------------------------
  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this._onDown(e));
    window.addEventListener('pointermove', (e) => this._onMove(e));
    window.addEventListener('pointerup', (e) => this._onUp(e));
    c.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    // 表示バーの出入りなどでキャンバスの実サイズが変わっても、内部解像度と座標変換を実サイズに合わせ続ける
    // （合わないと描画が伸縮して、クリック位置と描画位置がずれる）
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(c);
    }
    window.addEventListener('keydown', (e) => this._onKey(e));
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') this._space = false; });
  }

  _onWheel(e) {
    if (!this.active) return;
    e.preventDefault();

    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      dx *= 16;
      dy *= 16;
    } else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      dx *= this.cssW;
      dy *= this.cssH;
    }

    if (e.ctrlKey) {
      // Mac トラックパッドのピンチ（ctrlKey + wheel）
      const { sx, sy } = this._mouse(e);
      const before = this.screenToWorld(sx, sy);
      const factor = Math.exp(-dy * 0.01);
      this.cam.scale = Math.max(0.004, Math.min(0.4, this.cam.scale * factor));
      this.cam.panX = sx - before.x * this.cam.scale;
      this.cam.panY = sy - before.z * this.cam.scale;
    } else {
      // 二本指スクロール → パン
      this.cam.panX -= dx;
      this.cam.panY -= dy;
    }
    this.draw();
  }

  _onDown(e) {
    if (!this.active) return;
    if (e.button === 0) this._hideContextMenu();
    this.canvas.setPointerCapture?.(e.pointerId);
    const { sx, sy } = this._mouse(e);

    // 敷地写真：基準線モード
    if (this.ui.bgCalib && e.button === 0 && this._onBgCalibClick(sx, sy)) return;
    // 下絵：水平合わせ／北の指定（右クリックで中止）
    if (this._bgPick && (e.button === 0 || e.button === 2)) {
      this._onBgPickDown(e, sx, sy);
      return;
    }

    const w = this.screenToWorld(sx, sy);
    const tool = this.ui.tool;
    const middle = e.button === 1;

    // 画面移動（pan ツール・中ボタン・スペース）
    if (tool === 'pan' || middle || this._space) {
      this.drag = { kind: 'pan', sx, sy, panX: this.cam.panX, panY: this.cam.panY };
      return;
    }

    // 駐車シミュレーター（入力は parkingSimMode.js が受け持つ）
    if (tool === 'parking') {
      this.parkingSim?.onPointerDown(e, sx, sy, w);
      return;
    }

    // 敷地作図ツール（左クリックで頂点追加・右クリックで直前の頂点を取り消し）
    if (tool === 'site') {
      this._siteToolDown(e, sx, sy, w);
      return;
    }

    // ---- 右クリック ----
    if (e.button === 2) {
      this._hideContextMenu();
      if (tool !== 'select') return;
      if (this.ui.selection) {
        const sel = this.ui.selection;
        // 部屋：追加頂点上なら削除 → 辺上なら頂点挿入（メニューより優先）
        if (sel.kind === 'room') {
          const room = this._floor().rooms.find((r) => r.id === sel.id);
          if (room) {
            const vi = this._vertexHandleAt(room, sx, sy);
            if (vi >= 0 && this._canDeleteVertex(room, vi)) {
              this._deleteRoomVertex(room, vi);
              return;
            }
            const ei = this._edgeAt(room, w);
            if (ei >= 0) {
              this._insertRoomVertex(room, ei, w);
              return;
            }
          }
        }
        // 敷地：頂点上なら削除 → 辺上なら頂点挿入
        if (sel.kind === 'site' && this._hasSite()) {
          const vi = this._siteVertexAt(sx, sy);
          if (vi >= 0) { this._siteRemoveVertex(vi); return; }
          const ei = this._siteEdgeAt(w);
          if (ei >= 0) { this._siteInsertVertex(ei, w); return; }
        }
      }
      // 選択していないパーツの上 → それを選んでメニューを出す（家具はプロパティ欄の寸法も見せる）
      const onSelection = this._isOnSelection(w, sx, sy);
      const hit = this._hitTest(w, sx, sy);
      const current = this.ui.selection;
      const canPick = hit && CONTEXT_MENU_KINDS.has(hit.kind)
        && !(onSelection && current?.kind === 'group')
        && !(hit.kind === current?.kind && hit.id === current?.id)
        && !(hit.kind === 'room' && onSelection);
      if (canPick) {
        this.ui.selection = { kind: hit.kind, id: hit.id };
        this.hoverVertex = null;
        this.hoverEdge = null;
        this.hoverWallKey = null;
        this.onUI();
        this.draw();
        if (hit.kind === 'furniture') {
          document.getElementById('props-pane')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        this._showContextMenu(e.clientX, e.clientY);
        return;
      }
      // 選択済みパーツ上 → コンテキストメニュー
      if (onSelection) {
        if (this.ui.selection?.kind === 'furniture') {
          document.getElementById('props-pane')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        this._showContextMenu(e.clientX, e.clientY);
        return;
      }
      return;
    }

    if (e.button !== 0) return;

    // ---- 各ツールのアクション ----
    if (tool === 'room') {
      const sp = M.snapPoint(w, this._snapDiv());
      this.drag = { kind: 'room', start: sp, cur: sp };
      return;
    }
    if (tool === 'furniture') {
      this._placeFurniture(M.snapPoint(w, this._snapDiv()));
      return;
    }
    if (tool === 'stair') {
      this._placeStair(w);
      return;
    }
    if (tool === 'opening') {
      this._placeOpening(w, sx, sy);
      return;
    }

    // ---- select ツール ----
    // 家具・階段の回転ハンドル（選択前でも掴める。複数選択の操作中は使わない）
    if (!e.shiftKey && this.ui.selection?.kind !== 'group') {
      const stairRH = this._stairAtRotateHandle(sx, sy);
      if (stairRH) {
        this.ui.selection = { kind: 'stair', id: stairRH.id };
        this.hoverVertex = null;
        this.hoverEdge = null;
        this.hoverWallKey = null;
        this.onUI();
        this.drag = {
          kind: 'rotate-stair',
          id: stairRH.id,
          centerW: { x: stairRH.x, z: stairRH.z },
          origRotationDeg: stairRH.rotationDeg || 0,
        };
        this.draw();
        return;
      }
      const furnRH = this._furnitureAtRotateHandle(sx, sy);
      if (furnRH) {
        this.ui.selection = { kind: 'furniture', id: furnRH.id };
        this.hoverVertex = null;
        this.hoverEdge = null;
        this.hoverWallKey = null;
        this.onUI();
        this.drag = {
          kind: 'rotate-furniture',
          id: furnRH.id,
          centerW: { x: furnRH.x, z: furnRH.z },
          origRotationDeg: furnRH.rotationDeg || 0,
        };
        this.draw();
        return;
      }
      const partRH = this._partitionAtRotateHandle(sx, sy);
      if (partRH) {
        this.ui.selection = { kind: 'partition', id: partRH.id };
        this.hoverVertex = null;
        this.hoverEdge = null;
        this.hoverWallKey = null;
        this.onUI();
        this.drag = {
          kind: 'rotate-partition',
          id: partRH.id,
          centerW: { x: partRH.x, z: partRH.z },
          origRotationDeg: partRH.rotationDeg || 0,
        };
        this.draw();
        return;
      }
    }

    // Opening 選択中 → 端点ドラッグ（幅調整）→ 移動ドラッグ
    if (this.ui.selection?.kind === 'opening') {
      const flr = this._floor();
      const op = (flr.openings || []).find((o) => o.id === this.ui.selection.id);
      if (op) {
        const wall = this._openingWallFor(flr, op);
        if (wall && op.type === 'door') {
          if (this._doorRotateHandleHit(op, wall, sx, sy)) {
            const g = this._doorLayout(wall, op);
            this.drag = {
              kind: 'rotate-door', id: op.id, wallId: wall.id,
              centerW: { ...g.centerW },
              origFlipLR: op.flipLR,
              origFlipUD: op.flipUD,
            };
            return;
          }
        }
        if (wall && op.type !== 'door' && op.type !== 'maguchi'
          && this._openingRotateHandleHit(op, wall, sx, sy)) {
          const g = this._openingRotateLayout(wall, op);
          this.drag = {
            kind: 'rotate-opening',
            id: op.id,
            wallId: wall.id,
            centerW: g ? { ...g.centerW } : null,
            origWallFaceSign: op.wallFaceSign ?? 1,
          };
          return;
        }
        if (wall) {
          const handle = this._openingHandleAt(op, wall, sx, sy);
          if (handle) {
            const lenMM = Math.hypot(wall.end.x - wall.start.x, wall.end.z - wall.start.z);
            const oStart = op.offsetMM - op.widthMM / 2;
            const oEnd = op.offsetMM + op.widthMM / 2;
            this.drag = {
              kind: 'resize-opening',
              id: op.id,
              wallId: wall.id,
              end: handle,
              fixedStartMM: oStart,
              fixedEndMM: oEnd,
              wallLenMM: lenMM,
            };
            return;
          }
        }
        if (wall) {
          if (this._openingHitDist(sx, sy, op, wall) <= 15
            && !this._openingYieldsToFurniture(sx, sy, op, wall)) {
            this.drag = {
              kind: 'move-opening', id: op.id, wallId: wall.id,
              startW: w, origOffset: op.offsetMM,
              origWallId: op.wallId,
              origWallEdgeKey: op.wallEdgeKey,
              ...this._clickStartMeta(sx, sy),
            };
            return;
          }
        }
      }
    }

    // 家具選択中 → 回転ハンドル → 移動ドラッグ
    if (this.ui.selection?.kind === 'furniture') {
      const f = (this._floor().furniture || []).find((x) => x.id === this.ui.selection.id);
      if (f) {
        if (this._furnitureRotateHandleHit(f, sx, sy)) {
          this.drag = {
            kind: 'rotate-furniture',
            id: f.id,
            centerW: { x: f.x, z: f.z },
            origRotationDeg: f.rotationDeg || 0,
          };
          return;
        }
        if (this._furnitureScreenHit(sx, sy, f)) {
          this.drag = {
            kind: 'move-furniture', id: f.id, startW: w, ox: f.x, oz: f.z,
            ...this._clickStartMeta(sx, sy),
          };
          return;
        }
      }
    }

    // 階段選択中 → 回転ハンドル → 辺平行移動 → 移動ドラッグ
    if (this.ui.selection?.kind === 'stair') {
      const s = (this._floor().stairs || []).find((x) => x.id === this.ui.selection.id);
      if (s) {
        if (this._stairRotateHandleHit(s, sx, sy)) {
          this.drag = {
            kind: 'rotate-stair',
            id: s.id,
            centerW: { x: s.x, z: s.z },
            origRotationDeg: s.rotationDeg || 0,
          };
          return;
        }
        const ei = this._stairEdgeAt(s, w);
        if (ei >= 0) {
          this.drag = {
            kind: 'move-stair-edge',
            id: s.id,
            edgeIndex: ei,
            startW: w,
            orig: {
              x: s.x, z: s.z,
              widthMM: s.widthMM, depthMM: s.depthMM,
              rotationDeg: s.rotationDeg || 0,
            },
          };
          return;
        }
        if (M.pointOnStair(w, s)) {
          this.drag = {
            kind: 'move-stair', id: s.id, startW: w, ox: s.x, oz: s.z,
            ...this._clickStartMeta(sx, sy),
          };
          return;
        }
      }
    }

    // 追加壁選択中 → 回転ハンドル → 移動ドラッグ
    if (this.ui.selection?.kind === 'partition') {
      const p = (this._floor().partitions || []).find((x) => x.id === this.ui.selection.id);
      if (p) {
        if (this._partitionRotateHandleHit(p, sx, sy)) {
          this.drag = {
            kind: 'rotate-partition',
            id: p.id,
            centerW: { x: p.x, z: p.z },
            origRotationDeg: p.rotationDeg || 0,
          };
          return;
        }
        const end = this._partitionEndHandleAt(p, sx, sy);
        if (end) {
          this._startPartitionResize(p, end, w);
          return;
        }
        if (this._partitionHitDist(sx, sy, p) <= 16 && this._openingAt(sx, sy)?.wallId !== p.id) {
          this.drag = {
            kind: 'move-partition', id: p.id, startW: w, ox: p.x, oz: p.z,
            ...this._clickStartMeta(sx, sy),
          };
          return;
        }
      }
    }

    // 部屋選択中 → Shift+壁クリックで壁選択 / 頂点・辺ドラッグ
    if (this.ui.selection?.kind === 'room') {
      const room = this._floor().rooms.find((r) => r.id === this.ui.selection.id);
      if (room) {
        if (e.shiftKey) {
          const wall = this._wallHitTest(sx, sy);
          if (wall) {
            this._selectWall(wall, true);
            this.draw();
            return;
          }
        }
        const vi = this._vertexHandleAt(room, sx, sy);
        if (vi >= 0) {
          this.drag = { kind: 'vertex', roomId: room.id, index: vi };
          return;
        }
        const ei = this._edgeAt(room, w);
        if (ei >= 0) {
          const poly = room.polygon;
          this.drag = {
            kind: 'move-edge',
            roomId: room.id,
            idxA: ei,
            idxB: (ei + 1) % poly.length,
            startW: w,
            origA: { ...poly[ei] },
            origB: { ...poly[(ei + 1) % poly.length] },
          };
          return;
        }
      }
    }

    // 敷地選択中 → 頂点・辺ドラッグ（壁など他の要素より優先）
    if (this.ui.selection?.kind === 'site' && this._siteStartDrag(sx, sy, w)) return;

    const opPick = this._openingAt(sx, sy);
    const hit = opPick
      ? { kind: 'opening', id: opPick.id }
      : this._hitTest(w, sx, sy);
    // Shift+クリック → 部屋・家具・階段・追加壁を複数選択に足す / 外す
    if (e.shiftKey && tool === 'select' && hit && GROUP_KINDS.has(hit.kind)) {
      this._toggleGroupItem(hit);
      this.hoverVertex = null;
      this.hoverEdge = null;
      this.hoverWallKey = null;
      this.onUI();
      this.draw();
      return;
    }
    // 複数選択のどれかを掴む → まとめて移動
    if (hit && this.ui.selection?.kind === 'group'
      && this.ui.selection.items.some((it) => it.kind === hit.kind && it.id === hit.id)) {
      const floor = this._floor();
      this.drag = {
        kind: 'move-group',
        startW: w,
        grabbed: { kind: hit.kind, id: hit.id },
        items: this._groupMoveItems(floor, this.ui.selection.items),
        origFloor: JSON.stringify(floor),
      };
      return;
    }
    if (hit?.kind === 'wall') {
      this._selectWall(hit.wall, e.shiftKey);
      this.hoverVertex = null;
      this.hoverEdge = null;
      this.hoverWallKey = M.wallEdgeKeyFromWall(hit.wall);
      this.onUI();
      this.draw();
      return;
    }
    this.ui.selection = hit;
    this.hoverVertex = null;
    this.hoverEdge = null;
    this.hoverWallKey = null;
    this.onUI();
    if (hit) {
      if (hit.kind === 'furniture') {
        const f = this._floor().furniture.find((x) => x.id === hit.id);
        if (f) {
          if (this._furnitureRotateHandleHit(f, sx, sy)) {
            this.drag = {
              kind: 'rotate-furniture',
              id: f.id,
              centerW: { x: f.x, z: f.z },
              origRotationDeg: f.rotationDeg || 0,
            };
          } else {
            this.drag = {
              kind: 'move-furniture', id: hit.id, startW: w, ox: f.x, oz: f.z,
              ...this._clickStartMeta(sx, sy),
            };
          }
        }
      } else if (hit.kind === 'stair') {
        const s = (this._floor().stairs || []).find((x) => x.id === hit.id);
        if (s) {
          if (this._stairRotateHandleHit(s, sx, sy)) {
            this.drag = {
              kind: 'rotate-stair',
              id: s.id,
              centerW: { x: s.x, z: s.z },
              origRotationDeg: s.rotationDeg || 0,
            };
          } else {
            this.drag = {
              kind: 'move-stair', id: hit.id, startW: w, ox: s.x, oz: s.z,
              ...this._clickStartMeta(sx, sy),
            };
          }
        }
      } else if (hit.kind === 'partition') {
        const p = (this._floor().partitions || []).find((x) => x.id === hit.id);
        if (p) {
          if (this._partitionRotateHandleHit(p, sx, sy)) {
            this.drag = {
              kind: 'rotate-partition',
              id: p.id,
              centerW: { x: p.x, z: p.z },
              origRotationDeg: p.rotationDeg || 0,
            };
          } else {
            this.drag = {
              kind: 'move-partition', id: hit.id, startW: w, ox: p.x, oz: p.z,
              ...this._clickStartMeta(sx, sy),
            };
          }
        }
      } else if (hit.kind === 'opening') {
        const op = (this._floor().openings || []).find((x) => x.id === hit.id);
        const wall = op ? this._openingWallFor(this._floor(), op) : null;
        if (op && wall) {
          this.drag = {
            kind: 'move-opening', id: hit.id, wallId: wall.id,
            startW: w, origOffset: op.offsetMM,
            origWallId: op.wallId,
            origWallEdgeKey: op.wallEdgeKey,
            ...this._clickStartMeta(sx, sy),
          };
        }
      } else if (hit.kind === 'room') {
        this.drag = { kind: 'move-room', id: hit.id, startW: w };
      } else if (hit.kind === 'site') {
        this._siteStartDrag(sx, sy, w);
      }
    } else if (tool === 'select') {
      this.drag = {
        kind: 'marquee',
        sx, sy, ex: sx, ey: sy,
        additive: e.shiftKey,
      };
      if (!e.shiftKey) this.ui.selection = null;
    }
    this.draw();
  }

  _onMove(e) {
    if (!this.active) return;
    const { sx, sy } = this._mouse(e);
    const w = this.screenToWorld(sx, sy);
    const d = this.drag;

    if (!d && this._bgPick) {
      this.canvas.style.cursor = 'crosshair';
      this._bgPick.cur = w;
      if (this._bgPick.p1) this.draw();
      return;
    }
    if (!d && this.ui.tool === 'parking') { this.parkingSim?.onPointerMove(e, sx, sy, w); return; }
    if (!d && this.ui.tool === 'site') { this._siteToolMove(e, w); return; }
    if (!d) { this._updateHover(sx, sy); return; }

    if (d.kind === 'site-vertex' || d.kind === 'site-edge' || d.kind === 'site-move') {
      this._siteDragMove(d, w, e);
      return;
    }

    // 元に戻す用に、フロアを書き換える前の状態を控える（確定は _commitFloorDrag）
    if (FLOOR_DRAG_KINDS.has(d.kind) && !d.origFloor) d.origFloor = JSON.stringify(this._floor());

    if (d.kind === 'vertex') {
      const floor = this._floor();
      const room = floor.rooms.find((x) => x.id === d.roomId);
      if (room && room.polygon[d.index]) {
        const pt = room.polygon[d.index];
        room.polygon[d.index] = { ...M.snapPoint(w, this._snapDiv()), userAdded: pt.userAdded };
        M.rebuildFloorWalls(floor, this._plan());
        this.draw();
      }
      return;
    }

    if (d.kind === 'move-edge') {
      const floor = this._floor();
      const room = floor.rooms.find((x) => x.id === d.roomId);
      if (room) {
        const dx = M.snap(w.x - d.startW.x, this._snapDiv());
        const dz = M.snap(w.z - d.startW.z, this._snapDiv());
        room.polygon[d.idxA] = { x: d.origA.x + dx, z: d.origA.z + dz, userAdded: d.origA.userAdded };
        room.polygon[d.idxB] = { x: d.origB.x + dx, z: d.origB.z + dz, userAdded: d.origB.userAdded };
        M.rebuildFloorWalls(floor, this._plan());
        this.draw();
      }
      return;
    }

    if (d.kind === 'move-group') {
      const dx = M.snap(w.x - d.startW.x, this._snapDiv());
      const dz = M.snap(w.z - d.startW.z, this._snapDiv());
      if (dx === (d.dx || 0) && dz === (d.dz || 0)) return;
      d.dx = dx;
      d.dz = dz;
      d.moved = dx !== 0 || dz !== 0;
      const floor = this._floor();
      Object.assign(floor, JSON.parse(d.origFloor));
      M.translateFloorItems(floor, d.items, dx, dz, this._plan());
      this.draw();
      return;
    }

    if (d.kind === 'pan') {
      this.cam.panX = d.panX + (sx - d.sx);
      this.cam.panY = d.panY + (sy - d.sy);
      this.draw();
      return;
    }

    if (d.kind === 'marquee') {
      d.ex = sx;
      d.ey = sy;
      this.draw();
      return;
    }
    if (d.kind === 'room') {
      d.cur = M.snapPoint(w, this._snapDiv());
      this.draw();
      return;
    }
    if (d.kind === 'move-furniture') {
      const f = this._floor().furniture.find((x) => x.id === d.id);
      if (f) {
        let nx = d.ox + (w.x - d.startW.x);
        let nz = d.oz + (w.z - d.startW.z);
        if (this.ui.furnitureWallMagnet !== false) {
          ({ x: nx, z: nz } = _snapFurnitureToWalls(nx, nz, f, this._floor()));
        }
        f.x = nx;
        f.z = nz;
        this.draw();
      }
      return;
    }
    if (d.kind === 'move-stair-edge') {
      const s = (this._floor().stairs || []).find((x) => x.id === d.id);
      if (s) this._applyStairEdgeDrag(s, d.edgeIndex, d.startW, w, d.orig);
      this.draw();
      return;
    }
    if (d.kind === 'rotate-furniture') {
      const f = this._floor().furniture.find((x) => x.id === d.id);
      if (f) {
        f.rotationDeg = this._isFreeRotateFurniture(f)
          ? this._freeRotationDeg(d.centerW, w, e.shiftKey)
          : this._snapOrientedRotationDeg(d.centerW, w);
        const g = this._furnitureRotateLayout(f);
        d.tempHandleW = g ? { ...g.handleW } : null;
        this.draw();
      }
      return;
    }
    if (d.kind === 'rotate-opening') {
      const floor = this._floor();
      const op = (floor.openings || []).find((x) => x.id === d.id);
      const wall = M.findWall(floor, d.wallId);
      if (op && wall) {
        this._applyOpeningWallFaceSnap(op, wall, d.centerW, w);
        const g = this._openingRotateLayout(wall, op);
        d.tempHandleW = g ? { ...g.handleW } : null;
        this.draw();
      }
      return;
    }
    if (d.kind === 'rotate-stair') {
      const s = (this._floor().stairs || []).find((x) => x.id === d.id);
      if (s) {
        s.rotationDeg = this._snapStairRotationDeg(d.centerW, w);
        const g = this._stairRotateLayout(s);
        d.tempHandleW = g ? { ...g.handleW } : null;
        this.draw();
      }
      return;
    }
    if (d.kind === 'rotate-partition') {
      const p = (this._floor().partitions || []).find((x) => x.id === d.id);
      if (p) {
        p.rotationDeg = this._partitionRotationDegFromHandle(d.centerW, w);
        const g = this._partitionRotateLayout(p);
        d.tempHandleW = g ? { ...g.handleW } : null;
        this.draw();
      }
      return;
    }
    if (d.kind === 'resize-partition') {
      const floor = this._floor();
      const p = this._restorePartitionResize(floor, d);
      if (p) {
        const raw = (w.x - d.fixed.x) * d.ux + (w.z - d.fixed.z) * d.uz - d.grab;
        M.resizePartitionEnd(floor, p, d.end, M.snap(raw, this._snapDiv()));
        this.draw();
      }
      return;
    }
    if (d.kind === 'move-stair') {
      const s = (this._floor().stairs || []).find((x) => x.id === d.id);
      if (s) {
        const moved = { x: d.ox + (w.x - d.startW.x), z: d.oz + (w.z - d.startW.z) };
        Object.assign(s, M.snapStairCenter(moved, s, this._snapDiv()));
        this.draw();
      }
      return;
    }
    if (d.kind === 'move-partition') {
      const p = (this._floor().partitions || []).find((x) => x.id === d.id);
      if (p) {
        p.x = M.snap(d.ox + (w.x - d.startW.x), this._snapDiv());
        p.z = M.snap(d.oz + (w.z - d.startW.z), this._snapDiv());
        this.draw();
      }
      return;
    }
    if (d.kind === 'move-opening') {
      const floor = this._floor();
      const op = (floor.openings || []).find((o) => o.id === d.id);
      const target = this._openingDragWall(w, sx, sy, d);
      if (!op || !target) return;
      const { wall, mode } = target;
      const wdx = wall.end.x - wall.start.x, wdz = wall.end.z - wall.start.z;
      const wlen = Math.hypot(wdx, wdz);
      if (wlen < 1) return;
      const ux = wdx / wlen, uz = wdz / wlen;
      const from = M.findWall(floor, d.wallId) || wall;
      const rawMM = mode === 'delta'
        ? dragOpeningOffset(from, d.baseOffset ?? d.origOffset, d.startW, w, wall)
        : (w.x - wall.start.x) * ux + (w.z - wall.start.z) * uz;
      const offsetMM = M.snap(rawMM, this._snapDiv());
      const wallChanged = this._applyOpeningToWall(op, wall, w, { offsetMM });
      d.wallId = wall.id;
      // origOffset は取り消し用に残し、移動の基準は baseOffset に持つ
      if (wallChanged) {
        d.startW = { x: w.x, z: w.z };
        d.baseOffset = op.offsetMM;
      }
      this.draw();
      return;
    }
    if (d.kind === 'rotate-door') {
      const floor = this._floor();
      const op = (floor.openings || []).find((o) => o.id === d.id);
      const wall = M.findWall(floor, d.wallId);
      if (op && wall) {
        this._applyDoorRotationSnap(op, wall, d.centerW, w);
        const g = this._doorLayout(wall, op);
        if (g) d.tempHandleW = { ...g.handleW };
        this.draw();
      }
      return;
    }
    if (d.kind === 'resize-opening') {
      const floor = this._floor();
      const op = (floor.openings || []).find((o) => o.id === d.id);
      const wall = M.findWall(floor, d.wallId);
      if (op && wall) {
        const wdx = wall.end.x - wall.start.x, wdz = wall.end.z - wall.start.z;
        const wlen = d.wallLenMM || Math.hypot(wdx, wdz);
        const ux = wdx / wlen, uz = wdz / wlen;
        const distMM = (w.x - wall.start.x) * ux + (w.z - wall.start.z) * uz;
        const snapped = M.snap(distMM, this._snapDiv());
        const MIN_W = 100;
        if (d.end === 'start') {
          const newStart = Math.max(0, Math.min(d.fixedEndMM - MIN_W, snapped));
          op.widthMM = d.fixedEndMM - newStart;
          op.offsetMM = (newStart + d.fixedEndMM) / 2;
        } else {
          const newEnd = Math.min(wlen, Math.max(d.fixedStartMM + MIN_W, snapped));
          op.widthMM = newEnd - d.fixedStartMM;
          op.offsetMM = (d.fixedStartMM + newEnd) / 2;
        }
        this.draw();
      }
      return;
    }
    if (d.kind === 'move-room') {
      const floor = this._floor();
      const room = floor.rooms.find((x) => x.id === d.id);
      if (room) {
        const dx = M.snap(w.x - d.startW.x, this._snapDiv());
        const dz = M.snap(w.z - d.startW.z, this._snapDiv());
        if (dx !== (d.lastDx || 0) || dz !== (d.lastDz || 0)) {
          room.polygon = M.translatePolygon(room.polygon, dx - (d.lastDx || 0), dz - (d.lastDz || 0));
          d.lastDx = dx; d.lastDz = dz;
          M.rebuildFloorWalls(floor, this._plan());
          this.draw();
        }
      }
      return;
    }
  }

  _onUp(e) {
    if (!this.drag) {
      if (this.ui.tool === 'parking') this.parkingSim?.onPointerUp(e);
      return;
    }
    const d = this.drag;
    const { sx, sy } = this._mouse(e);

    // 左クリック短押し（ほぼ移動なし）→ 移動として扱わない
    if (d.clickSx != null && Math.hypot(sx - d.clickSx, sy - d.clickSy) < 6) {
      this._revertDrag(d);
      this.drag = null;
      this.draw();
      return;
    }

    this.drag = null;

    if (d.kind === 'move-group') {
      if (!d.moved) {
        // 動かさずに離した → 掴んだものだけの選択にする
        this.ui.selection = d.grabbed;
        this.onUI();
        this.draw();
        return;
      }
      // ドラッグ前に戻してから 1 回の操作として適用する（元に戻すで一度に戻せるように）
      const floor = this._floor();
      Object.assign(floor, JSON.parse(d.origFloor));
      this.store.update((plan) => {
        M.translateFloorItems(M.getFloor(plan, this.ui.floorId), d.items, d.dx, d.dz, plan);
      });
      return;
    }

    if (d.kind === 'marquee') {
      const inside = this._groupItemsInMarquee(d.sx, d.sy, d.ex, d.ey);
      const keys = this._wallsInMarquee(d.sx, d.sy, d.ex, d.ey);
      // 部屋を丸ごと囲んだら複数選択。部屋を囲まず壁に触れただけなら、これまでどおり壁の選択
      if (inside.some((it) => it.kind === 'room') || (inside.length && !keys.length)) {
        this._setGroupSelection(d.additive ? [...this._groupItemsOfSelection(), ...inside] : inside);
        this.onUI();
        this.draw();
        return;
      }
      if (keys.length) {
        if (d.additive && this.ui.selection?.kind === 'wall') {
          const merged = new Set(this.ui.selection.edgeKeys);
          for (const k of keys) merged.add(k);
          this.ui.selection = { kind: 'wall', edgeKeys: [...merged] };
        } else {
          this.ui.selection = { kind: 'wall', edgeKeys: keys };
        }
        this.onUI();
      }
      this.draw();
      return;
    }

    if (d.kind === 'resize-partition') {
      const floor = this._floor();
      const cur = (floor.partitions || []).find((x) => x.id === d.id);
      const len = cur?.lengthMM;
      // 履歴に「ドラッグ前」を残すため、一度戻してから update で確定する
      this._restorePartitionResize(floor, d);
      if (len && len !== d.orig.lengthMM) {
        this.store.update((plan) => {
          const fl = M.getFloor(plan, this.ui.floorId);
          const p = fl.partitions.find((x) => x.id === d.id);
          if (p) M.resizePartitionEnd(fl, p, d.end, len);
        });
      }
      this.draw();
      return;
    }

    if (d.kind === 'site-vertex' || d.kind === 'site-edge' || d.kind === 'site-move') {
      this._commitSiteDrag(d);
      return;
    }

    if (d.kind === 'room') {
      const a = d.start, b = d.cur;
      if (Math.abs(a.x - b.x) >= 100 && Math.abs(a.z - b.z) >= 100) {
        this._createRoom(a, b);
      } else {
        this.draw();
      }
      return;
    }
    if (FLOOR_DRAG_KINDS.has(d.kind)) this._commitFloorDrag(d);
  }

  /**
   * フロアを直接書き換えながら進めたドラッグを確定する。
   * store.update は呼んだ時点の状態を履歴に積むので、一度ドラッグ前に戻してから適用する
   */
  _commitFloorDrag(d) {
    if (!d.origFloor) { this.draw(); return; } // 一度も動かしていない
    const floor = this._floor();
    if (d.kind === 'rotate-stair') {
      const s = (floor.stairs || []).find((x) => x.id === d.id);
      if (s && s.rotationDeg !== d.origRotationDeg) Object.assign(s, M.snapStairCenter(s, s, this._snapDiv()));
    }
    if (d.kind === 'move-stair' || d.kind === 'move-stair-edge' || d.kind === 'rotate-stair') {
      M.syncStairWallOpenings(floor, this._plan());
    }
    const result = JSON.stringify(floor);
    // 結果が変わらないドラッグは履歴に積まない（空の「元に戻す」を作らない）
    if (result === d.origFloor) { this.draw(); return; }
    Object.assign(floor, JSON.parse(d.origFloor));
    this.store.update((plan) => {
      Object.assign(M.getFloor(plan, this.ui.floorId), JSON.parse(result));
    });
  }

  _onKey(e) {
    if (!this.active) return;
    const tag = (e.target?.tagName) || '';
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag) || e.target?.isContentEditable) return;
    if (e.code === 'Space') { this._space = true; }
    if (this._bgPick && e.key === 'Escape') { this.cancelBgPick(); e.preventDefault(); return; }
    if (this.ui.tool === 'site') {
      if (this._siteDraft) {
        if (e.key === 'Enter') { this.finishSiteDraft(); e.preventDefault(); return; }
        if (e.key === 'Escape') { this.cancelSiteDraft(); e.preventDefault(); return; }
        if (e.key === 'Backspace' || e.key === 'Delete') { this._siteUndoLastPoint(); e.preventDefault(); return; }
      } else if (e.key === 'Escape' && this.ui.setTool) {
        this.ui.setTool('select');
        return;
      }
    }
    const sel = this.ui.selection;
    if (!sel) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      this._deleteSelection();
      e.preventDefault();
    } else if (e.key === 'r' || e.key === 'R') {
      if (sel.kind === 'furniture') this.rotateSelectedFurniture(90);
      else if (sel.kind === 'stair') this.rotateSelectedStair(90);
      else if (sel.kind === 'partition') this.rotateSelectedPartition(45);
    }
  }

  // ---- ヒットテスト ---------------------------------------------------------
  /**
   * @param {{minLenMM?: number}|null} [partitions] 指定すると、この長さ以上の追加壁も対象にする（建具の配置・移動用）。
   *   同じ距離なら部屋の壁を優先する
   */
  _wallHitTest(sx, sy, hitPx = 16, partitions = null) {
    const floor = this._floor();
    let best = null;
    let bestDist = hitPx;
    for (const wall of floor.walls) {
      if (M.isWallEdgeRemoved(floor, wall)) continue;
      const sa = this.worldToScreen(wall.start.x, wall.start.z);
      const sb = this.worldToScreen(wall.end.x, wall.end.z);
      const d = ptSegDistScreen(sx, sy, sa, sb);
      if (d <= bestDist) {
        bestDist = d;
        best = wall;
      }
    }
    if (partitions) {
      for (const p of floor.partitions || []) {
        if (p.lengthMM < (partitions.minLenMM || 0)) continue;
        const wall = M.partitionWall(floor, p);
        const sa = this.worldToScreen(wall.start.x, wall.start.z);
        const sb = this.worldToScreen(wall.end.x, wall.end.z);
        const d = ptSegDistScreen(sx, sy, sa, sb);
        if (d <= hitPx && (!best || d < bestDist)) {
          bestDist = d;
          best = wall;
        }
      }
    }
    return best;
  }

  _wallsInMarquee(sx0, sy0, sx1, sy1) {
    const floor = this._floor();
    const seen = new Set();
    const keys = [];
    for (const wall of floor.walls) {
      if (M.isWallEdgeRemoved(floor, wall)) continue;
      const key = M.wallEdgeKeyFromWall(wall);
      if (seen.has(key)) continue;
      const sa = this.worldToScreen(wall.start.x, wall.start.z);
      const sb = this.worldToScreen(wall.end.x, wall.end.z);
      if (segIntersectsRect(sa.x, sa.y, sb.x, sb.y, sx0, sy0, sx1, sy1)) {
        seen.add(key);
        keys.push(key);
      }
    }
    return keys;
  }

  /** 今の選択を、複数選択の要素の配列にする（複数選択に足すときの元） */
  _groupItemsOfSelection() {
    const sel = this.ui.selection;
    if (sel?.kind === 'group') return sel.items.slice();
    return sel && GROUP_KINDS.has(sel.kind) ? [{ kind: sel.kind, id: sel.id }] : [];
  }

  /** 要素の配列を選択にする（重複は除く。0 個なら解除、1 個なら通常の選択） */
  _setGroupSelection(items) {
    const seen = new Set();
    const unique = items.filter((it) => {
      const key = `${it.kind}:${it.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (unique.length === 0) this.ui.selection = null;
    else if (unique.length === 1) this.ui.selection = unique[0];
    else this.ui.selection = { kind: 'group', items: unique };
  }

  _toggleGroupItem(hit) {
    const items = this._groupItemsOfSelection();
    const idx = items.findIndex((it) => it.kind === hit.kind && it.id === hit.id);
    if (idx >= 0) items.splice(idx, 1);
    else items.push({ kind: hit.kind, id: hit.id });
    this._setGroupSelection(items);
  }

  /** 複数選択の要素の外形（世界座標） */
  _groupItemOutline(floor, it) {
    if (it.kind === 'room') return floor.rooms.find((x) => x.id === it.id)?.polygon || null;
    if (it.kind === 'furniture') {
      const f = floor.furniture.find((x) => x.id === it.id);
      return f ? this._furnitureCorners(f) : null;
    }
    if (it.kind === 'stair') {
      const s = (floor.stairs || []).find((x) => x.id === it.id);
      return s ? M.stairOutlinePolygon(s) : null;
    }
    const p = (floor.partitions || []).find((x) => x.id === it.id);
    return p ? this._partitionCorners(p) : null;
  }

  /** 範囲ドラッグの枠に丸ごと入っている部屋・家具・階段・追加壁 */
  _groupItemsInMarquee(sx0, sy0, sx1, sy1) {
    const floor = this._floor();
    const a = this.screenToWorld(Math.min(sx0, sx1), Math.min(sy0, sy1));
    const b = this.screenToWorld(Math.max(sx0, sx1), Math.max(sy0, sy1));
    const list = [
      ...floor.rooms.map((x) => ({ kind: 'room', id: x.id })),
      ...floor.furniture.map((x) => ({ kind: 'furniture', id: x.id })),
      ...(floor.stairs || []).map((x) => ({ kind: 'stair', id: x.id })),
      ...(floor.partitions || []).map((x) => ({ kind: 'partition', id: x.id })),
    ];
    return list.filter((it) => {
      const outline = this._groupItemOutline(floor, it);
      return outline?.length && outline.every((p) => p.x >= a.x && p.x <= b.x && p.z >= a.z && p.z <= b.z);
    });
  }

  /** 実際に動かす要素。選択した部屋の中にある家具・階段・追加壁も一緒に動かす */
  _groupMoveItems(floor, items) {
    const rooms = floor.rooms.filter((r) => items.some((it) => it.kind === 'room' && it.id === r.id));
    const inSelectedRoom = (pt) => rooms.some((r) => M.pointInPolygon(pt, r.polygon));
    const out = items.slice();
    const add = (kind, list, pointOf) => {
      for (const o of list || []) {
        if (out.some((it) => it.kind === kind && it.id === o.id)) continue;
        if (inSelectedRoom(pointOf(o))) out.push({ kind, id: o.id });
      }
    };
    add('furniture', floor.furniture, (f) => ({ x: f.x, z: f.z }));
    add('stair', floor.stairs, (s) => M.stairProbePoint(s));
    add('partition', floor.partitions, (p) => ({ x: p.x, z: p.z }));
    return out;
  }

  _selectWall(wall, additive = false) {
    const key = M.wallEdgeKeyFromWall(wall);
    if (additive && this.ui.selection?.kind === 'wall') {
      const keys = [...this.ui.selection.edgeKeys];
      const idx = keys.indexOf(key);
      if (idx >= 0) keys.splice(idx, 1);
      else keys.push(key);
      this.ui.selection = keys.length ? { kind: 'wall', edgeKeys: keys } : null;
    } else {
      this.ui.selection = { kind: 'wall', edgeKeys: [key] };
    }
    this.onUI();
  }

  _isWallMountedFurn(f) {
    return !!(f?.wallMounted || isWallMountedFurniture(f));
  }

  _furnitureHitPadPx(f) {
    return this._isWallMountedFurn(f) ? 26 : 10;
  }

  _furnitureScreenHit(sx, sy, f) {
    if (!f) return false;
    if (this._furnitureRotateHandleHit(f, sx, sy)) return true;
    const w = this.screenToWorld(sx, sy);
    const padMM = this._furnitureHitPadPx(f) / this.cam.scale;
    return M.pointInOrientedRect(
      w, f.x, f.z,
      f.wMM + padMM * 2,
      f.dMM + padMM * 2,
      f.rotationDeg || 0,
    );
  }

  _furnitureAt(sx, sy) {
    const items = this._floor().furniture || [];
    for (let i = items.length - 1; i >= 0; i--) {
      const f = items[i];
      if (!this._isWallMountedFurn(f)) continue;
      if (this._furnitureScreenHit(sx, sy, f)) return f;
    }
    for (let i = items.length - 1; i >= 0; i--) {
      if (this._furnitureScreenHit(sx, sy, items[i])) return items[i];
    }
    return null;
  }

  _hitTest(w, sx, sy) {
    const floor = this._floor();
    // 家具優先（壁吊りはキッチン等と重なっても選択しやすくする）
    const furnHit = this._furnitureAt(sx, sy);
    if (furnHit) return { kind: 'furniture', id: furnHit.id };
    // 階段
    for (let i = (floor.stairs || []).length - 1; i >= 0; i--) {
      const s = floor.stairs[i];
      if (M.pointOnStair(w, s)) {
        return { kind: 'stair', id: s.id };
      }
    }
    // 追加壁に付いた建具は、下の追加壁より優先する
    const onPartition = this._openingAt(sx, sy);
    if (onPartition && M.isPartitionOpening(onPartition)) return { kind: 'opening', id: onPartition.id };
    // 追加壁
    const part = this._partitionAt(sx, sy);
    if (part) return { kind: 'partition', id: part.id };
    // 建具（窓・ドア — 記号の描画範囲で判定）
    const op = this._openingAt(sx, sy);
    if (op) return { kind: 'opening', id: op.id };
    // 壁（部屋より優先 — 画面上の距離で判定）
    const wall = this._wallHitTest(sx, sy);
    if (wall) return { kind: 'wall', wall };
    // 部屋
    for (let i = (floor.rooms || []).length - 1; i >= 0; i--) {
      const room = floor.rooms[i];
      if (M.pointInPolygon(w, room.polygon)) {
        return { kind: 'room', id: room.id };
      }
    }
    // 敷地（枠線・頂点の近くのみ。内側のクリックでは選択しない）
    if (this._hasSite() && (this._siteVertexAt(sx, sy) >= 0 || this._siteEdgeAt(w) >= 0)) {
      return { kind: 'site' };
    }
    return null;
  }

  // 建具の世界座標端点（start/end を返す、nullなら壁なし）
  _openingWorldPoints(wall, opening) {
    const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
    const lenMM = Math.hypot(dx, dz);
    if (lenMM < 1) return null;
    const ux = dx / lenMM, uz = dz / lenMM;
    const oStart = opening.offsetMM - opening.widthMM / 2;
    const oEnd   = opening.offsetMM + opening.widthMM / 2;
    return {
      start: { x: wall.start.x + ux * oStart, z: wall.start.z + uz * oStart },
      end:   { x: wall.start.x + ux * oEnd,   z: wall.start.z + uz * oEnd   },
    };
  }

  // 最寄り壁を返す（ヒット閾値: 12 px換算）
  _wallAt(w) {
    const floor = this._floor();
    const HIT = 12 / this.cam.scale;
    let best = null;
    let bestScore = Infinity;
    for (const wall of floor.walls) {
      if (M.isWallEdgeRemoved(floor, wall)) continue;
      const d = M.pointToSegmentDist(w, wall.start, wall.end);
      if (d > HIT) continue;
      const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
      const len = Math.hypot(dx, dz);
      let score = d;
      if (len >= 1) {
        const t = ((w.x - wall.start.x) * dx + (w.z - wall.start.z) * dz) / (len * len);
        if (t < -0.01 || t > 1.01) score += 1000;
      }
      if (score < bestScore) {
        bestScore = score;
        best = wall;
      }
    }
    return best;
  }

  // 選択中パーツ上にポインタがあるか（右クリックメニュー用）
  _isOnSelection(w, sx, sy) {
    const sel = this.ui.selection;
    if (!sel) return false;
    const floor = this._floor();
    if (sel.kind === 'group') {
      return sel.items.some((it) => {
        const outline = this._groupItemOutline(floor, it);
        return outline ? M.pointInPolygon(w, outline) : false;
      });
    }
    if (sel.kind === 'room') {
      const room = floor.rooms.find((r) => r.id === sel.id);
      return room ? M.pointInPolygon(w, room.polygon) : false;
    }
    if (sel.kind === 'furniture') {
      const f = floor.furniture.find((x) => x.id === sel.id);
      return f ? this._furnitureScreenHit(sx, sy, f) : false;
    }
    if (sel.kind === 'stair') {
      const s = (floor.stairs || []).find((x) => x.id === sel.id);
      if (!s) return false;
      if (this._stairRotateHandleHit(s, sx, sy)) return true;
      return M.pointOnStair(w, s);
    }
    if (sel.kind === 'partition') {
      const p = (floor.partitions || []).find((x) => x.id === sel.id);
      if (!p) return false;
      if (this._partitionRotateHandleHit(p, sx, sy)) return true;
      if (this._partitionEndHandleAt(p, sx, sy)) return true;
      return this._partitionHitDist(sx, sy, p) <= 16;
    }
    if (sel.kind === 'opening') {
      const op = (floor.openings || []).find((x) => x.id === sel.id);
      if (!op) return false;
      const wall = this._openingWallFor(floor, op);
      if (!wall) return false;
      return this._openingHitDist(sx, sy, op, wall) <= 15;
    }
    if (sel.kind === 'wall') {
      for (const key of sel.edgeKeys) {
        const wall = floor.walls.find((wl) => M.wallEdgeKeyFromWall(wl) === key);
        if (!wall || M.isWallEdgeRemoved(floor, wall)) continue;
        const sa = this.worldToScreen(wall.start.x, wall.start.z);
        const sb = this.worldToScreen(wall.end.x, wall.end.z);
        if (ptSegDistScreen(sx, sy, sa, sb) <= 16) return true;
      }
      return false;
    }
    return false;
  }

  // 建具端点ハンドル（'start' | 'end' | null）
  _openingHandleAt(op, wall, sx, sy) {
    const pts = this._openingWorldPoints(wall, op);
    if (!pts) return null;
    const HIT = 10;
    const ss = this.worldToScreen(pts.start.x, pts.start.z);
    const se = this.worldToScreen(pts.end.x, pts.end.z);
    if (Math.hypot(sx - ss.x, sy - ss.y) <= HIT) return 'start';
    if (Math.hypot(sx - se.x, sy - se.y) <= HIT) return 'end';
    return null;
  }

  // ---- 頂点/辺ハンドル -----------------------------------------------------
  _canDeleteVertex(room, index) {
    const p = room.polygon[index];
    return !!p?.userAdded && room.polygon.length > 3;
  }

  _deleteRoomVertex(room, index) {
    if (!this._canDeleteVertex(room, index)) return;
    this._editRoomPolygon(room.id, (polygon) => polygon.splice(index, 1));
    this.hoverVertex = null;
    this.draw();
  }

  _insertRoomVertex(room, edgeIndex, w) {
    const snapped = M.snapPoint(w, this._snapDiv());
    this._editRoomPolygon(room.id, (polygon) => polygon.splice(edgeIndex + 1, 0, { ...snapped, userAdded: true }));
    this.draw();
  }

  /** 部屋の形を変える。元に戻せるように、書き換えは store.update の中で行う */
  _editRoomPolygon(roomId, edit) {
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const room = floor.rooms.find((r) => r.id === roomId);
      if (!room) return;
      edit(room.polygon);
      M.rebuildFloorWalls(floor, plan);
    });
  }

  _vertexHandleAt(room, sx, sy) {
    const HIT = 10;
    for (let i = 0; i < room.polygon.length; i++) {
      const s = this.worldToScreen(room.polygon[i].x, room.polygon[i].z);
      if (Math.hypot(s.x - sx, s.y - sy) <= HIT) return i;
    }
    return -1;
  }

  // 世界座標の点 w から各辺への距離でヒット判定（辺全体）
  _edgeAt(room, w) {
    const HIT = 8 / this.cam.scale; // 8pxをmm換算
    const poly = room.polygon;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (M.pointToSegmentDist(w, a, b) <= HIT) return i;
    }
    return -1;
  }

  // ドラッグなし時のホバー更新（カーソル変化・辺ハイライト）
  _updateHover(sx, sy) {
    let hv = null, he = null;
    let nextWallKey = this.hoverWallKey;
    if (this.ui.tool === 'select' && this.ui.selection?.kind === 'room') {
      nextWallKey = null;
      const room = this._floor().rooms.find((r) => r.id === this.ui.selection.id);
      if (room) {
        const vi = this._vertexHandleAt(room, sx, sy);
        if (vi >= 0) {
          hv = { id: room.id, index: vi };
          this.canvas.style.cursor = 'grab';
        } else {
          const w = this.screenToWorld(sx, sy);
          const ei = this._edgeAt(room, w);
          if (ei >= 0) {
            he = { id: room.id, index: ei };
            this.canvas.style.cursor = 'col-resize';
          } else {
            this.canvas.style.cursor = '';
          }
        }
      } else {
        this.canvas.style.cursor = '';
      }
    } else if (this.ui.tool === 'select' && this.ui.selection?.kind === 'furniture') {
      nextWallKey = null;
      const f = (this._floor().furniture || []).find((x) => x.id === this.ui.selection.id);
      if (f) {
        if (this._furnitureRotateHandleHit(f, sx, sy)) {
          this.canvas.style.cursor = 'grab';
        } else {
          this.canvas.style.cursor = '';
        }
      } else {
        this.canvas.style.cursor = '';
      }
    } else if (this.ui.tool === 'select' && this.ui.selection?.kind === 'stair') {
      nextWallKey = null;
      const s = (this._floor().stairs || []).find((x) => x.id === this.ui.selection.id);
      if (s) {
        if (this._stairRotateHandleHit(s, sx, sy)) {
          this.canvas.style.cursor = 'grab';
        } else {
          const w = this.screenToWorld(sx, sy);
          const ei = this._stairEdgeAt(s, w);
          if (ei >= 0) {
            he = { id: s.id, index: ei };
            this.canvas.style.cursor = 'col-resize';
          } else {
            this.canvas.style.cursor = '';
          }
        }
      } else {
        this.canvas.style.cursor = '';
      }
    } else if (this.ui.tool === 'select' && this.ui.selection?.kind === 'site' && this._hasSite()) {
      nextWallKey = null;
      if (this._siteVertexAt(sx, sy) >= 0) this.canvas.style.cursor = 'grab';
      else if (this._siteMoveHandleHit(sx, sy)) this.canvas.style.cursor = 'move';
      else if (this._siteEdgeAt(this.screenToWorld(sx, sy)) >= 0) this.canvas.style.cursor = 'move';
      else this.canvas.style.cursor = '';
    } else if (this.ui.tool === 'select' && this.ui.selection?.kind === 'partition') {
      nextWallKey = null;
      const p = (this._floor().partitions || []).find((x) => x.id === this.ui.selection.id);
      if (p) {
        if (this._partitionRotateHandleHit(p, sx, sy)) {
          this.canvas.style.cursor = 'grab';
        } else if (this._partitionEndHandleAt(p, sx, sy)) {
          this.canvas.style.cursor = this._partitionResizeCursor(p);
        } else {
          this.canvas.style.cursor = '';
        }
      } else {
        this.canvas.style.cursor = '';
      }
    } else if (this.ui.tool === 'select' && this.ui.selection?.kind === 'opening') {
      nextWallKey = null;
      const op = (this._floor().openings || []).find((o) => o.id === this.ui.selection.id);
      const wall = op ? this._openingWallFor(this._floor(), op) : null;
      if (op?.type === 'door' && wall && this._doorRotateHandleHit(op, wall, sx, sy)) {
        this.canvas.style.cursor = 'grab';
      } else if (op && op.type !== 'door' && op.type !== 'maguchi' && wall && this._openingRotateHandleHit(op, wall, sx, sy)) {
        this.canvas.style.cursor = 'grab';
      } else if (op && wall && this._openingHandleAt(op, wall, sx, sy)) {
        this.canvas.style.cursor = 'ew-resize';
      } else {
        this.canvas.style.cursor = '';
      }
    } else if (this.ui.tool === 'select') {
      if (this._stairAtRotateHandle(sx, sy) || this._furnitureAtRotateHandle(sx, sy)
        || this._partitionAtRotateHandle(sx, sy)) {
        this.canvas.style.cursor = 'grab';
        nextWallKey = null;
      } else {
        const wall = this._wallHitTest(sx, sy);
        this.canvas.style.cursor = wall ? 'pointer' : '';
        nextWallKey = wall ? M.wallEdgeKeyFromWall(wall) : null;
      }
    } else {
      nextWallKey = null;
      this.canvas.style.cursor = '';
    }
    const changed = JSON.stringify(hv) !== JSON.stringify(this.hoverVertex)
      || JSON.stringify(he) !== JSON.stringify(this.hoverEdge)
      || nextWallKey !== this.hoverWallKey;
    this.hoverVertex = hv;
    this.hoverEdge = he;
    this.hoverWallKey = nextWallKey;
    if (changed) this.draw();
  }

  // ---- 生成・編集 -----------------------------------------------------------
  // パーツ配置後の共通処理：UI更新 → 選択/移動モードへ自動切替
  _afterPlace() {
    this.onUI();
    if (this.ui.setTool) this.ui.setTool('select');
  }

  _createRoom(a, b) {
    const type = getRoomType(this.ui.roomType);
    const poly = M.rectPolygon(a.x, a.z, b.x, b.z);
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const room = {
        id: M.uid('r'),
        type: type.id,
        name: type.name,
        polygon: poly,
        labelVisible: true,
      };
      floor.rooms.push(room);
      M.rebuildFloorWalls(floor, plan);
      this.ui.selection = { kind: 'room', id: room.id };
    });
    this._afterPlace();
  }

  _placeFurniture(p) {
    const cat = getFurniture(this.ui.furnitureId);
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const f = {
        id: M.uid('f'),
        catalogId: cat.id,
        x: p.x, z: p.z,
        y: cat.yMM ?? 0,
        rotationDeg: 0,
        wMM: cat.wMM, dMM: cat.dMM, hMM: cat.hMM,
        color: cat.color,
      };
      if (cat.wallMounted) f.wallMounted = true;
      floor.furniture.push(f);
      this.ui.selection = { kind: 'furniture', id: f.id };
    });
    this._afterPlace();
  }

  _placeStair(p) {
    const def = getStairType(this.ui.stairType || 'straight');
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      if (!floor.stairs) floor.stairs = [];
      const s = {
        id: M.uid('st'),
        type: def.id,
        x: p.x, z: p.z,
        widthMM: def.defaultW,
        depthMM: def.defaultD,
        rotationDeg: def.defaultRotationDeg || 0,
      };
      Object.assign(s, M.snapStairCenter(p, s, this._snapDiv()));
      floor.stairs.push(s);
      this.ui.selection = { kind: 'stair', id: s.id };
      M.syncStairWallOpenings(floor, this._plan());
    });
    this._afterPlace();
  }

  _placeOpening(w, sx, sy) {
    const def = getOpeningType(this.ui.openingId || 'window');
    if (def.id === 'kabe') {
      this._placePartition(w, sx, sy);
      return;
    }
    const wall = this._wallHitTest(sx, sy, 24, { minLenMM: def.widthMM }) || this._wallAt(w);
    if (!wall) {
      // 追加壁はあるのに短くて置けない場合は理由を伝える
      if (this._wallHitTest(sx, sy, 24, {})) {
        showAlert({ title: '建具を置けません', message: `この壁は${def.name}（幅 ${def.widthMM}mm）より短いです。壁の長さを伸ばしてから置いてください。` });
      }
      return;
    }
    this.store.update((plan) => {
      const fl = M.getFloor(plan, this.ui.floorId);
      const op = {
        id: M.uid('op'),
        type: def.id,
        offsetMM: 0,
        widthMM: def.widthMM,
        sillMM: def.sillMM,
        heightMM: def.heightMM,
      };
      if (def.id === 'door') {
        op.doorFlipV2 = true;
        op.flipLR = false;
        op.flipUD = false;
      }
      if (def.id === 'maguchi') {
        op.sillMM = 0;
        op.heightMM = fl.ceilingHeightMM || 2400;
      }
      this._applyOpeningToWall(op, wall, w);
      if (!fl.openings) fl.openings = [];
      fl.openings.push(op);
      M.rebuildFloorWalls(fl, plan);
      this.ui.selection = { kind: 'opening', id: op.id };
    });
    this._afterPlace();
  }

  /** クリック位置の間口（maguchi）を削除して壁を復元 */
  _removeMaguchiAtPoint(floor, wall, w) {
    const dx = wall.end.x - wall.start.x;
    const dz = wall.end.z - wall.start.z;
    const len = Math.hypot(dx, dz);
    if (len < 1) return false;
    const ux = dx / len;
    const uz = dz / len;
    const clickOff = (w.x - wall.start.x) * ux + (w.z - wall.start.z) * uz;
    const wallKey = M.wallEdgeKeyFromWall(wall);
    let removed = false;
    floor.openings = (floor.openings || []).filter((op) => {
      if (op.type !== 'maguchi' || op.autoStairId) return true;
      const ref = floor.walls.find((wl) => wl.id === op.wallId);
      const key = op.wallEdgeKey || (ref ? M.wallEdgeKeyFromWall(ref) : null);
      if (key !== wallKey && op.wallId !== wall.id) return true;
      if (Math.abs(clickOff - op.offsetMM) <= op.widthMM / 2 + 80) {
        removed = true;
        return false;
      }
      return true;
    });
    return removed;
  }

  _placePartition(w, sx, sy) {
    const wall = this._wallHitTest(sx, sy, 24) || this._wallAt(w);
    this.store.update((plan) => {
      const fl = M.getFloor(plan, this.ui.floorId);
      const onPartition = this._wallHitTest(sx, sy, 24, {});
      if ((wall && this._removeMaguchiAtPoint(fl, wall, w))
        || (onPartition?.partition && this._removeMaguchiAtPoint(fl, onPartition, w))) {
        this.ui.selection = null;
        return;
      }

      let rotationDeg = 0;
      let x = M.snap(w.x, this._snapDiv());
      let z = M.snap(w.z, this._snapDiv());
      let thicknessMM = M.wallThicknessPreset(plan, false);

      if (wall) {
        const dx = wall.end.x - wall.start.x;
        const dz = wall.end.z - wall.start.z;
        const len = Math.hypot(dx, dz);
        const ux = dx / len;
        const uz = dz / len;
        rotationDeg = Math.atan2(dz, dx) * 180 / Math.PI;
        thicknessMM = wall.thicknessMM || thicknessMM;
        const t = (w.x - wall.start.x) * ux + (w.z - wall.start.z) * uz;
        const snappedT = M.snap(t, this._snapDiv());
        x = wall.start.x + ux * snappedT;
        z = wall.start.z + uz * snappedT;
      } else {
        rotationDeg = M.snap(rotationDeg, 90);
      }

      if (!fl.partitions) fl.partitions = [];
      const part = {
        id: M.uid('pt'),
        x,
        z,
        lengthMM: M.P_MM,
        rotationDeg: ((rotationDeg % 360) + 360) % 360,
        thicknessMM,
      };
      fl.partitions.push(part);
      this.ui.selection = { kind: 'partition', id: part.id };
    });
    this._afterPlace();
  }

  _deleteSelection() {
    const sel = this.ui.selection;
    if (!sel) return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      if (sel.kind === 'group') {
        const has = (kind, id) => sel.items.some((it) => it.kind === kind && it.id === id);
        floor.furniture = floor.furniture.filter((f) => !has('furniture', f.id));
        floor.partitions = (floor.partitions || []).filter((p) => !has('partition', p.id));
        floor.stairs = (floor.stairs || []).filter((s) => !has('stair', s.id));
        floor.openings = (floor.openings || []).filter((o) => !has('stair', o.autoStairId));
        floor.rooms = floor.rooms.filter((r) => !has('room', r.id));
        // 消した部屋の壁に付いていた建具も消す
        floor.openings = floor.openings.filter((o) => !sel.items.some(
          (it) => it.kind === 'room' && o.wallId?.startsWith(`w_${it.id}_`),
        ));
        M.rebuildFloorWalls(floor, this._plan());
      } else if (sel.kind === 'furniture') {
        floor.furniture = floor.furniture.filter((f) => f.id !== sel.id);
      } else if (sel.kind === 'room') {
        floor.rooms = floor.rooms.filter((r) => r.id !== sel.id);
        M.rebuildFloorWalls(floor, this._plan());
      } else if (sel.kind === 'stair') {
        floor.stairs = (floor.stairs || []).filter((s) => s.id !== sel.id);
        floor.openings = (floor.openings || []).filter((o) => o.autoStairId !== sel.id);
      } else if (sel.kind === 'opening') {
        floor.openings = (floor.openings || []).filter((o) => o.id !== sel.id);
      } else if (sel.kind === 'partition') {
        floor.partitions = (floor.partitions || []).filter((p) => p.id !== sel.id);
      } else if (sel.kind === 'wall') {
        M.removeWallEdges(floor, sel.edgeKeys);
      } else if (sel.kind === 'site') {
        plan.site.boundary = [];
      }
      M.fitPartitionOpenings(floor);
    });
    this.ui.selection = null;
    this.onUI();
  }

  /** Cmd+C: 選択中の部屋・家具・階段・建具をクリップボードへ */
  copySelection() {
    const sel = this.ui.selection;
    if (!sel) return false;
    const floor = this._floor();
    if (sel.kind === 'room') {
      const r = floor.rooms.find((x) => x.id === sel.id);
      if (!r) return false;
      this._clipboard = { kind: 'room', data: JSON.parse(JSON.stringify(r)) };
    } else if (sel.kind === 'furniture') {
      const f = floor.furniture.find((x) => x.id === sel.id);
      if (!f) return false;
      this._clipboard = { kind: 'furniture', data: JSON.parse(JSON.stringify(f)) };
    } else if (sel.kind === 'stair') {
      const s = (floor.stairs || []).find((x) => x.id === sel.id);
      if (!s) return false;
      this._clipboard = { kind: 'stair', data: JSON.parse(JSON.stringify(s)) };
    } else if (sel.kind === 'opening') {
      const op = (floor.openings || []).find((x) => x.id === sel.id);
      const wall = M.findWall(floor, op?.wallId);
      if (!op || !wall) return false;
      const data = JSON.parse(JSON.stringify(op));
      data._wallStart = { x: wall.start.x, z: wall.start.z };
      data._wallEnd = { x: wall.end.x, z: wall.end.z };
      this._clipboard = { kind: 'opening', data };
    } else {
      return false;
    }
    return true;
  }

  _findWallForOpeningPaste(floor, opData, dx, dz) {
    const ref = this._openingWallFor(floor, opData);
    let centerW;
    if (ref) {
      centerW = M.openingWorldPoint(ref, opData);
      centerW = { x: centerW.x + dx, z: centerW.z + dz };
    } else if (opData._wallStart && opData._wallEnd) {
      centerW = {
        x: (opData._wallStart.x + opData._wallEnd.x) / 2 + dx,
        z: (opData._wallStart.z + opData._wallEnd.z) / 2 + dz,
      };
    } else {
      return null;
    }
    let best = null;
    let bestD = Infinity;
    for (const w of M.allWalls(floor)) {
      if (M.isWallEdgeRemoved(floor, w)) continue;
      if (w.partition && Math.hypot(w.end.x - w.start.x, w.end.z - w.start.z) < opData.widthMM - 1) continue;
      const d = M.pointToSegmentDist(centerW, w.start, w.end);
      const wdx = w.end.x - w.start.x, wdz = w.end.z - w.start.z;
      const len = Math.hypot(wdx, wdz);
      if (len >= 1) {
        const t = ((centerW.x - w.start.x) * wdx + (centerW.z - w.start.z) * wdz) / (len * len);
        if (t < -0.05 || t > 1.05) continue;
      }
      if (d < bestD) { bestD = d; best = w; }
    }
    return bestD <= 800 ? best : null;
  }

  /** Cmd+V: クリップボードの内容をオフセットして貼り付け */
  pasteSelection() {
    if (!this._clipboard) return false;
    const { kind } = this._clipboard;
    const data = JSON.parse(JSON.stringify(this._clipboard.data));
    const snap = this._snapDiv();
    const dx = M.P_MM;
    const dz = 0;

    if (kind === 'opening') {
      const floor = this._floor();
      if (!this._findWallForOpeningPaste(floor, data, dx, dz)) return false;
    }

    let pasted = false;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      if (kind === 'room') {
        data.id = M.uid('room');
        data.polygon = M.translatePolygon(data.polygon, dx, dz);
        floor.rooms.push(data);
        M.rebuildFloorWalls(floor, this._plan());
        this.ui.selection = { kind: 'room', id: data.id };
        pasted = true;
      } else if (kind === 'furniture') {
        data.id = M.uid('f');
        data.x = M.snap((data.x ?? 0) + dx, snap);
        data.z = M.snap((data.z ?? 0) + dz, snap);
        floor.furniture.push(data);
        this.ui.selection = { kind: 'furniture', id: data.id };
        pasted = true;
      } else if (kind === 'stair') {
        data.id = M.uid('st');
        Object.assign(data, M.snapStairCenter({ x: (data.x ?? 0) + dx, z: (data.z ?? 0) + dz }, data, snap));
        if (!floor.stairs) floor.stairs = [];
        floor.stairs.push(data);
        this.ui.selection = { kind: 'stair', id: data.id };
        M.syncStairWallOpenings(floor, this._plan());
        pasted = true;
      } else if (kind === 'opening') {
        const wall = this._findWallForOpeningPaste(floor, data, dx, dz);
        if (!wall) return;
        data.id = M.uid('op');
        delete data._wallStart;
        delete data._wallEnd;
        const refWall = M.findWall(floor, data.wallId)
          || (data.wallEdgeKey && floor.walls.find((w) => M.wallEdgeKeyFromWall(w) === data.wallEdgeKey));
        let centerW;
        if (refWall) {
          const pt = M.openingWorldPoint(refWall, data);
          centerW = { x: pt.x + dx, z: pt.z + dz };
        } else {
          centerW = {
            x: (wall.start.x + wall.end.x) / 2,
            z: (wall.start.z + wall.end.z) / 2,
          };
        }
        this._applyOpeningToWall(data, wall, centerW);
        if (!floor.openings) floor.openings = [];
        floor.openings.push(data);
        this.ui.selection = { kind: 'opening', id: data.id };
        pasted = true;
      }
    });

    if (pasted) {
      this.onUI();
      this.draw();
    }
    return pasted;
  }

  rotateSelectedFurniture(deg) {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'furniture') return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const f = floor.furniture.find((x) => x.id === sel.id);
      if (f) f.rotationDeg = (((f.rotationDeg || 0) + deg) % 360 + 360) % 360;
    });
    this.onUI();
  }

  /** 家具の反転（field: 'flipLR'=左右 / 'flipUD'=上下）。家具自身の向きを基準にした鏡像 */
  flipSelectedFurniture(field) {
    if (this.ui.selection?.kind !== 'furniture') return;
    this.applyToSelection((f) => { f[field] = !f[field]; });
  }

  /** 片引きの戸と引き込み側、片開き折れ戸の吊り元（左 ⇔ 右）を切り替える */
  flipSelectedHikite() {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'opening') return;
    this.applyToSelection((o) => { if (o.type === 'hikite' || o.type === 'oreto1') o.mirror = !o.mirror; });
    this.onUI();
  }

  /** 折れ戸が折れて出る側（壁の表 ⇔ 裏）を切り替える */
  flipSelectedFoldingSide() {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'opening') return;
    this.applyToSelection((o) => {
      if (isFoldingDoor(o.type)) o.wallFaceSign = (o.wallFaceSign ?? 1) > 0 ? -1 : 1;
    });
    this.onUI();
  }

  rotateSelectedStair(deg) {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'stair') return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const s = (floor.stairs || []).find((x) => x.id === sel.id);
      if (s) {
        s.rotationDeg = (((s.rotationDeg || 0) + deg) % 360 + 360) % 360;
        Object.assign(s, M.snapStairCenter(s, s, this._snapDiv()));
      }
      M.syncStairWallOpenings(floor, this._plan());
    });
    this.onUI();
  }

  /** L字階段の曲がる向き・U字折返しの登り口・コの字階段の出入り口の側を左右で切り替える */
  flipSelectedStair() {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'stair') return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const s = (floor.stairs || []).find((x) => x.id === sel.id);
      if (s) s.mirror = !s.mirror;
      M.syncStairWallOpenings(floor, this._plan());
    });
    this.onUI();
  }

  /** 建具パネルから、付いている追加壁の選択へ移る */
  selectPartition(id) {
    this.ui.selection = { kind: 'partition', id };
    this.onUI();
    this.draw();
  }

  rotateSelectedPartition(deg) {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'partition') return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const p = (floor.partitions || []).find((x) => x.id === sel.id);
      if (p) p.rotationDeg = (((p.rotationDeg || 0) + deg) % 360 + 360) % 360;
    });
    this.onUI();
  }

  applyToSelection(mutator) {
    const sel = this.ui.selection;
    if (!sel) return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      if (sel.kind === 'room') {
        const r = floor.rooms.find((x) => x.id === sel.id);
        if (r) { mutator(r); M.rebuildFloorWalls(floor, plan); }
      } else if (sel.kind === 'furniture') {
        const f = floor.furniture.find((x) => x.id === sel.id);
        if (f) mutator(f);
      } else if (sel.kind === 'stair') {
        const s = (floor.stairs || []).find((x) => x.id === sel.id);
        if (s) { mutator(s); M.syncStairWallOpenings(floor, this._plan()); }
      } else if (sel.kind === 'partition') {
        const p = (floor.partitions || []).find((x) => x.id === sel.id);
        if (p) { mutator(p, floor); M.fitPartitionOpenings(floor); }
      } else if (sel.kind === 'opening') {
        const o = (floor.openings || []).find((x) => x.id === sel.id);
        if (o) { mutator(o); M.fitPartitionOpenings(floor); }
      } else if (sel.kind === 'wall') {
        for (const key of sel.edgeKeys) {
          for (const w of floor.walls) {
            if (M.wallEdgeKeyFromWall(w) === key) mutator(w);
          }
        }
      }
    });
    this.onUI();
  }

  deleteSelection() { this._deleteSelection(); }

  // ---- 敷地写真（下絵） -----------------------------------------------------
  // ---- 敷地（site.boundary）の作図・編集 -------------------------------------
  // 敷地はプラン単位の閉じた多角形（フロアに依存しない）。編集は必ず store.update を通し、
  // ドラッグ中だけ plan を直接書き換えて、確定時に「変更前へ戻してから update」で履歴に残す。

  _siteBoundary() { return this._plan().site?.boundary || []; }
  _hasSite() { return SITE.isValidSite(this._siteBoundary()); }

  cancelSiteDraft() {
    if (!this._siteDraft) return;
    this._siteDraft = null;
    this.draw();
  }

  _siteUndoLastPoint() {
    const d = this._siteDraft;
    if (!d) return;
    d.pts.pop();
    if (!d.pts.length) this._siteDraft = null;
    this.draw();
  }

  /** 作図中のカーソル位置（10mm スナップ。Shift で直前の点から 45° 刻みに拘束） */
  _siteCursorPoint(w, e) {
    const pts = this._siteDraft?.pts;
    const pt = SITE.snapToMM(w);
    if (e?.shiftKey && pts?.length) return SITE.constrainAngle(pts[pts.length - 1], pt);
    return pt;
  }

  _siteToolDown(e, sx, sy, w) {
    if (e.button === 2) { this._siteUndoLastPoint(); return; }
    if (e.button !== 0) return;
    const pt = this._siteCursorPoint(w, e);
    if (!this._siteDraft) this._siteDraft = { pts: [], cur: pt };
    const pts = this._siteDraft.pts;
    if (pts.length >= SITE.MIN_SITE_VERTICES) {
      // 始点をクリック、または直前の点をもう一度クリック（ダブルクリック）で確定
      const nearScreen = (p, px) => {
        const s = this.worldToScreen(p.x, p.z);
        return Math.hypot(s.x - sx, s.y - sy) <= px;
      };
      if (nearScreen(pts[0], 12) || nearScreen(pts[pts.length - 1], 8)) {
        this.finishSiteDraft();
        return;
      }
    }
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.z - last.z) >= 1) pts.push(pt);
    this._siteDraft.cur = pt;
    this.draw();
  }

  _siteToolMove(e, w) {
    this.canvas.style.cursor = 'crosshair';
    if (!this._siteDraft) return;
    this._siteDraft.cur = this._siteCursorPoint(w, e);
    this.draw();
  }

  /** 作図中の頂点列を敷地として確定する（3 点未満なら何もしない） */
  finishSiteDraft() {
    const d = this._siteDraft;
    if (!d || d.pts.length < SITE.MIN_SITE_VERTICES) return false;
    const pts = SITE.cloneBoundary(d.pts);
    this._siteDraft = null;
    this.store.update((plan) => { plan.site.boundary = pts; });
    this.ui.selection = { kind: 'site' };
    if (this.ui.setTool) this.ui.setTool('select');
    this.onUI();
    this.draw();
    return true;
  }

  _siteVertexAt(sx, sy) {
    const b = this._siteBoundary();
    for (let i = 0; i < b.length; i++) {
      const s = this.worldToScreen(b[i].x, b[i].z);
      if (Math.hypot(s.x - sx, s.y - sy) <= 10) return i;
    }
    return -1;
  }

  _siteEdgeAt(w) {
    const b = this._siteBoundary();
    const hit = 8 / this.cam.scale;
    for (let i = 0; i < b.length; i++) {
      if (M.pointToSegmentDist(w, b[i], b[(i + 1) % b.length]) <= hit) return i;
    }
    return -1;
  }

  /** 敷地全体の移動ハンドル位置（外接矩形の中心、画面座標） */
  _siteMoveHandle() {
    const b = this._siteBoundary();
    const xs = b.map((p) => p.x);
    const zs = b.map((p) => p.z);
    return this.worldToScreen((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2);
  }

  _siteMoveHandleHit(sx, sy) {
    const h = this._siteMoveHandle();
    return Math.hypot(h.x - sx, h.y - sy) <= 14;
  }

  /** 頂点・移動ハンドル・辺の上ならドラッグを開始して true を返す */
  _siteStartDrag(sx, sy, w) {
    const b = this._siteBoundary();
    if (!SITE.isValidSite(b)) return false;
    const vi = this._siteVertexAt(sx, sy);
    if (vi >= 0) {
      this.drag = { kind: 'site-vertex', index: vi, orig: SITE.cloneBoundary(b) };
      return true;
    }
    // 移動ハンドルは選択中だけ表示されるので、選択中だけ反応する
    if (this.ui.selection?.kind === 'site' && this._siteMoveHandleHit(sx, sy)) {
      const bg = this._plan().site.backgroundImage;
      this.drag = {
        kind: 'site-move', startW: w, orig: SITE.cloneBoundary(b),
        origBg: bg ? { offsetX: bg.offsetX, offsetZ: bg.offsetZ } : null,
      };
      return true;
    }
    const ei = this._siteEdgeAt(w);
    if (ei >= 0) {
      this.drag = {
        kind: 'site-edge', idxA: ei, idxB: (ei + 1) % b.length, startW: w, orig: SITE.cloneBoundary(b),
      };
      return true;
    }
    return false;
  }

  _siteDragMove(d, w, e) {
    if (d.kind === 'site-move') {
      const u = SITE.SITE_SNAP_MM;
      const site = this._plan().site;
      // 毎回ドラッグ前の状態から動かし直す（誤差を積まない）
      site.boundary = SITE.cloneBoundary(d.orig);
      if (d.origBg) Object.assign(site.backgroundImage, d.origBg);
      d.dx = Math.round((w.x - d.startW.x) / u) * u;
      d.dz = Math.round((w.z - d.startW.z) / u) * u;
      ORI.translateSite(site, d.dx, d.dz);
      this.draw();
      return;
    }
    const n = d.orig.length;
    let next;
    if (d.kind === 'site-vertex') {
      let np = SITE.snapToMM(w);
      if (e?.shiftKey) np = SITE.constrainAngle(d.orig[(d.index - 1 + n) % n], np);
      next = d.orig.map((p, i) => (i === d.index ? np : { x: p.x, z: p.z }));
    } else {
      const u = SITE.SITE_SNAP_MM;
      const dx = Math.round((w.x - d.startW.x) / u) * u;
      const dz = Math.round((w.z - d.startW.z) / u) * u;
      next = d.orig.map((p, i) => (
        i === d.idxA || i === d.idxB ? { x: p.x + dx, z: p.z + dz } : { x: p.x, z: p.z }
      ));
    }
    this._plan().site.boundary = next;
    this.draw();
  }

  _commitSiteDrag(d) {
    const site = this._plan().site;
    if (d.kind === 'site-move') {
      site.boundary = d.orig;
      if (d.origBg) Object.assign(site.backgroundImage, d.origBg);
      if (d.dx || d.dz) this.store.update((plan) => { ORI.translateSite(plan.site, d.dx, d.dz); });
      else this.draw();
      return;
    }
    const finalB = site.boundary;
    // 履歴には「ドラッグ前」を残したいので、一度戻してから store.update で確定する
    site.boundary = d.orig;
    if (JSON.stringify(finalB) === JSON.stringify(d.orig)) {
      this.draw();
      return;
    }
    this.store.update((plan) => { plan.site.boundary = finalB; });
  }

  _siteInsertVertex(edgeIndex, w) {
    const next = SITE.insertVertex(this._siteBoundary(), edgeIndex, w);
    this.store.update((plan) => { plan.site.boundary = next; });
    this.draw();
  }

  _siteRemoveVertex(index) {
    const b = this._siteBoundary();
    if (b.length <= SITE.MIN_SITE_VERTICES) return;
    const next = SITE.removeVertex(b, index);
    this.store.update((plan) => { plan.site.boundary = next; });
    this.draw();
  }

  /** 辺 index の長さを mm で指定する（終点の頂点が辺に沿って動く） */
  setSiteEdgeLength(index, lenMM) {
    const b = this._siteBoundary();
    if (!SITE.isValidSite(b) || !Number.isFinite(lenMM)) return;
    const next = SITE.setEdgeLength(b, index, lenMM);
    this.store.update((plan) => { plan.site.boundary = next; });
    this.draw();
  }

  selectSite() {
    if (!this._hasSite()) return;
    this.ui.selection = { kind: 'site' };
    this.onUI();
    this.draw();
  }

  deleteSite() {
    this.store.update((plan) => { plan.site.boundary = []; });
    if (this.ui.selection?.kind === 'site') this.ui.selection = null;
    this.onUI();
    this.draw();
  }


  invalidateBgImage() {
    this._bgImgCache = null;
    this._bgImgUrl = null;
  }

  startBgCalibration() {
    this._bgCalib = { step: 1 };
    this.ui.bgCalib = true;
    this.draw();
    if (this.onUI) this.onUI();
  }

  cancelBgCalibration() {
    this._bgCalib = null;
    this.ui.bgCalib = false;
    this.draw();
    if (this.onUI) this.onUI();
  }

  getBgCalibPxDistance() {
    if (!this._bgCalib?.p1 || !this._bgCalib?.p2) return 0;
    const { p1, p2 } = this._bgCalib;
    return Math.hypot(p2.px - p1.px, p2.py - p1.py);
  }

  clearBgCalibPoints() {
    if (this._bgCalib) this._bgCalib = { step: 1 };
    this.draw();
  }

  _ensureBgImage(bg) {
    if (!bg?.dataUrl) return Promise.resolve(null);
    if (this._bgImgCache && this._bgImgUrl === bg.dataUrl) return Promise.resolve(this._bgImgCache);
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        this._bgImgCache = img;
        this._bgImgUrl = bg.dataUrl;
        resolve(img);
      };
      img.onerror = () => resolve(null);
      img.src = bg.dataUrl;
    });
  }

  /** 未スケール時はプレビュー用の一時 transform を返す */
  _bgTransform(bg) {
    if (M.isBackgroundImageScaled(bg)) {
      return {
        scaleMMperPx: bg.scaleMMperPx,
        offsetX: bg.offsetX ?? 0,
        offsetZ: bg.offsetZ ?? 0,
        preview: false,
      };
    }
    const wPx = bg.naturalWidthPx || 1;
    const hPx = bg.naturalHeightPx || 1;
    const fitW = (this.cssW * 0.85) / this.cam.scale;
    const fitH = (this.cssH * 0.85) / this.cam.scale;
    const scale = Math.min(fitW / wPx, fitH / hPx);
    const wMM = wPx * scale;
    const hMM = hPx * scale;
    return {
      scaleMMperPx: scale,
      offsetX: -wMM / 2,
      offsetZ: -hMM / 2,
      preview: true,
    };
  }

  _bgWorldBounds(bg) {
    if (!bg?.dataUrl || !bg.visible) return null;
    if (!M.isBackgroundImageScaled(bg) && !this._bgCalib) return null;
    const t = this._bgTransform(bg);
    const wMM = bg.naturalWidthPx * t.scaleMMperPx;
    const hMM = bg.naturalHeightPx * t.scaleMMperPx;
    const cx = t.offsetX + wMM / 2;
    const cz = t.offsetZ + hMM / 2;
    const rot = (bg.rotationDeg || 0) * Math.PI / 180;
    const hw = wMM / 2;
    const hh = hMM / 2;
    const corners = [
      { x: -hw, z: -hh }, { x: hw, z: -hh }, { x: hw, z: hh }, { x: -hw, z: hh },
    ];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    for (const c of corners) {
      const wx = cx + c.x * cos - c.z * sin;
      const wz = cz + c.x * sin + c.z * cos;
      minX = Math.min(minX, wx); maxX = Math.max(maxX, wx);
      minZ = Math.min(minZ, wz); maxZ = Math.max(maxZ, wz);
    }
    return { minX, maxX, minZ, maxZ };
  }

  _screenToBgPixel(sx, sy, bg) {
    const t = this._bgTransform(bg);
    const wMM = bg.naturalWidthPx * t.scaleMMperPx;
    const hMM = bg.naturalHeightPx * t.scaleMMperPx;
    const cx = t.offsetX + wMM / 2;
    const cz = t.offsetZ + hMM / 2;
    const w = this.screenToWorld(sx, sy);
    const rot = -(bg.rotationDeg || 0) * Math.PI / 180;
    const dx = w.x - cx;
    const dz = w.z - cz;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;
    const localX = lx + wMM / 2;
    const localZ = lz + hMM / 2;
    if (localX < 0 || localZ < 0 || localX > wMM || localZ > hMM) return null;
    return {
      px: localX / t.scaleMMperPx,
      py: localZ / t.scaleMMperPx,
    };
  }

  _onBgCalibClick(sx, sy) {
    const bg = this._plan().site?.backgroundImage;
    if (!bg?.dataUrl || !this._bgCalib) return false;
    const pt = this._screenToBgPixel(sx, sy, bg);
    if (!pt) return true;
    if (this._bgCalib.step === 1) {
      this._bgCalib = { step: 2, p1: pt };
    } else {
      this._bgCalib = { ...this._bgCalib, p2: pt, step: 3 };
      this.ui.bgCalib = false;
      if (this.ui.onBgCalibDone) this.ui.onBgCalibDone(this.getBgCalibPxDistance());
    }
    this.draw();
    if (this.onUI) this.onUI();
    return true;
  }

  // ---- 下絵の回転（水平合わせ）と北の指定 -------------------------------------
  /** mode: 'align'（2点の線を水平/垂直に）| 'north'（方位記号を根元→先端の順に） */
  startBgPick(mode) {
    this.cancelBgCalibration();
    this._bgPick = { mode };
    this.ui.bgPick = mode;
    this.draw();
    if (this.onUI) this.onUI();
  }

  cancelBgPick() {
    if (!this._bgPick) return;
    this._bgPick = null;
    this.ui.bgPick = null;
    this.canvas.style.cursor = '';
    this.draw();
    if (this.onUI) this.onUI();
  }

  _onBgPickDown(e, sx, sy) {
    const pick = this._bgPick;
    if (e.button === 2) {
      // 1点目があれば取り消し、なければ中止
      if (pick.p1) { pick.p1 = null; this.draw(); } else this.cancelBgPick();
      return;
    }
    const w = this.screenToWorld(sx, sy);
    if (!pick.p1) {
      pick.p1 = w;
      pick.cur = w;
      this.draw();
      return;
    }
    const a = pick.p1;
    if (Math.hypot(sx - this.worldToScreen(a.x, a.z).x, sy - this.worldToScreen(a.x, a.z).y) < 6) return;
    const mode = pick.mode;
    this._bgPick = null;
    this.ui.bgPick = null;
    this.canvas.style.cursor = '';
    if (mode === 'align') {
      const delta = ORI.straightenDeltaDeg(a, w);
      if (delta) {
        const pivot = { x: (a.x + w.x) / 2, z: (a.z + w.z) / 2 };
        this.rotateSite(delta, pivot);
      }
    } else {
      const az = ORI.azimuthFromNorthLine(a, w);
      if (az !== null) this.store.update((plan) => { plan.site.azimuth = Math.round(az * 10) / 10; });
    }
    this.draw();
    if (this.onUI) this.onUI();
  }

  /** 下絵・敷地・方位をまとめて回す（pivot 省略時は下絵の中心）。下絵が未スケールなら何もしない */
  rotateSite(deltaDeg, pivot = null) {
    const bg = this._plan().site?.backgroundImage;
    const p = pivot || ORI.backgroundCenter(bg);
    if (!p || !deltaDeg) return;
    this.store.update((plan) => { ORI.rotateSiteAbout(plan.site, p, deltaDeg); });
    this.draw();
  }

  _drawBgPickOverlay(ctx) {
    const pick = this._bgPick;
    if (!pick) return;
    const msg = pick.mode === 'align'
      ? (pick.p1 ? '2点目をクリック（この線が水平/垂直になるよう下絵を回します）' : '水平にしたい線（敷地の辺など）の1点目をクリック')
      : (pick.p1 ? '方位記号の先端（北側）をクリック' : '下絵の方位記号の根元（南側）をクリック');
    ctx.save();
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeText(msg, 12, 24);
    ctx.fillStyle = 'rgba(44, 123, 229, 0.95)';
    ctx.fillText(msg, 12, 24);
    if (pick.p1) {
      const a = this.worldToScreen(pick.p1.x, pick.p1.z);
      const b = pick.cur ? this.worldToScreen(pick.cur.x, pick.cur.z) : a;
      const color = pick.mode === 'align' ? '#f5a623' : '#d0342c';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (pick.mode === 'north' && Math.hypot(b.x - a.x, b.y - a.y) > 12) {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - 12 * Math.cos(ang - 0.4), b.y - 12 * Math.sin(ang - 0.4));
        ctx.lineTo(b.x - 12 * Math.cos(ang + 0.4), b.y - 12 * Math.sin(ang + 0.4));
        ctx.closePath();
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(a.x, a.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 右下の方位マーク（site.azimuth = 図面の上から真北への時計回り角）。右上はフロア情報ボタンと重なるため */
  _drawNorthArrow(ctx) {
    const az = (this._plan().site?.azimuth || 0) * Math.PI / 180;
    const r = 20;
    const cx = this.cssW - 36;
    const cy = this.cssH - 40;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    ctx.arc(0, 0, r + 4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(31,39,51,0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.rotate(az);
    // 北半分（塗り）と南半分（白抜き）
    ctx.beginPath();
    ctx.moveTo(0, -r); ctx.lineTo(6, 0); ctx.lineTo(-6, 0); ctx.closePath();
    ctx.fillStyle = '#d0342c';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, r); ctx.lineTo(6, 0); ctx.lineTo(-6, 0); ctx.closePath();
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = '#1f2733';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#1f2733';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(0, -r - 11);
    ctx.rotate(-az);
    ctx.fillText('N', 0, 0);
    ctx.restore();
  }

  _drawBackground(ctx) {
    const bg = this._plan().site?.backgroundImage;
    if (!bg?.dataUrl || bg.visible === false) return;
    const img = this._bgImgCache;
    if (!img?.complete) {
      this._ensureBgImage(bg).then(() => { if (this.active) this.draw(); });
      return;
    }
    const t = this._bgTransform(bg);
    const wMM = bg.naturalWidthPx * t.scaleMMperPx;
    const hMM = bg.naturalHeightPx * t.scaleMMperPx;
    const cx = t.offsetX + wMM / 2;
    const cz = t.offsetZ + hMM / 2;
    const sc = this.worldToScreen(cx, cz);
    const sw = wMM * this.cam.scale;
    const sh = hMM * this.cam.scale;
    const rot = (bg.rotationDeg || 0) * Math.PI / 180;

    ctx.save();
    ctx.globalAlpha = typeof bg.opacity === 'number' ? bg.opacity : 0.5;
    ctx.translate(sc.x, sc.y);
    ctx.rotate(rot);
    ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);
    ctx.restore();
  }

  _drawBgCalibOverlay(ctx) {
    if (!this.ui.bgCalib || !this._bgCalib) return;
    const bg = this._plan().site?.backgroundImage;
    if (!bg?.dataUrl) return;

    ctx.save();
    ctx.fillStyle = 'rgba(44, 123, 229, 0.92)';
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    const msg = this._bgCalib.step === 1
      ? '寸法のわかる2点をクリックしてください（1点目）'
      : '2点目をクリックしてください';
    ctx.fillText(msg, 12, 24);

    const drawPt = (pt, label) => {
      const t = this._bgTransform(bg);
      const wMM = bg.naturalWidthPx * t.scaleMMperPx;
      const hMM = bg.naturalHeightPx * t.scaleMMperPx;
      const cx = t.offsetX + wMM / 2;
      const cz = t.offsetZ + hMM / 2;
      const rot = (bg.rotationDeg || 0) * Math.PI / 180;
      const lx = pt.px * t.scaleMMperPx - wMM / 2;
      const lz = pt.py * t.scaleMMperPx - hMM / 2;
      const wx = cx + lx * Math.cos(rot) - lz * Math.sin(rot);
      const wz = cz + lx * Math.sin(rot) + lz * Math.cos(rot);
      const s = this.worldToScreen(wx, wz);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#f5a623';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#1f2733';
      ctx.fillText(label, s.x + 10, s.y - 8);
    };

    if (this._bgCalib.p1) drawPt(this._bgCalib.p1, '1');
    if (this._bgCalib.p1 && this._bgCalib.p2) {
      drawPt(this._bgCalib.p2, '2');
      const t = this._bgTransform(bg);
      const wMM = bg.naturalWidthPx * t.scaleMMperPx;
      const hMM = bg.naturalHeightPx * t.scaleMMperPx;
      const cx = t.offsetX + wMM / 2;
      const cz = t.offsetZ + hMM / 2;
      const rot = (bg.rotationDeg || 0) * Math.PI / 180;
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const toWorld = (pt) => {
        const lx = pt.px * t.scaleMMperPx - wMM / 2;
        const lz = pt.py * t.scaleMMperPx - hMM / 2;
        return {
          x: cx + lx * cos - lz * sin,
          z: cz + lx * sin + lz * cos,
        };
      };
      const a = toWorld(this._bgCalib.p1);
      const b = toWorld(this._bgCalib.p2);
      const sa = this.worldToScreen(a.x, a.z);
      const sb = this.worldToScreen(b.x, b.z);
      ctx.strokeStyle = '#f5a623';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // ---- 描画 -----------------------------------------------------------------
  draw() {
    // 一覧画面や 3D 表示の間は描かない（家具アイコン用の 3D モデル読み込みが起動時に走って重くなるため）
    if (!this.ctx || !this.active) return;
    // 1 回の描画の間だけ wallsToRender の結果を使い回す（部屋の辺ごとに計算し直すと重い）
    this._renderWallsCache = new Map();
    try {
      this._drawFrame();
    } finally {
      this._renderWallsCache = null;
    }
  }

  /** 描画中なら 1 フレーム分キャッシュした wallsToRender を、壁の辺キーで引ける形で返す */
  _renderWallsByKey(floor) {
    const cache = this._renderWallsCache;
    if (cache?.has(floor)) return cache.get(floor);
    const byKey = new Map();
    for (const entry of M.wallsToRender(floor)) {
      const key = M.wallEdgeKeyFromWall(entry.wall);
      if (!byKey.has(key)) byKey.set(key, entry);
    }
    if (cache) cache.set(floor, byKey);
    return byKey;
  }

  _drawFrame() {
    const ctx = this.ctx;
    if (this._siteDraft && this.ui.tool !== 'site') this._siteDraft = null;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    ctx.fillStyle = '#eef1f4';
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    this._drawBackground(ctx);

    if (this.ui.showGrid) this._drawGrid(ctx);
    this._drawAxes(ctx);
    this.parkingSim?.drawUnder(ctx);
    this.heightLimit?.drawUnder(ctx);
    this._drawSite(ctx);

    const floor = this._floor();

    // 下階の間取りを薄く参照表示
    if (this.ui.showLowerFloorRef) {
      const lower = this._lowerFloor();
      if (lower) this._drawLowerFloorReference(ctx, lower);
    }

    // 下階の階段を上階でも同位置に表示（設置階→上階連動）
    const lowerForStairs = this._lowerFloor();
    if (lowerForStairs) {
      for (const s of (lowerForStairs.stairs || [])) {
        this._drawStair(ctx, s, false, { fromLowerFloor: lowerForStairs.id });
      }
    }

    const drawnRoomEdges = new Set();
    for (const room of floor.rooms) this._drawRoom(ctx, room, false, drawnRoomEdges);
    this._drawFloorWalls(ctx, floor);
    this._drawMaguchiWallErasure(ctx, floor);
    for (const p of (floor.partitions || [])) this._drawPartition(ctx, p, { floor });
    for (const op of (floor.openings || [])) {
      const wl = this._openingWallFor(floor, op);
      if (!wl) continue;
      this._drawOpeningSymbol(ctx, op);
    }
    for (const s of M.stairsEndingOnFloor(this._plan(), floor)) this._drawStairExteriorWalls(ctx, floor, s);
    for (const s of (floor.stairs || [])) {
      this._drawStairExteriorWalls(ctx, floor, s);
      this._drawStair(ctx, s, false);
    }
    const furn = floor.furniture || [];
    for (const f of furn) {
      if (!this._isWallMountedFurn(f)) this._drawFurniture(ctx, f);
    }
    for (const f of furn) {
      if (this._isWallMountedFurn(f)) this._drawFurniture(ctx, f);
    }
    if (this.ui.roomLabelsOnTop) {
      for (const room of floor.rooms) if (room.labelVisible !== false) this._drawRoomLabel(ctx, room);
    }
    this._drawWallHover(ctx);
    if (this.drag?.kind === 'marquee') this._drawMarquee(ctx);
    this._drawSelection(ctx);
    const guideF = this._activeFurnitureForGuides();
    if (guideF) this._drawFurnitureDistanceGuides(ctx, guideF, floor);
    this._drawRoomHandles(ctx);
    this._drawSiteHandles(ctx);
    this._drawFurnitureHandles(ctx);
    this._drawStairHandles(ctx);
    if (this.drag?.kind === 'room') this._drawRoomPreview(ctx, this.drag);
    this._drawSiteDraft(ctx);
    if (this.ui.showDimensions) this._drawWallDimensions(ctx, floor);
    this._drawBgCalibOverlay(ctx);
    this._drawBgPickOverlay(ctx);
    this.heightLimit?.drawOver(ctx);
    this.parkingSim?.drawOver(ctx);
    this._drawNorthArrow(ctx);
  }

  // ---- 敷地の描画 -------------------------------------------------------------
  /** 白フチ付きテキスト（下絵・グリッド・壁に重なっても読めるように） */
  _drawSiteText(ctx, text, x, y, { color = '#3d6b25', font = '600 11px system-ui, sans-serif' } = {}) {
    ctx.save();
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  /** 辺の外側へ少しずらして長さラベルを描く（sa→sc は画面座標。nx,nz は外向き単位法線） */
  _drawSiteEdgeLabel(ctx, sa, sc, nx, nz, mm, color) {
    if (Math.hypot(sc.x - sa.x, sc.y - sa.y) < 40) return;
    this._drawSiteText(ctx, _formatDimMm(mm), (sa.x + sc.x) / 2 + nx * 14, (sa.y + sc.y) / 2 + nz * 14, { color });
  }

  /** 多角形の外向き単位法線（世界座標）。辺の中点から法線方向に少し進んだ点が内側なら反転する */
  _siteOutwardNormal(poly, i) {
    const a = poly[i];
    const c = poly[(i + 1) % poly.length];
    const dx = c.x - a.x, dz = c.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    let nx = dz / len, nz = -dx / len;
    const probe = { x: (a.x + c.x) / 2 + nx * 60, z: (a.z + c.z) / 2 + nz * 60 };
    if (M.pointInPolygon(probe, poly)) { nx = -nx; nz = -nz; }
    return { nx, nz };
  }

  _drawSite(ctx) {
    const b = this._siteBoundary();
    if (!SITE.isValidSite(b)) return;
    const selected = this.ui.selection?.kind === 'site' && this.ui.tool === 'select';
    const bad = SITE.hasSelfIntersection(b);
    const s = b.map((p) => this.worldToScreen(p.x, p.z));
    const stroke = bad ? '#c0392b' : (selected ? '#2c7be5' : '#5b8a3c');

    ctx.save();
    ctx.beginPath();
    s.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(120,170,90,0.10)';
    ctx.fill();
    ctx.setLineDash([10, 5]);
    ctx.lineWidth = selected ? 2.5 : 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.restore();

    // 辺の長さ（常時表示。下絵との突き合わせ用）
    const labelColor = bad ? '#c0392b' : (selected ? '#1d5fbf' : '#3d6b25');
    for (let i = 0; i < b.length; i++) {
      const len = SITE.edgeLengthMM(b, i);
      if (len < 1) continue;
      const { nx, nz } = this._siteOutwardNormal(b, i);
      this._drawSiteEdgeLabel(ctx, s[i], s[(i + 1) % b.length], nx, nz, len, labelColor);
    }

    // 面積（上辺の少し上）
    const minZ = Math.min(...b.map((p) => p.z));
    const cx = (Math.min(...b.map((p) => p.x)) + Math.max(...b.map((p) => p.x))) / 2;
    const top = this.worldToScreen(cx, minZ);
    const label = bad ? '敷地の辺が交差しています' : `敷地 ${SITE.siteAreaLabel(b)}`;
    this._drawSiteText(ctx, label, top.x, top.y - 34, { color: labelColor, font: '700 12px system-ui, sans-serif' });
  }

  /** 敷地全体の移動ハンドル（丸＋十字矢印） */
  _drawSiteMoveHandle(ctx) {
    const { x, y } = this._siteMoveHandle();
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 12, 0, Math.PI * 2);
    ctx.fillStyle = '#2c7be5';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x - 7, y); ctx.lineTo(x + 7, y);
    ctx.moveTo(x, y - 7); ctx.lineTo(x, y + 7);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const tx = x + dx * 7, ty = y + dy * 7;
      ctx.moveTo(tx - dx * 3 - dy * 3, ty - dy * 3 - dx * 3);
      ctx.lineTo(tx, ty);
      ctx.lineTo(tx - dx * 3 + dy * 3, ty - dy * 3 + dx * 3);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** 選択中の敷地：移動ハンドル・頂点ハンドル・内角 */
  _drawSiteHandles(ctx) {
    if (this.ui.tool !== 'select' || this.ui.selection?.kind !== 'site') return;
    const b = this._siteBoundary();
    if (!SITE.isValidSite(b)) return;
    this._drawSiteMoveHandle(ctx);
    const n = b.length;
    for (let i = 0; i < n; i++) {
      const s = this.worldToScreen(b[i].x, b[i].z);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#2c7be5';
      ctx.stroke();

      // 内角ラベル（頂点から内側へ少しずらす）
      const prev = b[(i - 1 + n) % n];
      const next = b[(i + 1) % n];
      const ua = { x: prev.x - b[i].x, z: prev.z - b[i].z };
      const ub = { x: next.x - b[i].x, z: next.z - b[i].z };
      const la = Math.hypot(ua.x, ua.z), lb = Math.hypot(ub.x, ub.z);
      if (la < 1 || lb < 1) continue;
      let bx = ua.x / la + ub.x / lb;
      let bz = ua.z / la + ub.z / lb;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-3) continue; // ほぼ一直線
      const ang = SITE.interiorAngleDeg(b, i);
      const dir = ang > 180 ? -1 : 1;
      bx = (bx / bl) * dir;
      bz = (bz / bl) * dir;
      this._drawSiteText(ctx, `${ang.toFixed(1)}°`, s.x + bx * 26, s.y + bz * 26, {
        color: '#5a6472', font: '500 10px system-ui, sans-serif',
      });
    }
  }

  /** 作図中の下書き（確定済み線分・カーソルまでのゴム線・各辺の長さ・始点の確定マーカー） */
  _drawSiteDraft(ctx) {
    const d = this._siteDraft;
    if (!d || this.ui.tool !== 'site') return;
    const pts = d.pts;
    const sp = pts.map((p) => this.worldToScreen(p.x, p.z));
    const cur = d.cur ? this.worldToScreen(d.cur.x, d.cur.z) : null;
    const color = '#3d6b25';

    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#5b8a3c';
    if (sp.length > 1) {
      ctx.beginPath();
      sp.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    }
    if (sp.length && cur) {
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(sp[sp.length - 1].x, sp[sp.length - 1].y);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();
      if (sp.length >= 2) {
        // 閉じたときの形のプレビュー（薄く）
        ctx.strokeStyle = 'rgba(91,138,60,0.35)';
        ctx.beginPath();
        ctx.moveTo(cur.x, cur.y);
        ctx.lineTo(sp[0].x, sp[0].y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    for (const p of sp) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#5b8a3c';
      ctx.fill();
    }
    // 始点に近づくと確定できることを示すリング
    if (sp.length >= SITE.MIN_SITE_VERTICES && cur && Math.hypot(cur.x - sp[0].x, cur.y - sp[0].y) <= 12) {
      ctx.beginPath();
      ctx.arc(sp[0].x, sp[0].y, 9, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#2c7be5';
      ctx.stroke();
    }
    ctx.restore();

    // 各辺の長さ（確定済み＋カーソルまで）。法線は画面の上向き側を優先
    const segs = [];
    for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i], pts[i + 1]]);
    if (pts.length && d.cur) segs.push([pts[pts.length - 1], d.cur]);
    for (const [a, c] of segs) {
      const len = Math.hypot(c.x - a.x, c.z - a.z);
      if (len < 1) continue;
      let nx = (c.z - a.z) / len, nz = -(c.x - a.x) / len;
      if (nz > 0 || (nz === 0 && nx < 0)) { nx = -nx; nz = -nz; }
      this._drawSiteEdgeLabel(ctx, this.worldToScreen(a.x, a.z), this.worldToScreen(c.x, c.z), nx, nz, len, color);
    }
  }


  // ---- 部屋/壁/家具の描画（既存） -------------------------------------------
  _drawGrid(ctx) {
    const P = M.P_MM;
    const div = this._snapDiv();
    const sub = P / div;
    const tl = this.screenToWorld(0, 0);
    const br = this.screenToWorld(this.cssW, this.cssH);

    if (this.cam.scale * sub > 6) {
      const sX = Math.floor(tl.x / sub) * sub, eX = Math.ceil(br.x / sub) * sub;
      const sZ = Math.floor(tl.z / sub) * sub, eZ = Math.ceil(br.z / sub) * sub;
      // 0.5P の線は実線、0.25P で増える線は点線
      const half = P / 2;
      const isHalfLine = (v) => Math.abs(v / half - Math.round(v / half)) < 1e-6;
      const origin = this.worldToScreen(0, 0);
      for (const dashed of div > 2 ? [false, true] : [false]) {
        ctx.lineWidth = 1; ctx.strokeStyle = dashed ? '#d3dae3' : '#e1e6ec';
        ctx.setLineDash(dashed ? [3, 3] : []);
        // 点線の位相は図面に固定する（画面を動かしても点が流れないように）
        ctx.beginPath();
        ctx.lineDashOffset = -origin.y;
        for (let x = sX; x <= eX; x += sub) {
          if (isHalfLine(x) === dashed) continue;
          const s = this.worldToScreen(x, 0).x; ctx.moveTo(s, 0); ctx.lineTo(s, this.cssH);
        }
        ctx.stroke();
        ctx.beginPath();
        ctx.lineDashOffset = -origin.x;
        for (let z = sZ; z <= eZ; z += sub) {
          if (isHalfLine(z) === dashed) continue;
          const s = this.worldToScreen(0, z).y; ctx.moveTo(0, s); ctx.lineTo(this.cssW, s);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    }

    const sPX = Math.floor(tl.x / P) * P, ePX = Math.ceil(br.x / P) * P;
    const sPZ = Math.floor(tl.z / P) * P, ePZ = Math.ceil(br.z / P) * P;
    ctx.lineWidth = 1; ctx.strokeStyle = '#a3afc0'; ctx.beginPath();
    for (let x = sPX; x <= ePX; x += P) { const s = this.worldToScreen(x, 0).x; ctx.moveTo(s, 0); ctx.lineTo(s, this.cssH); }
    for (let z = sPZ; z <= ePZ; z += P) { const s = this.worldToScreen(0, z).y; ctx.moveTo(0, s); ctx.lineTo(this.cssW, s); }
    ctx.stroke();
  }

  _drawAxes(ctx) {
    const o = this.worldToScreen(0, 0);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(224,108,117,0.5)';
    ctx.beginPath(); ctx.moveTo(0, o.y); ctx.lineTo(this.cssW, o.y); ctx.stroke();
    ctx.strokeStyle = 'rgba(97,175,239,0.5)';
    ctx.beginPath(); ctx.moveTo(o.x, 0); ctx.lineTo(o.x, this.cssH); ctx.stroke();
  }

  /** 建物外周の壁に沿った寸法線（内側=各辺、外側=連続合計） */
  _collectExteriorWallSegments(floor) {
    const edgeMap = new Map();
    for (const wall of floor.walls) {
      const key = M.wallEdgeKey(wall.start, wall.end);
      if (!edgeMap.has(key)) edgeMap.set(key, []);
      edgeMap.get(key).push(wall);
    }

    const segments = [];
    for (const walls of edgeMap.values()) {
      if (walls.length !== 1) continue;
      const wall = walls[0];
      const room = floor.rooms.find((r) => r.id === (wall.roomId || M.inferWallRoomId(wall)));
      if (!room?.polygon) continue;
      const wn = _resolveOutwardNormal(wall, room, floor);
      if (!wn || wn.len < 1) continue;
      segments.push({
        ax: wall.start.x, az: wall.start.z,
        bx: wall.end.x, bz: wall.end.z,
        len: wn.len,
        nx: wn.nx, nz: wn.nz,
        ux: wn.ux, uz: wn.uz,
        midX: (wall.start.x + wall.end.x) / 2,
        midZ: (wall.start.z + wall.end.z) / 2,
      });
    }
    return segments;
  }

  _mergeExteriorChains(segments) {
    const used = new Set();
    const chains = [];

    const sameAxis = (a, b) => Math.abs(a.ux * b.ux + a.uz * b.uz) > 0.99
      && Math.abs(a.nx - b.nx) < 0.05 && Math.abs(a.nz - b.nz) < 0.05;

    for (let i = 0; i < segments.length; i++) {
      if (used.has(i)) continue;
      let chain = [{ ...segments[i] }];
      used.add(i);
      let changed = true;
      while (changed) {
        changed = false;
        for (let j = 0; j < segments.length; j++) {
          if (used.has(j)) continue;
          const s = segments[j];
          const first = chain[0];
          const last = chain[chain.length - 1];
          const a0 = { x: first.ax, z: first.az };
          const a1 = { x: last.bx, z: last.bz };

          if (sameAxis(last, s) && _ptNear(a1, { x: s.ax, z: s.az })) {
            chain.push({ ...s });
            used.add(j);
            changed = true;
          } else if (sameAxis(last, s) && _ptNear(a1, { x: s.bx, z: s.bz })) {
            chain.push({
              ax: s.bx, az: s.bz, bx: s.ax, bz: s.az,
              len: s.len, nx: s.nx, nz: s.nz, ux: -s.ux, uz: -s.uz,
            });
            used.add(j);
            changed = true;
          } else if (sameAxis(first, s) && _ptNear(a0, { x: s.bx, z: s.bz })) {
            chain.unshift({ ...s });
            used.add(j);
            changed = true;
          } else if (sameAxis(first, s) && _ptNear(a0, { x: s.ax, z: s.az })) {
            chain.unshift({
              ax: s.bx, az: s.bz, bx: s.ax, bz: s.az,
              len: s.len, nx: s.nx, nz: s.nz, ux: -s.ux, uz: -s.uz,
            });
            used.add(j);
            changed = true;
          }
        }
      }
      chains.push(chain);
    }
    return chains;
  }

  /** 寸法線がすべての居室ポリゴンの外に出るオフセット距離（mm） */
  _dimensionClearance(floor, x, z, nx, nz, minOff = 280) {
    for (let off = minOff; off <= 12000; off += 40) {
      const pt = { x: x + nx * off, z: z + nz * off };
      const inside = floor.rooms.some((r) => r.polygon && M.pointInPolygon(pt, r.polygon));
      if (!inside) return off;
    }
    return minOff;
  }

  _drawDimensionSegment(ctx, ax, az, bx, bz, lenMM, nx, nz, offsetMM, opts = {}) {
    const thick = opts.thick || false;
    const off = offsetMM;
    // 引出線は壁面上（頂点）から寸法線まで
    const da = { x: ax + nx * off, z: az + nz * off };
    const db = { x: bx + nx * off, z: bz + nz * off };
    const sa = this.worldToScreen(ax, az);
    const sb = this.worldToScreen(bx, bz);
    const sda = this.worldToScreen(da.x, da.z);
    const sdb = this.worldToScreen(db.x, db.z);

    const segPx = Math.hypot(sb.x - sa.x, sb.y - sa.y);
    if (segPx < 24) return;

    ctx.save();
    ctx.strokeStyle = thick ? '#2a3140' : '#4a5260';
    ctx.fillStyle = thick ? '#1f2733' : '#3d4654';
    ctx.lineWidth = thick ? 1.2 : 1;

    // 引出線（壁角 → 寸法線）
    ctx.beginPath();
    ctx.moveTo(sa.x, sa.y);
    ctx.lineTo(sda.x, sda.y);
    ctx.moveTo(sb.x, sb.y);
    ctx.lineTo(sdb.x, sdb.y);
    ctx.stroke();

    // 寸法線
    ctx.beginPath();
    ctx.moveTo(sda.x, sda.y);
    ctx.lineTo(sdb.x, sdb.y);
    ctx.stroke();

    // 端点ティック（45°）
    const tick = 4;
    const dx = sdb.x - sda.x, dy = sdb.y - sda.y;
    const dlen = Math.hypot(dx, dy) || 1;
    const tx = (-dy / dlen) * tick, ty = (dx / dlen) * tick;
    for (const p of [sda, sdb]) {
      ctx.beginPath();
      ctx.moveTo(p.x - tx - dx / dlen * tick, p.y - ty - dy / dlen * tick);
      ctx.lineTo(p.x + tx + dx / dlen * tick, p.y + ty + dy / dlen * tick);
      ctx.stroke();
    }

    // ラベル（寸法線の外側）
    const mx = (sda.x + sdb.x) / 2;
    const my = (sda.y + sdb.y) / 2;
    const label = _formatDimMm(lenMM);
    const nRef = this.worldToScreen(
      (da.x + db.x) / 2 + nx * 200,
      (da.z + db.z) / 2 + nz * 200,
    );
    let lnx = nRef.x - mx, lny = nRef.y - my;
    const lnlen = Math.hypot(lnx, lny) || 1;
    lnx /= lnlen; lny /= lnlen;
    ctx.font = `${thick ? 600 : 500} ${thick ? 12 : 11}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx + lnx * 12, my + lny * 12);
    ctx.restore();
  }

  /** 追加壁の長さ。壁の片側に 1 本ずつ出す */
  _drawPartitionDimensions(ctx, floor) {
    for (const p of floor.partitions || []) {
      const { start, end } = M.partitionEndpoints(p);
      const len = p.lengthMM;
      const nx = (end.z - start.z) / len, nz = -(end.x - start.x) / len;
      this._drawDimensionSegment(ctx, start.x, start.z, end.x, end.z, len, nx, nz, 280);
    }
  }

  _drawWallDimensions(ctx, floor) {
    this._drawPartitionDimensions(ctx, floor);
    const segments = this._collectExteriorWallSegments(floor);
    if (!segments.length) return;

    const innerOffsets = segments.map((seg) =>
      this._dimensionClearance(floor, seg.midX, seg.midZ, seg.nx, seg.nz, 280),
    );
    const baseInner = Math.max(...innerOffsets, 280);
    const outerOff = baseInner + 520;

    for (const seg of segments) {
      this._drawDimensionSegment(
        ctx, seg.ax, seg.az, seg.bx, seg.bz, seg.len,
        seg.nx, seg.nz, baseInner,
      );
    }

    const chains = this._mergeExteriorChains(segments);
    for (const chain of chains) {
      if (chain.length < 2) continue;
      const first = chain[0];
      const last = chain[chain.length - 1];
      const total = chain.reduce((s, c) => s + c.len, 0);
      this._drawDimensionSegment(
        ctx, first.ax, first.az, last.bx, last.bz, total,
        first.nx, first.nz, outerOff, { thick: true },
      );
    }
  }

  _polyPath(ctx, polygon) {
    ctx.beginPath();
    polygon.forEach((p, i) => {
      const s = this.worldToScreen(p.x, p.z);
      if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
    });
    ctx.closePath();
  }

  _drawLowerFloorReference(ctx, floor) {
    for (const room of floor.rooms) this._drawRoom(ctx, room, true);
    this._drawFloorWalls(ctx, floor, { isRef: true });
    for (const p of (floor.partitions || [])) this._drawPartition(ctx, p, { floor, isRef: true });
    for (const op of (floor.openings || [])) this._drawOpeningSymbol(ctx, op, { floor, isRef: true });
    for (const f of floor.furniture) this._drawFurniture(ctx, f, true);
  }

  _drawRoom(ctx, room, isRef = false, drawnEdgeKeys = null) {
    if (isRef) {
      const color = getRoomType(room.type).color;
      this._polyPath(ctx, room.polygon);
      ctx.fillStyle = this._hexA(color, 0.10);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(120,125,135,0.42)';
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (room.labelVisible !== false) {
        const c = M.polygonCentroid(room.polygon);
        const s = this.worldToScreen(c.x, c.z);
        const lower = this._lowerFloor();
        const prefix = lower ? `${lower.id} ` : '';
        ctx.fillStyle = 'rgba(90,98,110,0.72)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '500 11px system-ui, sans-serif';
        ctx.fillText(prefix + (room.name || getRoomType(room.type).name), s.x, s.y);
      }
      return;
    }
    const color = getRoomType(room.type).color;
    this._polyPath(ctx, room.polygon);
    ctx.fillStyle = this._hexA(color, 0.35);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = this._hexA(color, 0.9);
    this._strokeRoomEdges(ctx, room, this._floor(), { strokeStyle: this._hexA(color, 0.9), lineWidth: 1.5 }, drawnEdgeKeys);

    // 「家具より手前」のときは、家具を描いたあとでまとめて描く（_drawFrame）
    if (room.labelVisible !== false && !this.ui.roomLabelsOnTop) this._drawRoomLabel(ctx, room);
  }

  /**
   * 部屋名・畳数・日照時間のラベル。部屋の画面上の大きさに収まるよう自動で調整する：
   * 縮小 → 畳数を「○畳」だけに短縮 → 畳数を省略 → 部屋名も小さく、の順。
   * 「畳数」表示をオフにすると部屋名だけを描く。
   */
  _drawRoomLabel(ctx, room) {
    const c = M.polygonCentroid(room.polygon);
    const s = this.worldToScreen(c.x, c.z);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of room.polygon) {
      const q = this.worldToScreen(p.x, p.z);
      if (q.x < minX) minX = q.x; if (q.x > maxX) maxX = q.x;
      if (q.y < minY) minY = q.y; if (q.y > maxY) maxY = q.y;
    }
    // 重心から辺までの余白（凹形でも重心を中心に置くので、近いほうの辺で測る）
    // 壁の線（中心線から内側へ半分ほど）にかからないよう、その分も差し引く
    const wallPx = 120 * this.cam.scale * 2;
    const availW = Math.max(0, Math.min(s.x - minX, maxX - s.x) * 2 - wallPx - 4);
    const availH = Math.max(0, Math.min(s.y - minY, maxY - s.y) * 2 - wallPx - 2);

    const name = room.name || getRoomType(room.type).name;
    const areaM2 = M.polygonAreaM2(room.polygon);
    const tatamiM2 = this._plan().meta.tatamiM2 || 1.62;
    const showArea = this.ui.showRoomArea !== false;
    const daylight = this.ui.daylight;
    const hasSun = this.ui.showRoomDaylight !== false
      && !!daylight && Object.prototype.hasOwnProperty.call(daylight, room.id);
    const hrs = hasSun ? daylight[room.id] : 0;

    const NAME = 13, AREA = 15, SUN = 11, MIN = 8;
    const measure = (text, weight, px) => {
      ctx.font = `${weight} ${px}px system-ui, sans-serif`;
      return ctx.measureText(text).width;
    };
    // 候補を詳しい順に試し、縮小率 0.75 以上で収まる最初のものを使う
    const candidates = [];
    if (showArea) {
      candidates.push({ area: M.formatAreaLabel(areaM2, tatamiM2), sun: hasSun });
      candidates.push({ area: `${M.tatamiCount(areaM2, tatamiM2).toFixed(1)}畳`, sun: hasSun });
      candidates.push({ area: `${M.tatamiCount(areaM2, tatamiM2).toFixed(1)}畳`, sun: false });
    } else {
      candidates.push({ area: null, sun: hasSun });
    }
    candidates.push({ area: null, sun: false });

    let pick = null, k = 1;
    for (const cand of candidates) {
      const sunText = cand.sun ? `☀ ${hrs.toFixed(1)}h` : null;
      const w = Math.max(
        measure(name, 600, NAME),
        cand.area ? measure(cand.area, 700, AREA) : 0,
        sunText ? measure(sunText, 600, SUN) : 0,
      );
      const h = NAME * 1.25 + (cand.area ? AREA * 1.25 : 0) + (sunText ? SUN * 1.3 : 0);
      const kk = Math.min(1, availW / Math.max(w, 1), availH / h);
      pick = { ...cand, sunText }; k = kk;
      if (kk >= 0.75) break;
    }
    // 部屋名だけでも入らないときは最小サイズで描く（はみ出しても名前は残す）
    k = Math.max(k, MIN / NAME);

    const lines = [{ text: name, weight: 600, px: NAME * k, color: '#1f2733' }];
    if (pick.area) lines.push({ text: pick.area, weight: 700, px: Math.max(MIN, AREA * k), color: '#3d4654' });
    if (pick.sunText) lines.push({ text: pick.sunText, weight: 600, px: Math.max(MIN, SUN * k), color: hrs > 0 ? '#c8860a' : '#8a93a0' });
    const heights = lines.map((l) => l.px * 1.25);
    let y = s.y - heights.reduce((a, b) => a + b, 0) / 2;

    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    lines.forEach((l, i) => {
      const cy = y + heights[i] / 2;
      ctx.font = `${l.weight} ${l.px}px system-ui, sans-serif`;
      // 白いふちどりで、家具や壁の線の上でも読めるようにする
      ctx.lineWidth = Math.max(2, l.px * 0.22);
      ctx.strokeText(l.text, s.x, cy);
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, s.x, cy);
      y += heights[i];
    });
    ctx.restore();
  }

  _openingsOnWall(floor, wall) {
    return M.openingsForWall(floor, wall);
  }

  /** 建具リストから壁中心線のギャップ区間を生成（offsetMM は描画壁基準） */
  _gapsFromOps(wall, ops, { types = null } = {}) {
    const len = Math.hypot(wall.end.x - wall.start.x, wall.end.z - wall.start.z);
    if (len < 1) return [];
    return ops
      .filter((op) => !types || types.includes(op.type))
      .map((op) => ({
        start: Math.max(0, op.offsetMM - op.widthMM / 2),
        end: Math.min(len, op.offsetMM + op.widthMM / 2),
      }))
      .filter((g) => g.end - g.start > 0.5)
      .sort((a, b) => a.start - b.start);
  }

  /** 壁上の建具による中心線ギャップ（mm、壁始点からの距離） */
  _openingGapRanges(floor, wall, { types = null } = {}) {
    if (!wall) return [];
    const len = Math.hypot(wall.end.x - wall.start.x, wall.end.z - wall.start.z);
    if (len < 1) return [];
    const key = M.wallEdgeKeyFromWall(wall);

    const rendered = this._renderWallsByKey(floor).get(key);
    if (rendered) {
      return rendered.ops
        .filter((op) => !types || types.includes(op.type))
        .map((op) => {
          const off = M.openingOffsetOnWall(op, floor, wall);
          return {
            start: Math.max(0, off - op.widthMM / 2),
            end: Math.min(len, off + op.widthMM / 2),
          };
        })
        .filter((g) => g.end - g.start > 0.5)
        .sort((a, b) => a.start - b.start);
    }

    return this._openingsOnWall(floor, wall)
      .filter((op) => !types || types.includes(op.type))
      .map((op) => {
        const off = M.openingOffsetOnWall(op, floor, wall);
        return {
          start: Math.max(0, off - op.widthMM / 2),
          end: Math.min(len, off + op.widthMM / 2),
        };
      })
      .filter((g) => g.end - g.start > 0.5)
      .sort((a, b) => a.start - b.start);
  }

  _strokeSegmentWithMMGaps(ctx, a, b, gapsMM) {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1) return;
    const ux = dx / len;
    const uz = dz / len;
    let cur = 0;
    const draw = (t0, t1) => {
      if (t1 - t0 < 0.5) return;
      const p0 = this.worldToScreen(a.x + ux * t0, a.z + uz * t0);
      const p1 = this.worldToScreen(a.x + ux * t1, a.z + uz * t1);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    };
    for (const g of gapsMM) {
      draw(cur, g.start);
      cur = Math.max(cur, g.end);
    }
    draw(cur, len);
  }

  /** 部屋輪郭：間口位置では辺線を描かない（共有辺は1回だけ描画） */
  _strokeRoomEdges(ctx, room, floor, style = {}, drawnEdgeKeys = null) {
    const poly = room.polygon;
    ctx.lineWidth = style.lineWidth ?? 1.5;
    ctx.strokeStyle = style.strokeStyle ?? '#4a5260';
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const edgeKey = M.wallEdgeKey(a, b);
      if (drawnEdgeKeys?.has(edgeKey)) continue;
      drawnEdgeKeys?.add(edgeKey);
      const wall = floor.walls.find((w) => w.id === `w_${room.id}_${i}`);
      const gaps = this._openingGapRanges(floor, wall, { types: ['maguchi'] });
      this._strokeSegmentWithMMGaps(ctx, a, b, gaps);
    }
  }

  /** 3D と同じ wallsToRender で壁中心線を描画（共有壁・建具オフセットを正しく解決） */
  _drawFloorWalls(ctx, floor, opts = {}) {
    const seen = new Set();
    for (const { wall, ops } of M.wallsToRender(floor)) {
      const key = M.wallEdgeKeyFromWall(wall);
      if (seen.has(key)) continue;
      seen.add(key);
      this._drawWall(ctx, wall, { ...opts, floor, wallOps: ops });
    }
  }

  /** 間口位置の壁帯を背景色で消去（部屋輪郭線の重なりも含む） */
  _drawMaguchiWallErasure(ctx, floor) {
    for (const { wall, ops } of M.wallsToRender(floor)) {
      const maguchiOps = ops.filter((op) => op.type === 'maguchi');
      if (!maguchiOps.length) continue;
      const ax = wall.start.x;
      const az = wall.start.z;
      const dx = wall.end.x - ax;
      const dz = wall.end.z - az;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const ux = dx / len;
      const uz = dz / len;
      const px = Math.max(4, (wall.thicknessMM || 120) * this.cam.scale + 4);
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.lineWidth = px;
      ctx.strokeStyle = '#eef1f4';
      for (const g of this._gapsFromOps(wall, maguchiOps)) {
        const sa = this.worldToScreen(ax + ux * g.start, az + uz * g.start);
        const sb = this.worldToScreen(ax + ux * g.end, az + uz * g.end);
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _partitionCorners(p) {
    const rad = (p.rotationDeg || 0) * Math.PI / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const hw = p.lengthMM / 2;
    const hd = (p.thicknessMM || 120) / 2;
    return [
      { x: -hw, z: -hd }, { x: hw, z: -hd }, { x: hw, z: hd }, { x: -hw, z: hd },
    ].map((pt) => ({
      x: p.x + pt.x * cos - pt.z * sin,
      z: p.z + pt.x * sin + pt.z * cos,
    }));
  }

  _partitionHitDist(sx, sy, p) {
    const { start, end } = M.partitionEndpoints(p);
    const sa = this.worldToScreen(start.x, start.z);
    const sb = this.worldToScreen(end.x, end.z);
    const hitPx = Math.max(12, (p.thicknessMM || 120) * this.cam.scale * 0.55);
    return ptSegDistScreen(sx, sy, sa, sb) - hitPx * 0.35;
  }

  _partitionAt(sx, sy) {
    const floor = this._floor();
    const HIT = 14;
    let best = null;
    let bestDist = HIT;
    for (let i = (floor.partitions || []).length - 1; i >= 0; i--) {
      const p = floor.partitions[i];
      const d = this._partitionHitDist(sx, sy, p);
      if (d <= bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best;
  }

  /** 追加壁の塗りつぶし部分（建具の幅を抜いた区間ごとの四隅） */
  _partitionSolidPolygons(floor, p) {
    const { start } = M.partitionEndpoints(p);
    const len = p.lengthMM;
    const gaps = this._gapsFromOps(M.partitionWall(floor, p), M.openingsForPartition(floor, p.id));
    const spans = [];
    let cur = 0;
    for (const g of gaps) {
      if (g.start - cur > 0.5) spans.push([cur, g.start]);
      cur = Math.max(cur, g.end);
    }
    if (len - cur > 0.5) spans.push([cur, len]);
    const rad = (p.rotationDeg || 0) * Math.PI / 180;
    const ux = Math.cos(rad), uz = Math.sin(rad);
    return spans.map(([a, b]) => this._partitionCorners({
      ...p, x: start.x + ux * (a + b) / 2, z: start.z + uz * (a + b) / 2, lengthMM: b - a,
    }));
  }

  _drawPartition(ctx, p, { floor = this._floor(), isRef = false } = {}) {
    const corners = this._partitionCorners(p);
    if (isRef) {
      // 下の階は部屋の壁と同じ薄い色で（選択や操作の対象にはしない）
      for (const poly of this._partitionSolidPolygons(floor, p)) {
        this._polyPath(ctx, poly);
        ctx.fillStyle = 'rgba(130,130,135,0.38)';
        ctx.fill();
      }
      return;
    }
    const isSelected = this.ui.selection?.kind === 'partition'
      && this.ui.selection.id === p.id
      && this.ui.tool === 'select';

    // 部屋の壁と同じ濃い塗り。長さと厚みは追加壁の実寸のまま
    for (const poly of this._partitionSolidPolygons(floor, p)) {
      this._polyPath(ctx, poly);
      ctx.fillStyle = '#4a5260';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#4a5260';
      ctx.stroke();
    }
    if (isSelected) {
      this._polyPath(ctx, corners);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#2c7be5';
      ctx.stroke();
    }

    if (isSelected) {
      const handleOverride = (this.drag?.kind === 'rotate-partition' && this.drag.id === p.id)
        ? this.drag.tempHandleW : null;
      const g = this._partitionRotateLayout(p, handleOverride);
      if (g) this._drawGreenRotateHandle(ctx, g.centerW, g.handleW);
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#2c7be5';
      ctx.lineWidth = 2;
      for (const h of this._partitionEndHandles(p)) {
        ctx.fillRect(h.x - 5, h.y - 5, 10, 10);
        ctx.strokeRect(h.x - 5, h.y - 5, 10, 10);
      }
      ctx.restore();
    }
  }

  _drawWall(ctx, wall, opts = {}) {
    const floor = opts.floor || this._floor();
    if (M.isWallEdgeRemoved(floor, wall)) return;
    const isRef = !!opts.isRef;

    const ax = wall.start.x, az = wall.start.z;
    const bx = wall.end.x, bz = wall.end.z;
    const dx = bx - ax, dz = bz - az;
    const lenMM = Math.hypot(dx, dz);
    if (lenMM < 1) return;
    const ux = dx / lenMM, uz = dz / lenMM;

    const px = Math.max(isRef ? 1 : 2, wall.thicknessMM * this.cam.scale);
    ctx.lineCap = 'square';
    ctx.lineWidth = px;
    ctx.strokeStyle = isRef ? 'rgba(130,130,135,0.38)' : '#4a5260';

    const seg = (fromMM, toMM) => {
      if (toMM - fromMM < 1) return;
      const sa = this.worldToScreen(ax + ux * fromMM, az + uz * fromMM);
      const sb = this.worldToScreen(ax + ux * toMM,   az + uz * toMM);
      ctx.beginPath(); ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y); ctx.stroke();
    };

    const gaps = opts.wallOps
      ? this._gapsFromOps(wall, opts.wallOps)
      : this._openingGapRanges(floor, wall);
    let cur = 0;
    for (const g of gaps) {
      seg(cur, g.start);
      cur = g.end;
    }
    seg(cur, lenMM);
    ctx.lineCap = 'butt';
  }

  // MyHomeCloud 仕様のドア記号（黒線の弧＋扉、選択時は青枠＋緑回転ハンドル）
  _drawDoorSymbol(ctx, wall, opening) {
    const isSelected = this.ui.selection?.kind === 'opening'
      && this.ui.selection.id === opening.id
      && this.ui.tool === 'select';
    const handleOverride = (this.drag?.kind === 'rotate-door' && this.drag.id === opening.id)
      ? this.drag.tempHandleW : null;
    const g = this._doorLayout(wall, opening, handleOverride);
    if (!g) return;

    const ax = wall.start.x, az = wall.start.z;
    const { halfT, oStart, oEnd, ux, uz, nx, nz } = g;

    const axes = openingWallAxes(wall, opening);
    if (axes) {
      this._drawOpeningPanel2D(ctx, axes, this._openingPanelStyle(opening, {}));
    }

    const hingeS = this.worldToScreen(g.hingeW.x, g.hingeW.z);
    const otherS = this.worldToScreen(g.otherW.x, g.otherW.z);
    const leafS = this.worldToScreen(g.leafEndW.x, g.leafEndW.z);
    const r = Math.hypot(otherS.x - hingeS.x, otherS.y - hingeS.y);
    const closedAng = Math.atan2(otherS.y - hingeS.y, otherS.x - hingeS.x);
    const openAng = Math.atan2(leafS.y - hingeS.y, leafS.x - hingeS.x);
    const ccw = this._normAng(openAng - closedAng) > 0;

    // 開き弧＋扉
    ctx.strokeStyle = '#4a3020';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(hingeS.x, hingeS.y, r, closedAng, openAng, !ccw);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(hingeS.x, hingeS.y);
    ctx.lineTo(leafS.x, leafS.y);
    ctx.stroke();

    if (isSelected) {
      // 選択枠（壁厚内の青矩形）
      const corners = [
        [oStart, halfT], [oEnd, halfT], [oEnd, -halfT], [oStart, -halfT],
      ].map(([off, nt]) => this.worldToScreen(ax + ux * off + nx * nt, az + uz * off + nz * nt));
      ctx.strokeStyle = '#2c7be5';
      ctx.lineWidth = 2;
      ctx.beginPath();
      corners.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
      ctx.closePath();
      ctx.stroke();

      // 回転ハンドル（開口中心から垂直な青線＋緑丸）
      this._drawGreenRotateHandle(ctx, g.centerW, g.handleW);

      // 端点ハンドル（幅調整）
      const pts = this._openingWorldPoints(wall, opening);
      if (pts) {
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#2c7be5';
        ctx.lineWidth = 2;
        for (const pw of [pts.start, pts.end]) {
          const pt = this.worldToScreen(pw.x, pw.z);
          ctx.beginPath(); ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();
        }
      }
    }
  }

  // ---- 建具プラン記号（窓風パネル＋種別オーバーレイ） ------------------------

  _openingPanelStyle(opening, opts = {}) {
    const isRef = !!opts.isRef;
    if (opening.type === 'door') {
      return {
        fill: isRef ? 'rgba(200,190,175,0.35)' : 'rgba(232, 220, 200, 0.82)',
        stroke: isRef ? 'rgba(90,80,70,0.55)' : '#6b5344',
        glassStroke: null,
        glassLines: false,
        lineWidth: isRef ? 1 : 1.5,
      };
    }
    return {
      fill: isRef ? 'rgba(150,190,220,0.28)' : 'rgba(178, 220, 245, 0.72)',
      stroke: isRef ? 'rgba(70,100,120,0.55)' : '#1e6d8c',
      glassStroke: isRef ? 'rgba(70,130,160,0.55)' : '#2d8eb8',
      glassLines: true,
      lineWidth: isRef ? 1 : 1.5,
    };
  }

  /** 壁厚いっぱいの窓風パネル（建具共通ベース） */
  _drawOpeningPanel2D(ctx, g, style = {}) {
    const { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd } = g;
    const inset = style.inset ?? 0.06;
    const nOut = halfT * (1 - inset);
    const pad = Math.max(8, (oEnd - oStart) * 0.03);

    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, oStart, oEnd, -nOut, nOut, {
      fill: style.fill,
      stroke: style.stroke,
      lineWidth: style.lineWidth ?? 1.5,
    });

    if (style.glassLines !== false && style.glassStroke) {
      ctx.strokeStyle = style.glassStroke;
      ctx.lineWidth = 1;
      const gap = halfT * 0.18;
      for (const nOff of [gap, -gap]) {
        this._drawWallLocalSeg(
          ctx, ax, az, ux, uz, nx, nz,
          oStart + pad, nOff, oEnd - pad, nOff,
          { stroke: style.glassStroke, lineWidth: 1 },
        );
      }
    }
  }

  _drawOpeningEndCaps(ctx, ax, az, ux, uz, nx, nz, halfT, oStart, oEnd, stroke = '#4a5260') {
    ctx.lineWidth = 1;
    ctx.strokeStyle = stroke;
    for (const offMM of [oStart, oEnd]) {
      const pA = this.worldToScreen(ax + ux * offMM + nx * halfT, az + uz * offMM + nz * halfT);
      const pB = this.worldToScreen(ax + ux * offMM - nx * halfT, az + uz * offMM - nz * halfT);
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.stroke();
    }
  }

  _drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, off0, off1, n0, n1, style = {}) {
    const corners = [[off0, n0], [off1, n0], [off1, n1], [off0, n1]];
    ctx.beginPath();
    for (let i = 0; i < corners.length; i++) {
      const [o, n] = corners[i];
      const p = this.worldToScreen(ax + ux * o + nx * n, az + uz * o + nz * n);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    if (style.fill) {
      ctx.fillStyle = style.fill;
      ctx.fill();
    }
    ctx.strokeStyle = style.stroke || '#1a1a1a';
    ctx.lineWidth = style.lineWidth || 1;
    if (style.dash?.length) ctx.setLineDash(style.dash);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  _drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, o0, n0, o1, n1, style = {}) {
    const p0 = this.worldToScreen(ax + ux * o0 + nx * n0, az + uz * o0 + nz * n0);
    const p1 = this.worldToScreen(ax + ux * o1 + nx * n1, az + uz * o1 + nz * n1);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.strokeStyle = style.stroke || '#1a1a1a';
    ctx.lineWidth = style.lineWidth || 1;
    if (style.dash?.length) ctx.setLineDash(style.dash);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  _openingWallAxes(wall, opening) {
    return openingWallAxes(wall, opening);
  }

  /** FIX窓（1P） */
  _drawFix1Symbol(ctx, wall, opening, opts = {}) {
    const g = this._openingWallAxes(wall, opening);
    if (!g) return;
    this._drawOpeningPanel2D(ctx, g, this._openingPanelStyle(opening, opts));
  }

  /** ハイサイドライト・地窓。ハイサイドは平面の切断面より上にあるので破線、地窓は実線 1 本で描き分ける */
  _drawSlitWindowSymbol(ctx, wall, opening, opts = {}) {
    const g = this._openingWallAxes(wall, opening);
    if (!g) return;
    const { ax, az, ux, uz, nx, nz, oStart, oEnd } = g;
    const style = this._openingPanelStyle(opening, opts);
    this._drawOpeningPanel2D(ctx, g, { ...style, glassLines: false });
    this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, oStart, 0, oEnd, 0, {
      stroke: style.glassStroke || style.stroke,
      lineWidth: 1.5,
      dash: opening.type === 'highside' ? [6, 4] : [],
    });
  }

  /** 片引き（1.5P） */
  _drawHikiteSymbol(ctx, wall, opening, opts = {}) {
    const g = this._openingWallAxes(wall, opening);
    if (!g) return;
    const { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd } = g;
    const style = this._openingPanelStyle(opening, opts);
    const w = oEnd - oStart;
    // mirror なら戸と引き込み側を壁方向に入れ替える（左右反転）
    const doorW = w * (M.P_MM / (M.P_MM * 1.5));
    const doorS = opening.mirror ? oEnd - doorW : oStart;
    const doorE = doorS + doorW;
    const slideEnd = opening.mirror ? doorS : doorE;
    const pocketS = opening.mirror ? oStart : doorE;
    const pocketE = opening.mirror ? doorS : oEnd;
    const pocketFar = opening.mirror ? oStart : oEnd;
    const nOut = halfT * 0.94;
    const nIn = halfT * 0.06;

    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, doorS, doorE, -nOut, nOut, {
      fill: style.fill, stroke: style.stroke, lineWidth: style.lineWidth,
    });
    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, pocketS, pocketE, nIn, nOut * 0.55, {
      fill: 'rgba(255,255,255,0.55)', stroke: style.stroke, lineWidth: 1,
    });
    ctx.strokeStyle = style.glassStroke || style.stroke;
    ctx.lineWidth = 1;
    this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, slideEnd, nIn, slideEnd, nOut * 0.55, { stroke: style.stroke });
    this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, slideEnd, (nIn + nOut * 0.55) / 2, pocketFar, (nIn + nOut * 0.55) / 2, {
      stroke: style.glassStroke || style.stroke, dash: [4, 3],
    });
  }

  /**
   * クローゼット折れ戸。壁厚内に閉じた戸を描き、開いたときに折れて出る向きへ
   * 「＜」型の折れ線を描く（両開きは左右から＜＞、片開き oreto1 は吊り元の片側だけ）。
   * 出る向きは緑の回転ハンドル（wallFaceSign）、片開きの吊り元は mirror（false=始点側）に従う。
   */
  _drawOretoSymbol(ctx, wall, opening, opts = {}) {
    const g = this._openingWallAxes(wall, opening);
    if (!g) return;
    const { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd } = g;
    const style = this._openingPanelStyle({ type: 'door' }, opts);
    const w = oEnd - oStart;
    const nOut = halfT * 0.94;
    // 折れて出る向き = 緑の回転ハンドルの向き（内向き法線 × wallFaceSign）
    const rot = this._openingRotateLayout(wall, opening);
    const towardX = rot ? rot.handleW.x - rot.centerW.x : nx;
    const towardZ = rot ? rot.handleW.z - rot.centerW.z : nz;
    const side = towardX * nx + towardZ * nz >= 0 ? 1 : -1;
    const face = side * halfT;

    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, oStart, oEnd, -nOut * 0.35, nOut * 0.35, {
      fill: style.fill, stroke: style.stroke, lineWidth: style.lineWidth,
    });
    // 2 枚 1 組の戸が半開きに折れた形（開き角 60°）。両開きは左右に 1 組ずつ
    const single = opening.type === 'oreto1';
    const leaf = single ? w / 2 : w / 4;
    const jambs = single
      ? [opening.mirror ? [oEnd, -1] : [oStart, 1]]
      : [[oStart, 1], [oEnd, -1]];
    const dx = leaf * Math.cos(Math.PI / 3);
    const dn = leaf * Math.sin(Math.PI / 3) * side;
    const lw = opts.isRef ? 1 : 1.5;
    for (const [jamb, dir] of jambs) {
      const apex = jamb + dir * dx;
      const tip = jamb + dir * dx * 2;
      this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, jamb, face, apex, face + dn, { stroke: style.stroke, lineWidth: lw });
      this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, apex, face + dn, tip, face, { stroke: style.stroke, lineWidth: lw });
    }
  }

  /** 引違2枚（2P） */
  _drawHikichigai2Symbol(ctx, wall, opening, opts = {}) {
    const g = this._openingWallAxes(wall, opening);
    if (!g) return;
    const { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd } = g;
    const style = this._openingPanelStyle(opening, opts);
    const w = oEnd - oStart;
    const overlap = Math.min(120, w * 0.12);
    const mid = (oStart + oEnd) / 2;
    const p1End = mid + overlap / 2;
    const p2Start = mid - overlap / 2;
    const nOut = halfT * 0.94;
    const nIn = halfT * 0.06;

    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, oStart, p1End, -nOut, nOut, {
      fill: style.fill, stroke: style.stroke, lineWidth: style.lineWidth,
    });
    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, p2Start, oEnd, nIn, nOut, {
      fill: style.fill, stroke: style.stroke, lineWidth: style.lineWidth,
    });
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = 1.2;
    this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, mid, -nOut, mid, nOut, { stroke: style.stroke });
  }

  /** 引違3枚（3P） */
  _drawHikichigai3Symbol(ctx, wall, opening, opts = {}) {
    const g = this._openingWallAxes(wall, opening);
    if (!g) return;
    const { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd } = g;
    const style = this._openingPanelStyle(opening, opts);
    const w = oEnd - oStart;
    const overlap = Math.min(100, w * 0.08);
    const panelW = w / 3 + overlap;
    const nOut = halfT * 0.94;
    const nMid = halfT * 0.06;

    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, oStart, oStart + panelW, -nOut, nOut, {
      fill: style.fill, stroke: style.stroke, lineWidth: style.lineWidth,
    });
    const c0 = (oStart + oEnd) / 2 - panelW / 2;
    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, c0, c0 + panelW, -nMid, nMid, {
      fill: style.fill, stroke: style.stroke, lineWidth: style.lineWidth,
    });
    this._drawWallLocalRect(ctx, ax, az, ux, uz, nx, nz, oEnd - panelW, oEnd, -nOut, nOut, {
      fill: style.fill, stroke: style.stroke, lineWidth: style.lineWidth,
    });
    const tick1 = oStart + panelW - overlap * 0.55;
    const tick2 = oEnd - panelW + overlap * 0.55;
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = 1.2;
    this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, tick1, -nOut, tick1, nOut, { stroke: style.stroke });
    this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, tick2, -nOut, tick2, nOut, { stroke: style.stroke });
  }

  _drawOpeningSelectionChrome(ctx, wall, opening, isSelected) {
    if (!isSelected) return;
    const pts = this._openingWorldPoints(wall, opening);
    if (pts) {
      const sa = this.worldToScreen(pts.start.x, pts.start.z);
      const sb = this.worldToScreen(pts.end.x, pts.end.z);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#2c7be5';
      ctx.lineWidth = 2;
      for (const pt of [sa, sb]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    const handleOverride = (this.drag?.kind === 'rotate-opening' && this.drag.id === opening.id)
      ? this.drag.tempHandleW : null;
    const g = this._openingRotateLayout(wall, opening, handleOverride);
    if (g) this._drawGreenRotateHandle(ctx, g.centerW, g.handleW);
  }

  // 間口記号（壁線は消去済み・開口端のみ表示）
  _drawMaguchiSymbol(ctx, wall, opening, opts = {}) {
    const isSelected = opts.isSelected;
    const g = openingWallAxes(wall, opening);
    if (!g) return;
    const { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd } = g;

    ctx.strokeStyle = isSelected ? '#c06020' : '#a05828';
    ctx.lineWidth = isSelected ? 2.5 : 2;
    ctx.setLineDash([]);

    // 開口両端（壁厚いっぱいのキャップ）
    for (const offMM of [oStart, oEnd]) {
      const pA = this.worldToScreen(ax + ux * offMM + nx * halfT, az + uz * offMM + nz * halfT);
      const pB = this.worldToScreen(ax + ux * offMM - nx * halfT, az + uz * offMM - nz * halfT);
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.stroke();
    }

    const midOff = (oStart + oEnd) / 2;
    const midW = {
      x: ax + ux * midOff,
      z: az + uz * midOff,
    };
    const midS = this.worldToScreen(midW.x, midW.z);
    const lenPx = Math.hypot(
      this.worldToScreen(ax + ux * oEnd, az + uz * oEnd).x - this.worldToScreen(ax + ux * oStart, az + uz * oStart).x,
      this.worldToScreen(ax + ux * oEnd, az + uz * oEnd).y - this.worldToScreen(ax + ux * oStart, az + uz * oStart).y,
    );
    if (lenPx > 22) {
      ctx.fillStyle = isSelected ? '#c06020' : '#a05828';
      ctx.font = `${Math.max(9, Math.min(11, lenPx * 0.16))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('口', midS.x, midS.y);
    }
  }

  // 建具記号（壁の隙間に上書き）
  _drawOpeningSymbol(ctx, opening, opts = {}) {
    const floor = opts.floor || this._floor();
    const isRef = !!opts.isRef;
    const wall = this._openingWallFor(floor, opening);
    if (!wall) return;
    const pts = this._openingWorldPoints(wall, opening);
    if (!pts) return;

    const g = openingWallAxes(wall, opening);
    if (!g) return;
    const { ax, az, ux, uz, nx, nz, halfT, oStart, oEnd } = g;

    if (isRef) {
      const refDrawers = {
        door: () => {
          this._drawOpeningPanel2D(ctx, g, this._openingPanelStyle(opening, { isRef: true }));
        },
        window: () => this._drawOpeningPanel2D(ctx, g, this._openingPanelStyle(opening, { isRef: true })),
        sliding: () => this._drawOpeningPanel2D(ctx, g, this._openingPanelStyle(opening, { isRef: true })),
        fix1: () => this._drawFix1Symbol(ctx, wall, opening, { isRef: true }),
        highside: () => this._drawSlitWindowSymbol(ctx, wall, opening, { isRef: true }),
        jimado: () => this._drawSlitWindowSymbol(ctx, wall, opening, { isRef: true }),
        hikite: () => this._drawHikiteSymbol(ctx, wall, opening, { isRef: true }),
        hikichigai2: () => this._drawHikichigai2Symbol(ctx, wall, opening, { isRef: true }),
        hikichigai3: () => this._drawHikichigai3Symbol(ctx, wall, opening, { isRef: true }),
        oreto: () => this._drawOretoSymbol(ctx, wall, opening, { isRef: true }),
        oreto1: () => this._drawOretoSymbol(ctx, wall, opening, { isRef: true }),
      };
      if (refDrawers[opening.type]) {
        refDrawers[opening.type]();
        return;
      }
      if (opening.type === 'maguchi') {
        this._drawMaguchiSymbol(ctx, wall, opening, { isSelected: false });
        return;
      }
      this._drawOpeningPanel2D(ctx, g, this._openingPanelStyle(opening, { isRef: true }));
      return;
    }

    if (opening.type === 'door') {
      this._drawDoorSymbol(ctx, wall, opening);
      return;
    }

    const isSelected = this.ui.selection?.kind === 'opening'
      && this.ui.selection.id === opening.id
      && this.ui.tool === 'select';

    if (opening.type === 'maguchi') {
      this._drawMaguchiSymbol(ctx, wall, opening, { isSelected });
      if (isSelected) {
        const capPts = this._openingWorldPoints(wall, opening);
        if (capPts) {
          const sa = this.worldToScreen(capPts.start.x, capPts.start.z);
          const sb = this.worldToScreen(capPts.end.x, capPts.end.z);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#2c7be5';
          ctx.lineWidth = 2;
          for (const pt of [sa, sb]) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
      }
      return;
    }

    const planDrawers = {
      fix1: () => this._drawFix1Symbol(ctx, wall, opening, { isRef, isSelected }),
      highside: () => this._drawSlitWindowSymbol(ctx, wall, opening, { isRef, isSelected }),
      jimado: () => this._drawSlitWindowSymbol(ctx, wall, opening, { isRef, isSelected }),
      hikite: () => this._drawHikiteSymbol(ctx, wall, opening, { isRef, isSelected }),
      hikichigai2: () => this._drawHikichigai2Symbol(ctx, wall, opening, { isRef, isSelected }),
      hikichigai3: () => this._drawHikichigai3Symbol(ctx, wall, opening, { isRef, isSelected }),
      oreto: () => this._drawOretoSymbol(ctx, wall, opening, { isRef, isSelected }),
      oreto1: () => this._drawOretoSymbol(ctx, wall, opening, { isRef, isSelected }),
    };
    if (planDrawers[opening.type]) {
      planDrawers[opening.type]();
      if (!isRef) this._drawOpeningSelectionChrome(ctx, wall, opening, isSelected);
      return;
    }

    // 窓 / 掃き出し窓
    this._drawOpeningPanel2D(ctx, g, this._openingPanelStyle(opening, { isRef }));
    if (opening.type === 'sliding') {
      const midMM = (oStart + oEnd) / 2;
      const style = this._openingPanelStyle(opening, { isRef });
      ctx.strokeStyle = style.glassStroke || style.stroke;
      ctx.lineWidth = 1.2;
      this._drawWallLocalSeg(ctx, ax, az, ux, uz, nx, nz, midMM, -halfT * 0.88, midMM, halfT * 0.88, {
        stroke: style.glassStroke || style.stroke,
      });
    }

    if (isSelected) {
      this._drawOpeningSelectionChrome(ctx, wall, opening, isSelected);
    }
  }

  _furnitureCorners(f) {
    return _furnitureCornersFrom(f);
  }

  _activeFurnitureForGuides() {
    const floor = this._floor();
    if (this.drag?.kind === 'move-furniture') {
      return floor.furniture.find((x) => x.id === this.drag.id) || null;
    }
    const sel = this.ui.selection;
    if (sel?.kind === 'furniture') {
      return floor.furniture.find((x) => x.id === sel.id) || null;
    }
    return null;
  }

  _drawFurnitureDistanceGuides(ctx, f, floor) {
    const edges = _furnitureEdgesFrom(f);
    const wallFaces = _collectWallInnerFaces(floor, { x: f.x, z: f.z });
    const others = floor.furniture.filter((x) => x.id !== f.id);

    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1;
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const labels = [];
    for (const edge of edges) {
      let wallHit = null;
      for (const face of wallFaces) {
        const hit = _edgeToWallInnerGap(edge, face);
        if (!hit || hit.gap > FURNITURE_DIST_SHOW_MAX_MM) continue;
        if (!wallHit || hit.gap < wallHit.gap) wallHit = hit;
      }
      if (wallHit) this._drawFurnitureDistGuide(ctx, edge.mid, wallHit.target, wallHit.gap, '#2c5080', labels);

      let furnHit = null;
      for (const other of others) {
        for (const oe of _furnitureEdgesFrom(other)) {
          const hit = _edgeToFurnitureGap(edge, oe);
          if (!hit || hit.gap > FURNITURE_DIST_SHOW_MAX_MM) continue;
          if (furnHit && hit.gap >= furnHit.gap) continue;
          if (this._wallBlocks(floor, edge.mid, hit.target)) continue;
          furnHit = hit;
        }
      }
      if (furnHit) this._drawFurnitureDistGuide(ctx, edge.mid, furnHit.target, furnHit.gap, '#9a6530', labels);
    }
    // 数字は全部の線を引いた後に描く（後の線が数字を横切らないように）
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffff';
    ctx.setLineDash([]);
    const placed = [];
    for (const l of labels) {
      const at = placeLabel(placed, l.x, l.y, ctx.measureText(l.text).width + 4);
      ctx.strokeText(l.text, at.x, at.y);
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, at.x, at.y);
    }
    ctx.restore();
  }

  /** a から b の間に壁・追加壁があるか（間口の部分は通り抜けられる） */
  _wallBlocks(floor, a, b) {
    return M.allWalls(floor).some((wall) => {
      const at = wallCrossingDist(a, b, wall);
      if (at == null) return false;
      return !this._openingGapRanges(floor, wall, { types: ['maguchi'] })
        .some((g) => at >= g.start && at <= g.end);
    });
  }

  _drawFurnitureDistGuide(ctx, fromW, toW, distMM, color, labels) {
    const sa = this.worldToScreen(fromW.x, fromW.z);
    const sb = this.worldToScreen(toW.x, toW.z);
    if (Math.hypot(sb.x - sa.x, sb.y - sa.y) < 6) return;

    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(sa.x, sa.y);
    ctx.lineTo(sb.x, sb.y);
    ctx.stroke();

    labels.push({ text: `${Math.round(distMM)}mm`, x: (sa.x + sb.x) / 2, y: (sa.y + sb.y) / 2, color });
  }

  _drawFurnitureFallbackRect(ctx, f, sc, hw, hd) {
    ctx.save();
    ctx.translate(sc.x, sc.y);
    ctx.rotate((f.rotationDeg || 0) * Math.PI / 180);
    ctx.beginPath();
    ctx.rect(-hw, -hd, hw * 2, hd * 2);
    ctx.fillStyle = this._hexA(f.color || '#888', 0.85);
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#2c3444';
    if (f.wallMounted || isWallMountedFurniture(f)) ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  _drawWallMountedFurnitureMarker(ctx, f, sc, hw, hd) {
    if (!f.wallMounted && !isWallMountedFurniture(f)) return;
    ctx.save();
    ctx.translate(sc.x, sc.y);
    ctx.rotate((f.rotationDeg || 0) * Math.PI / 180);
    ctx.strokeStyle = 'rgba(44,123,229,0.55)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(-hw, -hd, hw * 2, hd * 2);
    ctx.setLineDash([]);
    ctx.restore();
  }

  _drawFurniture(ctx, f, isRef = false) {
    const sc = this.worldToScreen(f.x, f.z);
    const hw = f.wMM * this.cam.scale / 2;
    const hd = f.dMM * this.cam.scale / 2;

    if (isRef) {
      const corners = this._furnitureCorners(f);
      this._polyPath(ctx, corners);
      ctx.fillStyle = 'rgba(150,150,155,0.14)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(130,130,135,0.32)';
      ctx.stroke();
      return;
    }

    const cat = getFurniture(f.catalogId);
    const modelPath = cat?.model3d;

    if (cat?.procedural === 'bicycle') {
      drawBicycle2d(ctx, sc, f, hw, hd);
    } else if (cat?.procedural?.startsWith('trike:')) {
      drawTrike2d(ctx, cat.procedural.slice(6), sc, f, hw, hd);
    } else if (cat?.procedural === 'chest') {
      drawChest2d(ctx, sc, f, hw, hd);
    } else if (cat?.procedural === 'vacuum') {
      drawVacuum2d(ctx, sc, f, hw, hd);
    } else if (cat?.procedural === 'piano') {
      drawPiano2d(ctx, sc, f, hw, hd);
    } else if (cat?.procedural === 'pool') {
      drawPool2d(ctx, sc, f, hw, hd);
    } else if (cat?.procedural?.startsWith('plant:')) {
      drawPlant2d(ctx, cat.procedural.slice(6), sc, f, hw, hd);
    } else if (modelPath) {
      const dims = { wMM: f.wMM, dMM: f.dMM, hMM: f.hMM };
      if (cat?.kind === 'vehicle') dims.bodyColor = vehicleBodyColor(cat, f);
      const icon = getFurnitureIcon(modelPath, dims);
      if (icon) {
        ctx.save();
        ctx.translate(sc.x, sc.y);
        ctx.rotate((f.rotationDeg || 0) * Math.PI / 180);
        ctx.scale(f.flipLR ? -1 : 1, f.flipUD ? -1 : 1); // 反転は家具自身の向きが基準（回転の後に適用）
        ctx.drawImage(icon, -hw, -hd, hw * 2, hd * 2);
        ctx.restore();
      } else if (icon === undefined) {
        requestFurnitureIcon(modelPath, dims, this._onFurnitureIconReady);
        this._drawFurnitureFallbackRect(ctx, f, sc, hw, hd);
      } else {
        this._drawFurnitureFallbackRect(ctx, f, sc, hw, hd);
      }
    } else {
      this._drawFurnitureFallbackRect(ctx, f, sc, hw, hd);
    }

    this._drawWallMountedFurnitureMarker(ctx, f, sc, hw, hd);

    if (this.ui.showFurnitureNames !== false && this.cam.scale * f.wMM > 28) {
      const name = cat.name;
      ctx.save();
      ctx.translate(sc.x, sc.y);
      ctx.rotate((f.rotationDeg || 0) * Math.PI / 180);
      ctx.fillStyle = '#1f2733';
      ctx.font = `${Math.max(8, Math.min(11, hw * 0.32))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(name, 0, hd + 2);
      ctx.restore();
    }
  }

  _drawWallEdgeKeys(ctx, edgeKeys, color, lineWidth = 3, dash = [6, 4]) {
    const floor = this._floor();
    const drawn = new Set();
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    if (dash?.length) ctx.setLineDash(dash);
    for (const key of edgeKeys) {
      if (drawn.has(key)) continue;
      const wall = floor.walls.find((w) => M.wallEdgeKeyFromWall(w) === key);
      if (!wall || M.isWallEdgeRemoved(floor, wall)) continue;
      drawn.add(key);
      const sa = this.worldToScreen(wall.start.x, wall.start.z);
      const sb = this.worldToScreen(wall.end.x, wall.end.z);
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawWallHover(ctx) {
    if (!this.hoverWallKey || this.ui.tool !== 'select') return;
    const sel = this.ui.selection;
    if (sel?.kind === 'wall' && sel.edgeKeys.includes(this.hoverWallKey)) return;
    this._drawWallEdgeKeys(ctx, [this.hoverWallKey], 'rgba(90, 150, 220, 0.85)', 3, []);
  }

  _drawMarquee(ctx) {
    const d = this.drag;
    if (!d || d.kind !== 'marquee') return;
    const x = Math.min(d.sx, d.ex);
    const y = Math.min(d.sy, d.ey);
    const w = Math.abs(d.ex - d.sx);
    const h = Math.abs(d.ey - d.sy);
    ctx.save();
    ctx.fillStyle = 'rgba(44, 123, 229, 0.08)';
    ctx.strokeStyle = 'rgba(44, 123, 229, 0.75)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  _drawSelection(ctx) {
    const sel = this.ui.selection;
    if (!sel) return;
    const floor = this._floor();
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#f5a623';
    if (sel.kind === 'group') {
      for (const it of sel.items) {
        const outline = this._groupItemOutline(floor, it);
        if (outline) { this._polyPath(ctx, outline); ctx.stroke(); }
      }
    } else if (sel.kind === 'room') {
      const r = floor.rooms.find((x) => x.id === sel.id);
      if (r) { this._polyPath(ctx, r.polygon); ctx.stroke(); }
    } else if (sel.kind === 'furniture') {
      const f = floor.furniture.find((x) => x.id === sel.id);
      if (f) { this._polyPath(ctx, this._furnitureCorners(f)); ctx.stroke(); }
    } else if (sel.kind === 'stair') {
      const s = (floor.stairs || []).find((x) => x.id === sel.id);
      if (s) { this._polyPath(ctx, M.stairOutlinePolygon(s)); ctx.stroke(); }
    } else if (sel.kind === 'partition') {
      const p = (floor.partitions || []).find((x) => x.id === sel.id);
      if (p) { this._polyPath(ctx, this._partitionCorners(p)); ctx.stroke(); }
    } else if (sel.kind === 'opening') {
      const op = (floor.openings || []).find((x) => x.id === sel.id);
      if (op?.type === 'door') {
        // ドアの選択 UI は _drawDoorSymbol 内で描画
      } else if (op) {
        const wl = this._openingWallFor(floor, op);
        if (wl) {
          const pts = this._openingWorldPoints(wl, op);
          if (pts) {
            const sa = this.worldToScreen(pts.start.x, pts.start.z);
            const sb = this.worldToScreen(pts.end.x, pts.end.z);
            ctx.lineWidth = 4;
            ctx.beginPath(); ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y); ctx.stroke();
            ctx.restore();
            ctx.save();
            ctx.setLineDash([]);
            // 窓・掃き出し窓：端点ハンドル（幅調整）
            if (op.type !== 'door') {
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = '#2c7be5';
              ctx.lineWidth = 2;
              for (const pt of [sa, sb]) {
                ctx.beginPath(); ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
                ctx.fill(); ctx.stroke();
              }
            }
          }
        }
      }
    } else if (sel.kind === 'wall') {
      ctx.restore();
      this._drawWallEdgeKeys(ctx, sel.edgeKeys, '#f5a623', 5, [6, 4]);
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#f5a623';
    }
    ctx.restore();
  }

  toggleDoorFlip(field) { this._toggleDoorFlip(field); }

  _stairCorners(stair) {
    return this._furnitureCorners({
      x: stair.x, z: stair.z,
      wMM: stair.widthMM, dMM: stair.depthMM,
      rotationDeg: stair.rotationDeg || 0,
    });
  }

  _drawGreenRotateHandle(ctx, centerW, handleW) {
    const centerS = this.worldToScreen(centerW.x, centerW.z);
    const handleS = this.worldToScreen(handleW.x, handleW.z);
    ctx.strokeStyle = '#2c7be5';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(centerS.x, centerS.y);
    ctx.lineTo(handleS.x, handleS.y);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#27ae60';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(handleS.x, handleS.y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#27ae60';
    ctx.beginPath();
    ctx.arc(handleS.x, handleS.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // 回転矩形（家具・階段）の回転ハンドル位置
  _orientedRotateLayout(x, z, widthMM, depthMM, rotationDeg, handleOverrideW = null) {
    const centerW = { x, z };
    const rad = (rotationDeg || 0) * Math.PI / 180;
    const stemLenMM = Math.max(widthMM, depthMM) * 0.55 + 280;
    let handleW;
    if (handleOverrideW) {
      handleW = { x: handleOverrideW.x, z: handleOverrideW.z };
    } else {
      handleW = {
        x: centerW.x + Math.sin(rad) * stemLenMM,
        z: centerW.z - Math.cos(rad) * stemLenMM,
      };
    }
    return { centerW, handleW };
  }

  /** 車・自転車・植栽は 90° 刻みではなく好きな角度に回せる */
  _isFreeRotateFurniture(f) {
    return isFreeRotateFurniture(f);
  }

  /**
   * 回転ハンドルの位置から自由な角度（1° 単位）を求める。
   * 0/90/180/270° の前後 3° は吸着、Shift を押している間は 15° 刻み。
   */
  _freeRotationDeg(centerW, w, shift = false) {
    let deg = Math.atan2(w.z - centerW.z, w.x - centerW.x) * 180 / Math.PI + 90;
    if (shift) deg = Math.round(deg / 15) * 15;
    else {
      const right = Math.round(deg / 90) * 90;
      deg = Math.abs(deg - right) <= FREE_ROTATE_MAGNET_DEG ? right : Math.round(deg);
    }
    return ((deg % 360) + 360) % 360;
  }

  /** 選択中の家具の向きを角度で指定する（0〜359°） */
  setSelectedFurnitureRotation(deg) {
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'furniture' || !Number.isFinite(deg)) return;
    this.store.update((plan) => {
      const floor = M.getFloor(plan, this.ui.floorId);
      const f = floor.furniture.find((x) => x.id === sel.id);
      if (f) f.rotationDeg = ((Math.round(deg) % 360) + 360) % 360;
    });
    this.onUI();
  }

  _snapOrientedRotationDeg(centerW, w) {
    const snappedRad = this._snapRadialRad(centerW, w);
    const snappedDeg = snappedRad * 180 / Math.PI;
    return ((snappedDeg + 90) % 360 + 360) % 360;
  }

  _orientedRotateHandleHit(centerW, widthMM, depthMM, rotationDeg, dragKind, dragId, itemId, sx, sy) {
    const override = this.drag?.kind === dragKind && this.drag.id === itemId
      ? this.drag.tempHandleW : null;
    const g = this._orientedRotateLayout(
      centerW.x, centerW.z, widthMM, depthMM, rotationDeg, override,
    );
    if (!g) return false;
    const hs = this.worldToScreen(g.handleW.x, g.handleW.z);
    return Math.hypot(sx - hs.x, sy - hs.y) <= ROTATE_HANDLE_HIT_PX;
  }

  _stairAtRotateHandle(sx, sy) {
    const stairs = this._floor().stairs || [];
    for (let i = stairs.length - 1; i >= 0; i--) {
      if (this._stairRotateHandleHit(stairs[i], sx, sy)) return stairs[i];
    }
    return null;
  }

  _furnitureAtRotateHandle(sx, sy) {
    const items = this._floor().furniture || [];
    for (let i = items.length - 1; i >= 0; i--) {
      const f = items[i];
      if (!this._isWallMountedFurn(f)) continue;
      if (this._furnitureRotateHandleHit(f, sx, sy)) return f;
    }
    for (let i = items.length - 1; i >= 0; i--) {
      if (this._furnitureRotateHandleHit(items[i], sx, sy)) return items[i];
    }
    return null;
  }

  _furnitureRotateLayout(f, handleOverrideW = null) {
    return this._orientedRotateLayout(
      f.x, f.z, f.wMM, f.dMM, f.rotationDeg || 0, handleOverrideW,
    );
  }

  _furnitureRotateHandleHit(f, sx, sy) {
    const hitPx = this._isWallMountedFurn(f) ? 28 : ROTATE_HANDLE_HIT_PX;
    const override = this.drag?.kind === 'rotate-furniture' && this.drag.id === f.id
      ? this.drag.tempHandleW : null;
    const g = this._furnitureRotateLayout(f, override);
    if (!g) return false;
    const hs = this.worldToScreen(g.handleW.x, g.handleW.z);
    return Math.hypot(sx - hs.x, sy - hs.y) <= hitPx;
  }

  _partitionRotationDegFromHandle(centerW, w) {
    const dx = w.x - centerW.x;
    const dz = w.z - centerW.z;
    const rad = Math.atan2(dx, -dz);
    const deg = Math.round(rad * 180 / Math.PI / 45) * 45; // 45° 刻み
    return ((deg % 360) + 360) % 360;
  }

  _partitionRotateLayout(p, handleOverrideW = null) {
    return this._orientedRotateLayout(
      p.x, p.z,
      p.lengthMM || 910,
      p.thicknessMM || 120,
      p.rotationDeg || 0,
      handleOverrideW,
    );
  }

  _partitionRotateHandleHit(p, sx, sy) {
    const override = this.drag?.kind === 'rotate-partition' && this.drag.id === p.id
      ? this.drag.tempHandleW : null;
    const g = this._partitionRotateLayout(p, override);
    if (!g) return false;
    const hs = this.worldToScreen(g.handleW.x, g.handleW.z);
    return Math.hypot(sx - hs.x, sy - hs.y) <= ROTATE_HANDLE_HIT_PX;
  }

  /** 長さ伸縮ハンドル（画面座標）。短い壁でも本体をドラッグで移動できるよう、端の少し外側に置く */
  _partitionEndHandles(p) {
    const { start, end } = M.partitionEndpoints(p);
    const sa = this.worldToScreen(start.x, start.z);
    const sb = this.worldToScreen(end.x, end.z);
    const len = Math.hypot(sb.x - sa.x, sb.y - sa.y) || 1;
    const ox = ((sb.x - sa.x) / len) * 9, oy = ((sb.y - sa.y) / len) * 9;
    return [
      { end: 'start', x: sa.x - ox, y: sa.y - oy },
      { end: 'end', x: sb.x + ox, y: sb.y + oy },
    ];
  }

  _partitionEndHandleAt(p, sx, sy) {
    return this._partitionEndHandles(p).find((h) => Math.hypot(sx - h.x, sy - h.y) <= 10)?.end || null;
  }

  _partitionResizeCursor(p) {
    const a = (((p.rotationDeg || 0) % 180) + 180) % 180;
    return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round(a / 45) % 4];
  }

  _startPartitionResize(p, end, w) {
    const rad = (p.rotationDeg || 0) * Math.PI / 180;
    const sign = end === 'end' ? 1 : -1;
    const ux = Math.cos(rad) * sign, uz = Math.sin(rad) * sign;
    const half = p.lengthMM / 2;
    const fixed = { x: p.x - ux * half, z: p.z - uz * half };
    this.drag = {
      kind: 'resize-partition', id: p.id, end, fixed, ux, uz,
      // 掴んだ位置と端のずれ（掴んだ瞬間に長さが飛ばないように引く）
      grab: (w.x - fixed.x) * ux + (w.z - fixed.z) * uz - p.lengthMM,
      orig: { x: p.x, z: p.z, lengthMM: p.lengthMM },
      origOffsets: M.openingsForPartition(this._floor(), p.id).map((op) => [op.id, op.offsetMM]),
    };
  }

  /** ドラッグ前の長さ・位置・建具位置に戻す */
  _restorePartitionResize(floor, d) {
    const p = (floor.partitions || []).find((x) => x.id === d.id);
    if (!p) return null;
    Object.assign(p, d.orig);
    for (const [id, offsetMM] of d.origOffsets) {
      const op = floor.openings.find((o) => o.id === id);
      if (op) op.offsetMM = offsetMM;
    }
    return p;
  }

  _partitionAtRotateHandle(sx, sy) {
    const parts = this._floor().partitions || [];
    for (let i = parts.length - 1; i >= 0; i--) {
      if (this._partitionRotateHandleHit(parts[i], sx, sy)) return parts[i];
    }
    return null;
  }

  _openingInwardNormal(wall) {
    const room = this._floor().rooms.find((r) => r.id === (wall.roomId || M.inferWallRoomId(wall)));
    if (!room?.polygon) return null;
    const wn = _wallExteriorNormal(wall, room);
    if (!wn) return null;
    return { nx: -wn.nx, nz: -wn.nz };
  }

  _openingRotateLayout(wall, opening, handleOverrideW = null) {
    const ax = wall.start.x, az = wall.start.z;
    const dx = wall.end.x - ax, dz = wall.end.z - az;
    const lenMM = Math.hypot(dx, dz);
    if (lenMM < 1) return null;
    const ux = dx / lenMM, uz = dz / lenMM;
    const inward = this._openingInwardNormal(wall);
    const nx = inward?.nx ?? -uz;
    const nz = inward?.nz ?? ux;
    const centerW = { x: ax + ux * opening.offsetMM, z: az + uz * opening.offsetMM };
    const sign = opening.wallFaceSign ?? 1;
    const stemLenMM = Math.max(opening.widthMM, (wall.thicknessMM || 120)) * 0.55 + 280;
    let handleW;
    if (handleOverrideW) {
      handleW = { x: handleOverrideW.x, z: handleOverrideW.z };
    } else {
      handleW = {
        x: centerW.x + nx * sign * stemLenMM,
        z: centerW.z + nz * sign * stemLenMM,
      };
    }
    return { centerW, handleW, inwardNx: nx, inwardNz: nz };
  }

  _openingRotateHandleHit(opening, wall, sx, sy) {
    const override = this.drag?.kind === 'rotate-opening' && this.drag.id === opening.id
      ? this.drag.tempHandleW : null;
    const g = this._openingRotateLayout(wall, opening, override);
    if (!g) return false;
    const hs = this.worldToScreen(g.handleW.x, g.handleW.z);
    return Math.hypot(sx - hs.x, sy - hs.y) <= 10;
  }

  _applyOpeningWallFaceSnap(opening, wall, centerW, w) {
    const layout = this._openingRotateLayout(wall, opening);
    if (!layout) return;
    const snappedRad = this._snapRadialRad(centerW, w);
    const hx = Math.cos(snappedRad);
    const hz = Math.sin(snappedRad);
    const dot = hx * layout.inwardNx + hz * layout.inwardNz;
    opening.wallFaceSign = dot >= 0 ? 1 : -1;
  }

  _drawFurnitureHandles(ctx) {
    if (this.ui.tool !== 'select') return;
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'furniture') return;
    const f = (this._floor().furniture || []).find((x) => x.id === sel.id);
    if (!f) return;

    const handleOverride = (this.drag?.kind === 'rotate-furniture' && this.drag.id === f.id)
      ? this.drag.tempHandleW : null;
    const g = this._furnitureRotateLayout(f, handleOverride);
    this._drawGreenRotateHandle(ctx, g.centerW, g.handleW);
  }

  // 階段の回転ハンドル位置（中心から上り方向へ青線＋緑丸）
  _stairRotateLayout(stair, handleOverrideW = null) {
    return this._orientedRotateLayout(
      stair.x, stair.z, stair.widthMM, stair.depthMM, stair.rotationDeg || 0, handleOverrideW,
    );
  }

  _snapStairRotationDeg(centerW, w) {
    return this._snapOrientedRotationDeg(centerW, w);
  }

  _stairRotateHandleHit(stair, sx, sy) {
    const override = this.drag?.kind === 'rotate-stair' && this.drag.id === stair.id
      ? this.drag.tempHandleW : null;
    const g = this._stairRotateLayout(stair, override);
    if (!g) return false;
    const hs = this.worldToScreen(g.handleW.x, g.handleW.z);
    return Math.hypot(sx - hs.x, sy - hs.y) <= ROTATE_HANDLE_HIT_PX;
  }

  // 階段矩形の辺ヒット（0〜3）
  _stairEdgeAt(stair, w) {
    const HIT = 8 / this.cam.scale;
    const corners = this._stairCorners(stair);
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4];
      if (M.pointToSegmentDist(w, a, b) <= HIT) return i;
    }
    return -1;
  }

  // 辺の平行移動で widthMM / depthMM を更新（部屋の辺移動と同様）
  _applyStairEdgeDrag(stair, edgeIndex, startW, curW, orig) {
    const rad = (orig.rotationDeg || 0) * Math.PI / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const wdx = curW.x - startW.x, wdz = curW.z - startW.z;
    const ldx = wdx * cos + wdz * sin;
    const ldz = -wdx * sin + wdz * cos;

    // ローカル辺法線: 0=−Z, 1=+X, 2=+Z, 3=−X
    const edges = [
      { lx: 0, lz: -1, dim: 'depth', cSign: -0.5 },
      { lx: 1, lz: 0, dim: 'width', cSign: 0.5 },
      { lx: 0, lz: 1, dim: 'depth', cSign: 0.5 },
      { lx: -1, lz: 0, dim: 'width', cSign: -0.5 },
    ];
    const e = edges[edgeIndex];
    const deltaN = M.snap(ldx * e.lx + ldz * e.lz, this._snapDiv());
    const MIN = M.P_MM;

    if (e.dim === 'depth') {
      const newDepth = Math.max(MIN, orig.depthMM + deltaN);
      const applied = newDepth - orig.depthMM;
      stair.depthMM = newDepth;
      const clx = 0, clz = e.cSign * applied;
      stair.x = orig.x + clx * cos - clz * sin;
      stair.z = orig.z + clx * sin + clz * cos;
    } else {
      const newWidth = Math.max(MIN, orig.widthMM + deltaN);
      const applied = newWidth - orig.widthMM;
      stair.widthMM = newWidth;
      const clx = e.cSign * applied, clz = 0;
      stair.x = orig.x + clx * cos - clz * sin;
      stair.z = orig.z + clx * sin + clz * cos;
    }
  }

  _drawStairHandles(ctx) {
    if (this.ui.tool !== 'select') return;
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'stair') return;
    const stair = (this._floor().stairs || []).find((s) => s.id === sel.id);
    if (!stair) return;
    const corners = this._stairCorners(stair);

    if (this.hoverEdge?.id === stair.id) {
      const i = this.hoverEdge.index;
      const a = corners[i], b = corners[(i + 1) % 4];
      const sa = this.worldToScreen(a.x, a.z);
      const sb = this.worldToScreen(b.x, b.z);
      ctx.strokeStyle = 'rgba(44,123,229,0.45)';
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y); ctx.stroke();
    }

    // 回転ハンドル（中心から上り方向の青線＋緑丸）
    const handleOverride = (this.drag?.kind === 'rotate-stair' && this.drag.id === stair.id)
      ? this.drag.tempHandleW : null;
    const g = this._stairRotateLayout(stair, handleOverride);
    this._drawGreenRotateHandle(ctx, g.centerW, g.handleW);
  }

  _drawRoomHandles(ctx) {
    if (this.ui.tool !== 'select') return;
    const sel = this.ui.selection;
    if (!sel || sel.kind !== 'room') return;
    const room = this._floor().rooms.find((r) => r.id === sel.id);
    if (!room) return;
    const poly = room.polygon;

    // ホバー中の辺をハイライト（ドラッグ可能であることを示す）
    if (this.hoverEdge?.id === room.id) {
      const i = this.hoverEdge.index;
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const sa = this.worldToScreen(a.x, a.z);
      const sb = this.worldToScreen(b.x, b.z);
      ctx.strokeStyle = 'rgba(44,123,229,0.45)';
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y); ctx.stroke();
    }

    // 頂点の○ハンドル（追加頂点は橙、右クリックで削除）
    for (let i = 0; i < poly.length; i++) {
      const s = this.worldToScreen(poly[i].x, poly[i].z);
      const hovered = this.hoverVertex?.id === room.id && this.hoverVertex?.index === i;
      const added = !!poly[i].userAdded;
      ctx.beginPath(); ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = hovered ? '#f5a623' : (added ? '#e67e22' : '#2c7be5');
      ctx.stroke();
    }
    // 辺の右クリックで頂点挿入、追加頂点の右クリックで削除。
  }

  _drawRoomPreview(ctx, d) {
    const poly = M.rectPolygon(d.start.x, d.start.z, d.cur.x, d.cur.z);
    const type = getRoomType(this.ui.roomType);
    this._polyPath(ctx, poly);
    ctx.fillStyle = this._hexA(type.color, 0.25); ctx.fill();
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = this._hexA(type.color, 0.9); ctx.stroke();
    ctx.setLineDash([]);
    const areaM2 = M.polygonAreaM2(poly);
    const tatami = this._plan().meta.tatamiM2 || 1.62;
    const c = M.polygonCentroid(poly);
    const s = this.worldToScreen(c.x, c.z);
    ctx.fillStyle = '#3d4654';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 15px system-ui, sans-serif';
    ctx.fillText(M.formatAreaLabel(areaM2, tatami), s.x, s.y);
  }

  // ---- 階段の描画 -----------------------------------------------------------
  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} stair
   * @param {boolean} isRef  true = 薄いゴースト表示
   * @param {{ fromLowerFloor?: string }} [opts]
   */
  _drawStair(ctx, stair, isRef = false, opts = {}) {
    const sc = this.worldToScreen(stair.x, stair.z);
    drawStair2d(ctx, stair, sc.x, sc.y, this.cam.scale, { isRef, ...opts });
  }

  /** 階段の外に面する辺の外壁（3D と同じ区間）を壁と同じ線で描く */
  _drawStairExteriorWalls(ctx, floor, stair) {
    const spans = M.stairExteriorWallSpans(stair, floor);
    if (!spans.length) return;
    const tMM = M.wallThicknessPreset(this._plan(), true);
    const corners = M.stairFootprintCorners(stair);
    ctx.lineCap = 'square';
    ctx.lineWidth = Math.max(2, tMM * this.cam.scale);
    ctx.strokeStyle = '#4a5260';
    for (const { edge, t0, t1 } of spans) {
      const a = corners[edge];
      const b = corners[(edge + 1) % 4];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1) continue;
      let nx = -(b.z - a.z) / len;
      let nz = (b.x - a.x) / len;
      if (((a.x + b.x) / 2 - stair.x) * nx + ((a.z + b.z) / 2 - stair.z) * nz < 0) {
        nx = -nx;
        nz = -nz;
      }
      // 外壁は辺の外側に立つので、線の中心を壁厚の半分だけ外へずらす
      const at = (t) => this.worldToScreen(
        a.x + (b.x - a.x) * t + nx * tMM / 2,
        a.z + (b.z - a.z) * t + nz * tMM / 2,
      );
      const sa = at(t0);
      const sb = at(t1);
      ctx.beginPath(); ctx.moveTo(sa.x, sa.y); ctx.lineTo(sb.x, sb.y); ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  // #rrggbb → rgba
  _hexA(hex, a) {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${a})`;
  }
}
