// colorBoxModel3d.js — 3段カラーボックスの 3D モデル（側板＋天板・棚板・底板＋背板。前は開いている）
//
// 単位は m。家具のローカル座標（X = 幅、Y = 上、Z = 奥行、+Z が手前）で床面 y=0 に置き、
// 幅・奥行・高さ（f.wMM/dMM/hMM）の箱に収まる大きさで作る。

import * as THREE from 'three';

const TIERS = 3;

/**
 * @param {{wMM?:number,dMM?:number,hMM?:number,color?:string}} f
 * @returns {THREE.Group}
 */
export function buildColorBox3d(f) {
  const W = (f.wMM || 420) / 1000;
  const D = (f.dMM || 300) / 1000;
  const H = (f.hMM || 880) / 1000;
  const color = new THREE.Color(f.color || '#d9c29c');
  const boardMat = new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.05 });
  const backMat = new THREE.MeshStandardMaterial({ color: color.clone().multiplyScalar(0.7), roughness: 0.8 });
  boardMat._disposable = true;
  backMat._disposable = true;
  const group = new THREE.Group();

  const box = (w, h, d, material, x, y, z) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  const t = Math.min(0.015, W * 0.1, H * 0.05); // 板の厚み
  const back = Math.min(0.004, D * 0.1);
  const innerW = W - t * 2;
  for (const side of [-1, 1]) box(t, H, D, boardMat, side * (W - t) / 2, H / 2, 0);
  // 底板・棚板・天板
  for (let i = 0; i <= TIERS; i++) {
    box(innerW, t, D, boardMat, 0, t / 2 + ((H - t) / TIERS) * i, 0);
  }
  box(innerW, H - t * 2, back, backMat, 0, H / 2, -D / 2 + back / 2);
  return group;
}
