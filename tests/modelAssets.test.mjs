// カタログの 3D モデルがすべてあり、ファイルの外の画像やデータを必要としない（読み込みエラーが出ない）ことの確認
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FURNITURE, PLUMBING_TYPES, EXTERIOR_TYPES } from '../js/catalog.js';

const paths = new Set([...FURNITURE, ...PLUMBING_TYPES, ...EXTERIOR_TYPES].map((c) => c.model3d).filter(Boolean));

for (const path of paths) {
  test(`${path} は単体で読み込める`, () => {
    const glb = readFileSync(new URL(`../${path}`, import.meta.url));
    assert.equal(glb.toString('ascii', 0, 4), 'glTF');
    assert.equal(glb.readUInt32LE(8), glb.length, 'ヘッダーの長さが実際と違う');
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
    const external = [...(json.images || []), ...(json.buffers || [])]
      .map((x) => x.uri)
      .filter((uri) => uri && !uri.startsWith('data:'));
    assert.deepEqual(external, []);
  });
}
