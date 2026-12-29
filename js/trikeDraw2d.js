// trikeDraw2d.js — 電動三輪（3D モデル素材が無いので手描き）の 2D 平面図アイコン
//
// 家具のローカル座標で描く：X = 幅、Z = 全長。前は -Z 側（回転 0 で画面の上）。

import { TRIKE_SPECS } from './trikeSpec.js';

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} kind TRIKE_SPECS のキー
 * @param {{x:number,y:number}} sc 家具中心のスクリーン座標
 * @param {{rotationDeg?:number, flipLR?:boolean, flipUD?:boolean}} f
 * @param {number} hw 幅の半分（px）
 * @param {number} hd 全長の半分（px）
 */
export function drawTrike2d(ctx, kind, sc, f, hw, hd) {
  const spec = TRIKE_SPECS[kind] || TRIKE_SPECS.urban;
  // 幅・全長の半分を 1 とした座標で指定する
  const X = (u) => u * hw;
  const Z = (v) => v * hd;
  const poly = (pts, fill, stroke = true) => {
    ctx.beginPath();
    pts.forEach(([u, v], i) => (i ? ctx.lineTo(X(u), Z(v)) : ctx.moveTo(X(u), Z(v))));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) ctx.stroke();
  };
  const box = (u0, v0, u1, v1, fill, stroke = false) =>
    poly([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], fill, stroke);

  ctx.save();
  ctx.translate(sc.x, sc.y);
  ctx.rotate(((f.rotationDeg || 0) * Math.PI) / 180);
  ctx.scale(f.flipLR ? -1 : 1, f.flipUD ? -1 : 1);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(120,130,145,0.9)'; // 黒い車体でも暗い背景から浮くように

  // タイヤ（前 1・後 2）
  box(-0.1, -0.96, 0.1, -0.6, '#222');
  box(-0.98, 0.4, -0.76, 0.84, '#222');
  box(0.76, 0.4, 0.98, 0.84, '#222');

  // 車体（前を絞った形）
  poly([
    [-0.42, -1], [0.42, -1], [0.7, -0.82], [0.8, -0.45], [0.82, 1],
    [-0.82, 1], [-0.8, -0.45], [-0.7, -0.82],
  ], spec.bodyColor);

  // ミラー
  box(-1, -0.56, -0.8, -0.48, spec.bodyColor, true);
  box(0.8, -0.56, 1, -0.48, spec.bodyColor, true);

  // フロントガラス
  poly([[-0.64, -0.7], [0.64, -0.7], [0.72, -0.46], [-0.72, -0.46]], '#8fb6cc');
  // 屋根
  box(-0.76, -0.44, 0.76, 0.9, spec.bodyColor, true);
  // 側面の幌／屋根の縁
  if (spec.sideCurtain) {
    box(-0.76, -0.3, -0.64, 0.8, '#3a3d45');
    box(0.64, -0.3, 0.76, 0.8, '#3a3d45');
  }
  // 前照灯と尾灯
  box(-0.46, -0.97, -0.14, -0.92, '#fff6c8', true);
  box(0.14, -0.97, 0.46, -0.92, '#fff6c8', true);
  box(-0.7, 0.93, -0.5, 0.98, '#d64541');
  box(0.5, 0.93, 0.7, 0.98, '#d64541');
  ctx.restore();
}
