import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { weekday, formatDateJa, expandDateRange, getMonthCalendarCells } from '../docs/js/date.js';

describe('date.js: weekday', () => {
  it('YYYY-MM-DD をUTC基準で日本語の曜日1文字に変換する', () => {
    assert.equal(weekday('2026-05-03'), '日');
    assert.equal(weekday('2026-05-04'), '月');
    assert.equal(weekday('2026-05-05'), '火');
    assert.equal(weekday('2026-05-06'), '水');
    assert.equal(weekday('2026-05-07'), '木');
    assert.equal(weekday('2026-05-08'), '金');
    assert.equal(weekday('2026-05-09'), '土');
  });

  it('うるう日や年末年始も時差ずれせず正しく曜日を返す', () => {
    assert.equal(weekday('2024-02-29'), '木');
    assert.equal(weekday('2026-12-31'), '木');
    assert.equal(weekday('2027-01-01'), '金');
  });

  it('不正な形式や存在しない日付は空文字を返す', () => {
    assert.equal(weekday('2026-02-30'), '');
    assert.equal(weekday('2025-02-29'), '');
    assert.equal(weekday('invalid'), '');
    assert.equal(weekday(''), '');
  });
});

describe('date.js: formatDateJa', () => {
  it('デフォルトで M/D(曜) 形式に整形する', () => {
    assert.equal(formatDateJa('2026-05-03'), '5/3(日)');
    assert.equal(formatDateJa('2026-12-31'), '12/31(木)');
  });

  it('includeYear: true のとき YYYY/M/D(曜) 形式に整形する', () => {
    assert.equal(formatDateJa('2026-05-03', { includeYear: true }), '2026/5/3(日)');
  });

  it('不正な日付は空文字を返す', () => {
    assert.equal(formatDateJa('2026-02-30'), '');
    assert.equal(formatDateJa(''), '');
  });
});

describe('date.js: expandDateRange', () => {
  it('開始日〜終了日の範囲をUTC基準で両端含む YYYY-MM-DD 配列に展開する', () => {
    const res = expandDateRange('2026-05-01', '2026-05-03');
    assert.deepEqual(res, {
      ok: true,
      dates: ['2026-05-01', '2026-05-02', '2026-05-03'],
    });
  });

  it('開始日と終了日が同一なら1件の配列を返す', () => {
    const res = expandDateRange('2026-05-01', '2026-05-01');
    assert.deepEqual(res, { ok: true, dates: ['2026-05-01'] });
  });

  it('月またぎ・年またぎ・うるう年を正確に展開する', () => {
    const leap = expandDateRange('2024-02-28', '2024-03-01');
    assert.deepEqual(leap, {
      ok: true,
      dates: ['2024-02-28', '2024-02-29', '2024-03-01'],
    });
    const yearCross = expandDateRange('2026-12-30', '2027-01-02');
    assert.deepEqual(yearCross, {
      ok: true,
      dates: ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
    });
  });

  it('開始日が終了日より後の場合は REVERSED_RANGE エラーを返す', () => {
    const res = expandDateRange('2026-05-05', '2026-05-01');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'REVERSED_RANGE');
  });

  it('不正形式または存在しない日付の場合は INVALID_FORMAT エラーを返す', () => {
    assert.equal(expandDateRange('2026-5-1', '2026-05-03').code, 'INVALID_FORMAT');
    assert.equal(expandDateRange('2026-02-29', '2026-03-02').code, 'INVALID_FORMAT');
    assert.equal(expandDateRange('2026-05-01', '').code, 'INVALID_FORMAT');
  });

  it('上限日数（デフォルト60日・任意上限）の境界を正しく判定する', () => {
    const ok60 = expandDateRange('2026-05-01', '2026-06-29'); // 31 + 29 = 60日
    assert.equal(ok60.ok, true);
    assert.equal(ok60.dates.length, 60);

    const ng61 = expandDateRange('2026-05-01', '2026-06-30'); // 61日
    assert.equal(ng61.ok, false);
    assert.equal(ng61.code, 'MAX_DAYS_EXCEEDED');

    const ngCustom = expandDateRange('2026-05-01', '2026-05-04', 3);
    assert.equal(ngCustom.ok, false);
    assert.equal(ngCustom.code, 'MAX_DAYS_EXCEEDED');
  });
});

describe('date.js: getMonthCalendarCells', () => {
  it('日曜始まりの7列グリッドセル配列を生成する（2026年5月: 1日は金曜日・31日まで）', () => {
    const cells = getMonthCalendarCells(2026, 5);
    assert.equal(cells.length % 7, 0);
    assert.equal(cells.length, 42); // 先頭空5 + 31日 + 末尾空6 = 42
    // 先頭5マス（日〜木）は月外パディング
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(cells[i], {
        ymd: null,
        dateNum: null,
        weekdayIndex: i,
        inMonth: false,
      });
    }
    // 6マス目が 2026-05-01（金: weekdayIndex=5）
    assert.deepEqual(cells[5], {
      ymd: '2026-05-01',
      dateNum: 1,
      weekdayIndex: 5,
      inMonth: true,
    });
    // 2026-05-31（日: weekdayIndex=0）はインデックス 5 + 30 = 35
    assert.deepEqual(cells[35], {
      ymd: '2026-05-31',
      dateNum: 31,
      weekdayIndex: 0,
      inMonth: true,
    });
    // 末尾6マス（月〜土）は月外パディング
    for (let i = 36; i < 42; i++) {
      assert.equal(cells[i].inMonth, false);
      assert.equal(cells[i].ymd, null);
    }
  });

  it('28日ぴったり（日曜始まり・平年2月）は28セルになる（2026年2月）', () => {
    const cells = getMonthCalendarCells(2026, 2);
    assert.equal(cells.length, 28);
    assert.equal(cells[0].ymd, '2026-02-01');
    assert.equal(cells[0].weekdayIndex, 0);
    assert.equal(cells[27].ymd, '2026-02-28');
    assert.equal(cells[27].weekdayIndex, 6);
  });

  it('うるう年の2月は29日まで含む（2024年2月）', () => {
    const cells = getMonthCalendarCells(2024, 2);
    const inMonthCells = cells.filter((c) => c.inMonth);
    assert.equal(inMonthCells.length, 29);
    assert.equal(inMonthCells[28].ymd, '2024-02-29');
  });
});
