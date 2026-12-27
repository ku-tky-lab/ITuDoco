import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  summarize,
  bestDates,
  newId,
  normalizeNameKey,
  lineShareUrl,
} from '../docs/js/logic.js';

describe('logic.js: summarize', () => {
  it('回答0人は mark="−"、各カウント0を返す', () => {
    assert.deepEqual(summarize([]), { o: 0, t: 0, x: 0, n: 0, mark: '−' });
  });

  it('null や undefined（記号未選択＋コメントのみ等）を無視する', () => {
    assert.deepEqual(summarize([null, undefined]), { o: 0, t: 0, x: 0, n: 0, mark: '−' });
    assert.deepEqual(summarize([1, null, 1, undefined]), { o: 2, t: 0, x: 0, n: 2, mark: '〇' });
  });

  it('設計書 §6・§12 の全代表パターンを正しく判定する', () => {
    // 〇4 △1 → △
    assert.deepEqual(summarize([1, 1, 1, 1, 2]), { o: 4, t: 1, x: 0, n: 5, mark: '△' });
    // 〇3 ×2 → △
    assert.deepEqual(summarize([1, 1, 1, 3, 3]), { o: 3, t: 0, x: 2, n: 5, mark: '△' });
    // ×2 〇2（×がちょうど半数）→ △
    assert.deepEqual(summarize([3, 3, 1, 1]), { o: 2, t: 0, x: 2, n: 4, mark: '△' });
    // ×3 〇2（×が半数超）→ ×
    assert.deepEqual(summarize([3, 3, 3, 1, 1]), { o: 2, t: 0, x: 3, n: 5, mark: '×' });
    // 全員〇 → 〇
    assert.deepEqual(summarize([1, 1, 1]), { o: 3, t: 0, x: 0, n: 3, mark: '〇' });
    // △だけ → △
    assert.deepEqual(summarize([2, 2]), { o: 0, t: 2, x: 0, n: 2, mark: '△' });
    // ×1 △1（×がちょうど半数）→ △
    assert.deepEqual(summarize([3, 2]), { o: 0, t: 1, x: 1, n: 2, mark: '△' });
  });
});

describe('logic.js: bestDates', () => {
  it('空配列または全員未回答(n=0)の場合は空配列を返す', () => {
    assert.deepEqual(bestDates([]), []);
    assert.deepEqual(
      bestDates([
        { date: '2026-05-01', o: 0, x: 0, n: 0 },
        { date: '2026-05-02', o: 0, x: 0, n: 0 },
      ]),
      []
    );
  });

  it('回答人数が最多の候補日のみを比較対象にし、×最少→〇最多を選ぶ', () => {
    const rows = [
      { date: '2026-05-01', o: 2, x: 0, n: 2 }, // 回答人数が少ないため除外
      { date: '2026-05-02', o: 3, x: 1, n: 4 },
      { date: '2026-05-03', o: 2, x: 0, n: 4 }, // ×0だが〇2
      { date: '2026-05-04', o: 3, x: 0, n: 4 }, // ×0かつ〇3（最有力）
    ];
    assert.deepEqual(bestDates(rows), ['2026-05-04']);
  });

  it('同点の有力候補日はすべて返す（希望タブの選択肢IDでも同様に機能する）', () => {
    const rows = [
      { date: 'choice-a', o: 3, x: 0, n: 4 },
      { date: 'choice-b', o: 2, x: 0, n: 4 },
      { date: 'choice-c', o: 3, x: 0, n: 4 },
    ];
    assert.deepEqual(bestDates(rows), ['choice-a', 'choice-c']);
  });
});

describe('logic.js: newId', () => {
  it('22文字のbase64url文字列を生成し、連続生成で重複しない', () => {
    const generated = new Set();
    for (let i = 0; i < 100; i++) {
      const id = newId();
      assert.equal(id.length, 22);
      assert.match(id, /^[A-Za-z0-9_-]{22}$/);
      generated.add(id);
    }
    assert.equal(generated.size, 100);
  });
});

