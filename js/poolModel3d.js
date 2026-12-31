// poolModel3d.js — ビニールプールの 3D モデル（3 段の空気チューブ＋底のシート＋水面）
//
// 単位は m。家具のローカル座標（X = 幅、Y = 上、Z = 奥行）で床面 y=0 に置き、
// 幅・奥行・高さ（f.wMM/dMM/hMM）の箱に収まる大きさで作る。

import * as THREE from 'three';

function mat(color, opts = {}) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.35, metalness: 0, ...opts });
  m._disposable = true;
  return m;
}

/** 中心が原点の、角の丸い長方形の輪郭（点は XY 平面） */
function roundedRect(hw, hd, r) {
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hd);
  s.lineTo(hw - r, -hd);
  s.quadraticCurveTo(hw, -hd, hw, -hd + r);
  s.lineTo(hw, hd - r);
  s.quadraticCurveTo(hw, hd, hw - r, hd);
  s.lineTo(-hw + r, hd);
  s.quadraticCurveTo(-hw, hd, -hw, hd - r);
  s.lineTo(-hw, -hd + r);
  s.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
  return s;
}

/**
 * @param {{wMM?:number,dMM?:number,hMM?:number,color?:string}} f
 * @returns {THREE.Group}
 */
export function buildPool3d(f) {
  const W = (f.wMM || 2000) / 1000;
  const D = (f.dMM || 1500) / 1000;
  const H = Math.max(0.05, (f.hMM || 500) / 1000);
  const rings = 3;
  const tube = Math.min(H / (rings * 2), Math.min(W, D) * 0.12); // チューブの半径
  const hw = W / 2 - tube, hd = D / 2 - tube; // チューブの中心線
  const corner = Math.min(hw, hd) * 0.3;
  const group = new THREE.Group();

  const color = new THREE.Color(f.color || '#2f7fd0');
  const ringMats = [mat(color), mat(color.clone().lerp(new THREE.Color('#ffffff'), 0.55))];

  // チューブの中心線（XZ 平面）
  const pts = roundedRect(hw, hd, corner).getSpacedPoints(96).slice(0, -1);
  const path = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p.x, 0, p.y)), true);

  const add = (geo, material, y, cast = true) => {
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.y = y;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    group.add(mesh);
  };

  const step = (H - tube * 2) / (rings - 1);
  for (let i = 0; i < rings; i++) {
    add(new THREE.TubeGeometry(path, 128, tube, 12, true), ringMats[i % 2], tube + step * i);
  }

  const sheet = (y, material) => {
    const geo = new THREE.ShapeGeometry(roundedRect(hw, hd, corner));
    geo.rotateX(-Math.PI / 2);
    add(geo, material, y, false);
  };
  sheet(0.005, mat('#8fd0ee', { side: THREE.DoubleSide }));
  sheet(H * 0.7, mat('#5cc3f0', { transparent: true, opacity: 0.6, roughness: 0.1, depthWrite: false, side: THREE.DoubleSide }));
  return group;
}
