import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateQrMatrix } from '../docs/js/qr.js';

describe('qr.js: オフラインQRコード生成（ISO/IEC 18004）', () => {
  it('公開URLから正常にQRマトリクスを生成し、3隅のファインダパターンが正しい', () => {
    const url = 'https://ku-tky-lab.github.io/ITuDoco/?id=5xwJSi-VS3SIKHM0YUzJNw';
    const { version, size, modules } = generateQrMatrix(url);

    assert.equal(version, 5);
    assert.equal(size, 37);
    assert.equal(modules.length, 37);

    // 左上ファインダ（7x7外枠が暗、中央3x3が暗）
    assert.equal(modules[0][0], 1);
    assert.equal(modules[0][6], 1);
    assert.equal(modules[6][0], 1);
    assert.equal(modules[3][3], 1);
    assert.equal(modules[1][1], 0);

    // 右上・左下ファインダ中心
    assert.equal(modules[3][size - 4], 1);
    assert.equal(modules[size - 4][3], 1);

    // 固定ダークモジュール (4*version + 9, 8)
    assert.equal(modules[size - 8][8], 1);
  });

  it('短いURLから長いURL（Version 1〜10）まで自動でバージョン選択して生成できる', () => {
    const shortRes = generateQrMatrix('https://a.jp');
    assert.equal(shortRes.version, 1);
    assert.equal(shortRes.size, 21);

    const longRes = generateQrMatrix('https://ku-tky-lab.github.io/ITuDoco/?id=' + 'A'.repeat(120));
    assert.ok(longRes.version >= 8 && longRes.version <= 10);
    assert.equal(longRes.size, longRes.version * 4 + 17);
  });

  it('最大長を超える入力では分かりやすいエラーを投げる', () => {
    assert.throws(() => generateQrMatrix('a'.repeat(300)), /最大長/);
  });
});