describe('logic.js: normalizeNameKey', () => {
  it('NFKC正規化・全空白除去・小文字化を行う', () => {
    assert.equal(normalizeNameKey('山田 太郎'), '山田太郎');
    assert.equal(normalizeNameKey('山田　太郎'), '山田太郎');
    assert.equal(normalizeNameKey('  山田\t太郎\n '), '山田太郎');
    assert.equal(normalizeNameKey('ＡＢＣ １２３'), 'abc123');
    assert.equal(normalizeNameKey('ｶﾀｶﾅ テスト'), 'カタカナテスト');
  });

  it('空文字やnull/undefinedは空文字を返す', () => {
    assert.equal(normalizeNameKey(''), '');
    assert.equal(normalizeNameKey('   '), '');
    assert.equal(normalizeNameKey(null), '');
    assert.equal(normalizeNameKey(undefined), '');
  });
});

describe('logic.js: lineShareUrl', () => {
  const base = 'https://example.github.io/itudoco/?id=AbCdEfGhIjKlMnOpQrStUv';

  it('日程タブ（回答）のLINE共有URLを正しく生成する', () => {
    const body =
      '上記イベントをご案内申し上げます。ご参加いただく場合、\n' +
      '日程調整の為に、ご都合の良い日付に〇をお付けください。';
    const url = lineShareUrl('春の飲み会', base);
    const expectedText = `【日程調整】春の飲み会\n${body}\n${base}`;
    assert.equal(url, 'https://line.me/R/share?text=' + encodeURIComponent(expectedText));
  });

  it('日程タブ（状況確認）のLINE共有URLを正しく生成する', () => {
    const body =
      '上記イベントをご案内申し上げます。ご参加いただく場合、\n' +
      '日程調整の為に、ご都合の良い日付に〇をお付けください。';
    const url = lineShareUrl('春の飲み会', base, { view: 'table' });
    const expectedText = `【日程調整】春の飲み会\n${body}\n${base}&v=table`;
    assert.equal(url, 'https://line.me/R/share?text=' + encodeURIComponent(expectedText));
  });

  it('希望タブ（回答・状況確認）の見出しとURLパラメータを正しく生成する', () => {
    const body =
      '上記イベントをご案内申し上げます。ご参加いただく場合、\n' +
      '日程調整の為に、ご都合の良い日付に〇をお付けください。';
    const wishAnswer = lineShareUrl('春の飲み会', base, {
      tab: 'wish',
      choiceTitle: 'お店',
    });
    assert.equal(
      wishAnswer,
      'https://line.me/R/share?text=' +
        encodeURIComponent(`【お店の希望】春の飲み会\n${body}\n${base}&t=wish`)
    );

    const wishTable = lineShareUrl('高尾山ハイキング', base, {
      tab: 'wish',
      choiceTitle: 'ルート',
      view: 'table',
    });
    assert.equal(
      wishTable,
      'https://line.me/R/share?text=' +
        encodeURIComponent(`【ルートの希望】高尾山ハイキング\n${body}\n${base}&t=wish&v=table`)
    );
  });

  it('希望タブでタブ名が空または未指定ならデフォルト「希望」を使う', () => {
    const body =
      '上記イベントをご案内申し上げます。ご参加いただく場合、\n' +
      '日程調整の為に、ご都合の良い日付に〇をお付けください。';
    const url = lineShareUrl('忘年会', `${base}&t=wish`);
    assert.equal(
      url,
      'https://line.me/R/share?text=' +
        encodeURIComponent(`【希望の希望】忘年会\n${body}\n${base}&t=wish`)
    );
  });

  it('元URLに余分なクエリやハッシュがあっても必要パラメータのみに正規化する', () => {
    const body =
      '上記イベントをご案内申し上げます。ご参加いただく場合、\n' +
      '日程調整の為に、ご都合の良い日付に〇をお付けください。';
    const dirtyUrl = `${base}&from=prevId&utm=1#section`;
    const url = lineShareUrl('春の飲み会', dirtyUrl);
    assert.equal(
      url,
      'https://line.me/R/share?text=' +
        encodeURIComponent(`【日程調整】春の飲み会\n${body}\n${base}`)
    );
  });
});
