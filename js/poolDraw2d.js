// poolDraw2d.js — ビニールプール（3D 素材が無いので手描き）の 2D 平面図アイコン
//
// 家具のローカル座標で、占有範囲（幅 hw*2 × 奥行 hd*2 px）いっぱいに、角の丸いチューブの縁と水面を描く。
// 縁の色は家具の色（f.color）を使うので、プロパティの「色」で変えられる。

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number}} sc 家具中心のスクリーン座標
 * @param {{rotationDeg?:number, color?:string}} f
 * @param {number} hw 幅の半分（px）
 * @param {number} hd 奥行の半分（px）
 */
export function drawPool2d(ctx, sc, f, hw, hd) {
  const rim = Math.min(hw, hd) * 0.18;
  ctx.save();
  ctx.translate(sc.x, sc.y);
  ctx.rotate(((f.rotationDeg || 0) * Math.PI) / 180);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = '#2c3444';

  roundRect(ctx, hw, hd, Math.min(hw, hd) * 0.35);
  ctx.fillStyle = f.color || '#2f7fd0';
  ctx.fill();
  ctx.stroke();

  roundRect(ctx, hw - rim, hd - rim, Math.min(hw, hd) * 0.22);
  ctx.fillStyle = '#b5e3f7';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function roundRect(ctx, hw, hd, r) {
  ctx.beginPath();
  ctx.moveTo(-hw + r, -hd);
  ctx.arcTo(hw, -hd, hw, hd, r);
  ctx.arcTo(hw, hd, -hw, hd, r);
  ctx.arcTo(-hw, hd, -hw, -hd, r);
  ctx.arcTo(-hw, -hd, hw, -hd, r);
  ctx.closePath();
}
