// trikeModel3d.js — 電動三輪の 3D モデル（素材が無いので押し出し形状と円柱で組み立てる）
//
// 単位は m。家具のローカル座標（X = 幅、Y = 上、Z = 全長、前は -Z）で、床面 y=0 に置く。
// 各車種の公表寸法で組み、家具の w/d/h に合わせて伸縮する。

import * as THREE from 'three';
import { TRIKE_SPECS } from './trikeSpec.js';

function mat(color, opts = {}) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.5, metalness: 0.15, ...opts });
  m._disposable = true;
  return m;
}

function addMesh(group, geo, material) {
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = !material.transparent;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function box(group, w, h, d, x, y, z, material) {
  const mesh = addMesh(group, new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  return mesh;
}

/** 2 点を結ぶ円柱 */
function tube(group, a, b, r, material) {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const mesh = addMesh(group, new THREE.CylinderGeometry(r, r, va.distanceTo(vb), 10), material);
  mesh.position.copy(va).add(vb).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
}

/** 側面の輪郭 [z, y] を幅 width で左右に押し出す */
function side(group, pts, width, material) {
  const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const bevel = 0.02;
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2,
  });
  geo.rotateY(-Math.PI / 2);
  geo.translate(width / 2 - bevel, 0, 0);
  return addMesh(group, geo, material);
}

function wheel(group, x, z, r, tireMat, metalMat) {
  const tire = addMesh(group, new THREE.CylinderGeometry(r, r, 0.12, 24), tireMat);
  tire.rotation.z = Math.PI / 2;
  tire.position.set(x, r, z);
  const hub = addMesh(group, new THREE.CylinderGeometry(r * 0.55, r * 0.55, 0.13, 16), metalMat);
  hub.rotation.z = Math.PI / 2;
  hub.position.set(x, r, z);
}

/**
 * @param {string} kind TRIKE_SPECS のキー
 * @param {{wMM?:number,dMM?:number,hMM?:number}} f
 * @returns {THREE.Group}
 */
