// chestDraw2d.js — 引き出し収納の 2D 平面図アイコン
//
// 家具のローカル座標で、占有範囲（幅 hw*2 × 奥行 hd*2 px）に天板を描き、手前（+Z）に引き出しの前板と取っ手を足す。

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number}} sc 家具中心のスクリーン座標
 * @param {{rotationDeg?:number, flipLR?:boolean, flipUD?:boolean, color?:string}} f
 * @param {number} hw 幅の半分（px）
 * @param {number} hd 奥行の半分（px）
 */
export function drawChest2d(ctx, sc, f, hw, hd) {
  ctx.save();
  ctx.translate(sc.x, sc.y);
  ctx.rotate(((f.rotationDeg || 0) * Math.PI) / 180);
  ctx.scale(f.flipLR ? -1 : 1, f.flipUD ? -1 : 1);
  ctx.fillStyle = f.color || '#a9744a';
  ctx.fillRect(-hw, -hd, hw * 2, hd * 2);
  ctx.strokeStyle = '#2c3444';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-hw, -hd, hw * 2, hd * 2);
  const front = hd * 0.65; // ここから手前が引き出しの前板
  ctx.beginPath();
  ctx.moveTo(-hw, front);
  ctx.lineTo(hw, front);
  ctx.moveTo(0, front);
  ctx.lineTo(0, hd);
  for (const x of [-hw / 2, hw / 2]) {
    ctx.moveTo(x - hw * 0.12, (front + hd) / 2);
    ctx.lineTo(x + hw * 0.12, (front + hd) / 2);
  }
  ctx.stroke();
  ctx.restore();
}
