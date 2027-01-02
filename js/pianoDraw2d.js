// pianoDraw2d.js — アップライトピアノの 2D 平面図アイコン
//
// 家具のローカル座標で、占有範囲（幅 hw*2 × 奥行 hd*2 px）に、奥（-Z）の本体と屋根、手前（+Z）の鍵盤を描く。

/** 白鍵の数（88 鍵のうち） */
export const PIANO_WHITE_KEYS = 52;

/** 黒鍵が入る位置。値 i は、左から i 番目と i+1 番目の白鍵の境目（左端の白鍵はラ）。 */
export const PIANO_BLACK_KEYS = Array.from({ length: PIANO_WHITE_KEYS - 1 }, (_, i) => i)
  .filter((i) => 'ACDFG'.includes('ABCDEFG'[i % 7]));

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number}} sc 家具中心のスクリーン座標
 * @param {{rotationDeg?:number, flipLR?:boolean, flipUD?:boolean, color?:string}} f
 * @param {number} hw 幅の半分（px）
 * @param {number} hd 奥行の半分（px）
 */
export function drawPiano2d(ctx, sc, f, hw, hd) {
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
  const body = f.color || '#16161a';
  rect(-hw, -hd, hw * 2, hd * 1.23, body); // 本体と屋根
  rect(-hw, hd * 0.23, hw * 2, hd * 0.77, body); // 鍵盤の台と両脇の腕木

  // 鍵盤
  const left = -hw * 0.91;
  const keyW = (hw * 1.82) / PIANO_WHITE_KEYS;
  const top = hd * 0.43;
  const len = hd * 0.49;
  rect(left, top, keyW * PIANO_WHITE_KEYS, len, '#f6f4ee');
  // 縮小表示では鍵の線がつぶれるので、見分けられる大きさのときだけ描く
  if (keyW >= 2) {
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let i = 1; i < PIANO_WHITE_KEYS; i++) {
      ctx.moveTo(left + keyW * i, top);
      ctx.lineTo(left + keyW * i, top + len);
    }
    ctx.stroke();
  }
  ctx.fillStyle = '#16161a';
  for (const i of PIANO_BLACK_KEYS) {
    ctx.fillRect(left + keyW * (i + 0.7), top, keyW * 0.6, len * 0.62);
  }

  // 屋根の前側の合わせ目
  ctx.strokeStyle = '#8a8f98';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-hw * 0.96, -hd * 0.2);
  ctx.lineTo(hw * 0.96, -hd * 0.2);
  ctx.stroke();
  ctx.restore();
}