export function buildTrike3d(kind, f) {
  const spec = TRIKE_SPECS[kind] || TRIKE_SPECS.urban;
  const W = spec.wMM / 1000;
  const D = spec.dMM / 1000;
  const H = spec.hMM / 1000;
  const Z = (v) => v * (D / 2); // -1 = 前端、1 = 後端
  const bw = W - 0.2;           // 車体の幅（ミラーを除く）
  const half = bw / 2;

  const inner = new THREE.Group();
  const bodyMat = mat(spec.bodyColor, { metalness: 0.25, roughness: 0.35 });
  const accentMat = mat(spec.accentColor, { metalness: 0.6, roughness: 0.3 });
  const tireMat = mat('#1d1d1d', { metalness: 0, roughness: 0.9 });
  const metalMat = mat('#aeb4bc', { metalness: 0.8, roughness: 0.3 });
  const seatMat = mat('#33353a', { metalness: 0, roughness: 0.8 });
  const glassMat = mat('#9fc4da', { transparent: true, opacity: 0.35, metalness: 0.3, roughness: 0.1, side: THREE.DoubleSide });
  const lampMat = mat('#fffbe0', { emissive: new THREE.Color('#fff3b0'), emissiveIntensity: 0.6 });
  const tailMat = mat('#c0302b', { emissive: new THREE.Color('#c0302b'), emissiveIntensity: 0.3 });

  const R = 0.23;
  const frontZ = Z(-0.74);
  const rearZ = Z(0.6);
  wheel(inner, 0, frontZ, R, tireMat, metalMat);
  for (const sx of [-1, 1]) {
    wheel(inner, sx * (half - 0.02), rearZ, R, tireMat, metalMat);
    box(inner, 0.17, 0.07, 0.56, sx * (half - 0.02), R * 2 + 0.05, rearZ, bodyMat); // 後輪の覆い
    tube(inner, [sx * 0.09, R, frontZ], [sx * 0.09, 0.72, Z(-0.66)], 0.025, metalMat); // 前フォーク
  }
  box(inner, 0.2, 0.06, 0.46, 0, R * 2 + 0.04, frontZ, bodyMat); // 前輪の覆い

  // 床と後ろの車体
  box(inner, bw - 0.26, 0.1, Z(1.45), 0, 0.3, Z(0.2), bodyMat);
  side(inner, [
    [Z(0.12), 0.3], [Z(0.12), 0.72], [Z(1), 0.82], [Z(1), 0.42], [Z(0.9), 0.3],
  ], bw - 0.24, bodyMat);

  // 前面の車体
  side(inner, [
    [Z(-1), 0.58], [Z(-0.96), 0.82], [Z(-0.74), 0.98], [Z(-0.62), 0.98],
    [Z(-0.5), 0.26], [Z(-0.6), 0.26], [Z(-0.68), 0.56], [Z(-0.9), 0.56],
  ], bw * 0.86, bodyMat);

  // 屋根（上面が全高）
  side(inner, [
    [Z(-0.62), H - 0.14], [Z(-0.42), H], [Z(0.82), H], [Z(1), H - 0.14],
    [Z(0.94), H - 0.18], [Z(-0.52), H - 0.14],
  ], bw, bodyMat);

  // フロントガラス
  const wsBottom = [Z(-0.72), 0.97];
  const wsTop = [Z(-0.56), H - 0.12];
  const wsLen = Math.hypot(wsTop[0] - wsBottom[0], wsTop[1] - wsBottom[1]);
  const ws = box(inner, bw * 0.82, wsLen, 0.015, 0, (wsBottom[1] + wsTop[1]) / 2, (wsBottom[0] + wsTop[0]) / 2, glassMat);
  ws.rotation.x = Math.atan2(wsTop[0] - wsBottom[0], wsTop[1] - wsBottom[1]);

  // 柱
  for (const sx of [-1, 1]) {
    const x = sx * (half - 0.05);
    tube(inner, [x * 0.86, wsBottom[1] - 0.04, wsBottom[0]], [x * 0.92, wsTop[1], wsTop[0]], 0.028, bodyMat);
    tube(inner, [x, 0.6, Z(0.16)], [x, H - 0.12, Z(0.16)], 0.026, bodyMat);
    tube(inner, [x, 0.78, Z(0.94)], [x, H - 0.14, Z(0.92)], 0.04, bodyMat);
    if (spec.sideCurtain) {
      // 側面の幌（開口の後ろ寄りと上の縁）
      box(inner, 0.015, H - 0.88, Z(0.5), sx * (half - 0.03), (H + 0.6) / 2, Z(0.69), seatMat);
      box(inner, 0.015, 0.14, Z(0.72), sx * (half - 0.03), H - 0.22, Z(-0.2), seatMat);
    }
  }
  box(inner, bw - 0.16, H - 1.1, 0.012, 0, (H + 0.68) / 2, Z(0.93), glassMat); // 後ろの窓

  // 運転席・後部座席・ハンドル
  box(inner, 0.32, 0.1, 0.34, 0, 0.66, Z(-0.14), seatMat);
  box(inner, 0.32, 0.4, 0.08, 0, 0.9, Z(0.04), seatMat);
  box(inner, 0.18, 0.3, 0.2, 0, 0.48, Z(-0.14), bodyMat);
  box(inner, bw - 0.28, 0.12, 0.34, 0, 0.78, Z(0.5), seatMat);
  box(inner, bw - 0.28, 0.42, 0.09, 0, 1.02, Z(0.7), seatMat);
  tube(inner, [0, 0.72, Z(-0.66)], [0, 1.04, Z(-0.46)], 0.022, metalMat);
  tube(inner, [-0.25, 1.04, Z(-0.45)], [0.25, 1.04, Z(-0.45)], 0.018, seatMat);

  // 灯火・前面の飾り・ミラー
  for (const sx of [-1, 1]) {
    box(inner, 0.17, 0.045, 0.03, sx * bw * 0.25, 0.8, Z(-0.965), lampMat);
    box(inner, 0.07, 0.16, 0.02, sx * (half - 0.2), 0.66, Z(1) - 0.01, tailMat);
    tube(inner, [sx * half * 0.84, 0.97, Z(-0.66)], [sx * (W / 2 - 0.05), 1.06, Z(-0.56)], 0.012, seatMat);
    box(inner, 0.09, 0.14, 0.05, sx * (W / 2 - 0.045), 1.08, Z(-0.55), bodyMat);
    if (kind === 'urban') tube(inner, [sx * bw * 0.34, 0.76, Z(-0.985)], [0, 0.62, Z(-1) + 0.016], 0.014, accentMat);
  }
  if (kind !== 'urban') box(inner, bw * 0.3, 0.07, 0.02, 0, 0.7, Z(-0.985), accentMat);

  const outer = new THREE.Group();
  outer.add(inner);
  outer.scale.set(
    (f.wMM || spec.wMM) / spec.wMM,
    (f.hMM || spec.hMM) / spec.hMM,
    (f.dMM || spec.dMM) / spec.dMM,
  );
  return outer;
}
