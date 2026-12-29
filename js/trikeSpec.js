// trikeSpec.js — 電動三輪（前 1 輪・後 2 輪）の寸法と見た目の定義。2D・3D で共有する
//
// 寸法は mm。全長×全幅×全高は各販売元・紹介記事の公表値。全幅はミラーを含むものとして描く。
//   アーバントライカー: https://vehiclefun.tokyo/vflineup/urban-triker/
//   EVトゥクトゥク（ビークルファン）: https://motor-fan.jp/bikes/article/29489/

export const TRIKE_SPECS = {
  urban: {
    wMM: 1190, dMM: 2300, hMM: 1520,
    bodyColor: '#1c1d22',
    accentColor: '#c9ced6',   // 前面の V 字メッキ
    sideCurtain: true,        // 側面の幌
  },
  tuktuk: {
    wMM: 995, dMM: 2010, hMM: 1600,
    bodyColor: '#f2f3ef',
    accentColor: '#2a2c31',
    sideCurtain: false,
  },
};
