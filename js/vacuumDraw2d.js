// vacuumDraw2d.js — スタンドに立てたコードレス掃除機の 2D 平面図アイコン
//
// 家具のローカル座標で、占有範囲（幅 hw*2 × 奥行 hd*2 px）に、奥（-Z）の充電台、手前（+Z）のヘッド、中央の本体を描く。

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number}} sc 家具中心のスクリーン座標
 * @param {{rotationDeg?:number, flipLR?:boolean, flipUD?:boolean, color?:string}} f
 * @param {number} hw 幅の半分（px）
 * @param {number} hd 奥行の半分（px）
 */
export function drawVacuum2d(ctx, sc, f, hw, hd) {
  ctx.save();
  ctx.translate(sc.x, sc.y);
  ctx.rotate(((f.rotationDeg || 0) * Math.PI) / 180);
  ctx.scale(f.flipLR ? -1 : 1, f.flipUD ? -1 : 1);
  ctx.strokeStyle = '#2c3444';
  ctx.lineWidth = 1;
  const rect = (x, y, w, h, fill) => {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  };
  const body = f.color || '#26282d';
  rect(-hw, -hd, hw * 2, hd * 1.2, '#eceef0'); // 充電台
  rect(-hw * 0.93, hd * 0.25, hw * 1.86, hd * 0.75, body); // ヘッド
  ctx.beginPath();
  ctx.ellipse(0, 0, hw * 0.4, hd * 0.33, 0, 0, Math.PI * 2);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.strokeStyle = '#c9a86a';
  ctx.stroke();
  ctx.restore();
}
