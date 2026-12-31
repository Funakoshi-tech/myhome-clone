// chestModel3d.js — 引き出し収納の 3D モデル（本体の箱＋引き出しの前板＋取っ手）
//
// 単位は m。家具のローカル座標（X = 幅、Y = 上、Z = 奥行、+Z が手前）で床面 y=0 に置き、
// 幅・奥行・高さ（f.wMM/dMM/hMM）の箱に収まる大きさで作る。

import * as THREE from 'three';

function mat(color) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.7, metalness: 0.05 });
  m._disposable = true;
  return m;
}

/**
 * @param {{wMM?:number,dMM?:number,hMM?:number,color?:string}} f
 * @returns {THREE.Group}
 */
export function buildChest3d(f) {
  const W = (f.wMM || 1000) / 1000;
  const D = (f.dMM || 450) / 1000;
  const H = (f.hMM || 850) / 1000;
  const color = new THREE.Color(f.color || '#a9744a');
  const bodyMat = mat(color.clone().multiplyScalar(0.7));
  const frontMat = mat(color);
  const knobMat = mat('#d9dde0');
  const group = new THREE.Group();

  const box = (w, h, d, material, x, y, z) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  // 前板と取っ手も奥行 D の中に収める
  const panel = Math.min(0.02, D * 0.1);
  const knob = panel;
  const bodyD = D - panel - knob;
  box(W, H, bodyD, bodyMat, 0, H / 2, -D / 2 + bodyD / 2);

  // 4 段。最上段だけ左右 2 杯、下の 3 段は幅いっぱい
  const gap = 0.012;
  const rows = 4;
  const rowH = (H - gap * (rows + 1)) / rows;
  const frontZ = -D / 2 + bodyD + panel / 2;
  for (let row = 0; row < rows; row++) {
    const cols = row === rows - 1 ? 2 : 1;
    const colW = (W - gap * (cols + 1)) / cols;
    const y = gap + rowH / 2 + (rowH + gap) * row;
    for (let col = 0; col < cols; col++) {
      const x = -W / 2 + gap + colW / 2 + (colW + gap) * col;
      box(colW, rowH, panel, frontMat, x, y, frontZ);
      box(Math.min(0.14, colW * 0.3), 0.018, knob, knobMat, x, y, frontZ + panel / 2 + knob / 2);
    }
  }
  return group;
}
