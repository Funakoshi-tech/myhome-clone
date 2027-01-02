// colorBoxDraw2d.js — カラーボックスの 2D 平面図アイコン
//
// 家具のローカル座標で、占有範囲（幅 hw*2 × 奥行 hd*2 px）に天板を描き、側板と背板の線を足す。手前（+Z）は開いている。

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number}} sc 家具中心のスクリーン座標
 * @param {{rotationDeg?:number, flipLR?:boolean, flipUD?:boolean, color?:string}} f
 * @param {number} hw 幅の半分（px）
 * @param {number} hd 奥行の半分（px）
 */
export function drawColorBox2d(ctx, sc, f, hw, hd) {
  ctx.save();
  ctx.translate(sc.x, sc.y);
  ctx.rotate(((f.rotationDeg || 0) * Math.PI) / 180);
  ctx.scale(f.flipLR ? -1 : 1, f.flipUD ? -1 : 1);
  ctx.fillStyle = f.color || '#d9c29c';
  ctx.fillRect(-hw, -hd, hw * 2, hd * 2);
  ctx.strokeStyle = '#2c3444';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-hw, -hd, hw * 2, hd * 2);
  const side = hw * 0.85;
  const back = -hd * 0.8;
  ctx.beginPath();
  ctx.moveTo(-side, hd);
  ctx.lineTo(-side, back);
  ctx.lineTo(side, back);
  ctx.lineTo(side, hd);
  ctx.stroke();
  ctx.restore();
}
