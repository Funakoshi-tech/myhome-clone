// vacuumModel3d.js — スタンドに立てたコードレス掃除機の 3D モデル（充電台＋付属ノズル＋ヘッド＋パイプ＋本体）
//
// 単位は m。家具のローカル座標（X = 幅、Y = 上、Z = 奥行、+Z が手前）で床面 y=0 に置く。
// 幅 280 × 奥行 340 × 高さ 1100mm の実寸で組み立ててから、f.wMM/dMM/hMM に合わせて伸縮する。

import * as THREE from 'three';

const BASE = { w: 280, d: 340, h: 1100 };

function mat(color, opts = {}) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.45, metalness: 0.1, ...opts });
  m._disposable = true;
  return m;
}

/**
 * @param {{wMM?:number,dMM?:number,hMM?:number,color?:string}} f
 * @returns {THREE.Group}
 */
export function buildVacuum3d(f) {
  const body = mat(f.color || '#26282d');
  const white = mat('#eceef0', { roughness: 0.6 });
  const gold = mat('#c9a86a', { metalness: 0.5, roughness: 0.3 });
  const cup = mat('#8a8f94', { transparent: true, opacity: 0.6, roughness: 0.1 });
  const accent = mat('#8d5a8f');
  const group = new THREE.Group();

  // 寸法は mm で指定する（y は下端）
  const add = (geo, material, x, y, z) => {
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x / 1000, y / 1000, z / 1000);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const box = (w, h, d, material, x, y, z) => add(new THREE.BoxGeometry(w / 1000, h / 1000, d / 1000), material, x, y + h / 2, z);
  const cyl = (r, h, material, x, y, z) => add(new THREE.CylinderGeometry(r / 1000, r / 1000, h / 1000, 24), material, x, y + h / 2, z);

  // 充電台（奥）。低い箱と、本体を支える細い柱
  box(280, 14, 205, white, 0, 0, -67);
  box(190, 266, 110, white, 20, 14, -110);
  box(30, 390, 22, white, -5, 280, -50);
  // 付属ノズル（左側に立ててある）
  box(30, 190, 45, body, -112, 14, -105);
  box(24, 100, 30, body, -112, 200, -105);
  box(20, 110, 40, body, -82, 14, -105);

  // ヘッド（手前の床に接する部分）と首の関節
  box(260, 55, 130, body, 0, 0, 105);
  box(220, 12, 4, accent, 0, 14, 169); // 前面より 1mm 出す（面が重なるとちらつく）
  box(90, 24, 70, body, 0, 55, 75);
  const wheel = add(new THREE.CylinderGeometry(0.032, 0.032, 0.07, 24), body, 0, 100, 45);
  wheel.rotation.z = Math.PI / 2;

  // パイプ（下の太い部分 → 細い部分 → 折れ曲がりの関節 → 上の部分）
  box(55, 155, 50, body, 0, 115, 30);
  cyl(17, 340, body, 0, 270, 20);
  box(75, 70, 55, body, 0, 600, 15);
  box(46, 170, 46, body, 0, 670, 10);

  // 本体：集じんカップ、モーター部、後ろの持ち手
  cyl(40, 30, body, 0, 830, 10);
  cyl(52, 115, cup, 0, 860, 10);
  cyl(22, 110, gold, 0, 862, 10);
  cyl(55, 8, gold, 0, 975, 10);
  cyl(55, 117, body, 0, 983, 10);
  box(30, 190, 28, body, 0, 810, -75);
  box(30, 28, 60, body, 0, 975, -52);
  box(30, 28, 60, body, 0, 810, -40);

  group.scale.set((f.wMM || BASE.w) / BASE.w, (f.hMM || BASE.h) / BASE.h, (f.dMM || BASE.d) / BASE.d);
  return group;
}
