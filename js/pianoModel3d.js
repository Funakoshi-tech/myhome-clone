// pianoModel3d.js — アップライトピアノの 3D モデル（本体＋屋根＋鍵盤＋譜面台＋脚＋ペダル）
//
// 単位は m。家具のローカル座標（X = 幅、Y = 上、Z = 奥行、+Z が鍵盤側）で床面 y=0 に置く。
// 幅 1500 × 奥行 600 × 高さ 1200mm の実寸で組み立ててから、f.wMM/dMM/hMM に合わせて伸縮する。

import * as THREE from 'three';
import { PIANO_WHITE_KEYS, PIANO_BLACK_KEYS } from './pianoDraw2d.js';

const BASE = { w: 1500, d: 600, h: 1200 };

function mat(color, opts = {}) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.25, metalness: 0.1, ...opts });
  m._disposable = true;
  return m;
}

/**
 * @param {{wMM?:number,dMM?:number,hMM?:number,color?:string}} f
 * @returns {THREE.Group}
 */
export function buildPiano3d(f) {
  const body = mat(f.color || '#16161a');
  const ivory = mat('#f6f4ee', { roughness: 0.35, metalness: 0 });
  const ebony = mat('#0c0c0e', { roughness: 0.5 });
  const brass = mat('#c9a86a', { metalness: 0.7, roughness: 0.3 });
  const paper = mat('#efe9da', { roughness: 0.9, metalness: 0 });
  const felt = mat('#8e1f26', { roughness: 0.9, metalness: 0 });
  const group = new THREE.Group();

  // 寸法は mm で指定する（y は下端、x と z は中心）
  const box = (w, h, d, material, x, y, z) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w / 1000, h / 1000, d / 1000), material);
    mesh.position.set(x / 1000, (y + h / 2) / 1000, z / 1000);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  // 本体（奥）と両側の側板、屋根
  box(1420, 60, 310, body, 0, 0, -145);
  box(1420, 1110, 330, body, 0, 60, -135);
  for (const s of [-1, 1]) box(40, 1170, 360, body, s * 730, 0, -120);
  box(1500, 30, 370, body, 0, 1170, -115);

  // 上前板と下前板の枠（前面より少し出して、パネルの形が分かるようにする）
  box(1320, 300, 8, body, 0, 820, 34);
  box(1320, 430, 8, body, 0, 100, 34);

  // 鍵盤の台、両脇の腕木、鍵盤の奥の部分
  box(1496, 90, 270, body, 0, 590, 165);
  for (const s of [-1, 1]) box(66, 80, 270, body, s * 715, 680, 165);
  box(1364, 80, 120, body, 0, 680, 90);
  box(1364, 10, 6, felt, 0, 705, 153);

  // 鍵盤（白鍵は 1 本ずつ隙間を空けて並べる）
  const keyW = 1360 / PIANO_WHITE_KEYS;
  for (let i = 0; i < PIANO_WHITE_KEYS; i++) {
    box(keyW - 2, 25, 140, ivory, -680 + keyW * (i + 0.5), 680, 220);
  }
  for (const i of PIANO_BLACK_KEYS) {
    box(keyW * 0.55, 14, 90, ebony, -680 + keyW * (i + 1), 705, 195);
  }

  // 譜面台と楽譜
  box(900, 18, 55, body, 0, 872, 65);
  for (const s of [-1, 1]) box(215, 160, 6, paper, s * 112, 890, 45);

  // 前脚と足元の台（トーブロック）
  for (const s of [-1, 1]) {
    box(60, 540, 60, body, s * 710, 50, 255);
    box(70, 50, 270, body, s * 710, 0, 165);
  }

  // ペダル 3 本
  for (const x of [-90, 0, 90]) box(32, 14, 90, brass, x, 55, 70);

  group.scale.set((f.wMM || BASE.w) / BASE.w, (f.hMM || BASE.h) / BASE.h, (f.dMM || BASE.d) / BASE.d);
  return group;
}
