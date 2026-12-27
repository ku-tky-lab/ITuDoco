// 日付・曜日・範囲展開・月カレンダーセル計算の純粋関数（UTC基準）

const WEEKDAYS_JA = '日月火水木金土';
const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_UTC_DATE = 86_400_000;

/**
 * 数値を2桁ゼロ埋め文字列にする。
 */
function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * UTCの年・月(1-12)・日から YYYY-MM-DD 文字列を作る。
 */
function toYmd(y, m, d) {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

/**
 * YYYY-MM-DD 文字列をパースし、実在する日付なら { y, m, d, utcMs, weekdayIndex } を返す。
 * 不正形式・存在しない日付は null を返す。
 */
function parseYmd(ymd) {
  if (typeof ymd !== 'string') return null;
  const match = YMD_PATTERN.exec(ymd);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m, d, utcMs: dt.getTime(), weekdayIndex: dt.getUTCDay() };
}

/**
 * YYYY-MM-DD の曜日を日本語1文字（日月火水木金土）で返す。
 * 不正な日付の場合は空文字を返す。
 */
export function weekday(ymd) {
  const parsed = parseYmd(ymd);
  if (!parsed) return '';
  return WEEKDAYS_JA[parsed.weekdayIndex];
}

/**
 * YYYY-MM-DD を日本語表示（例: "5/3(日)" または "2026/5/3(日)"）に整形する。
 * 不正な日付の場合は空文字を返す。
 */
export function formatDateJa(ymd, options = {}) {
  const parsed = parseYmd(ymd);
  if (!parsed) return '';
  const w = WEEKDAYS_JA[parsed.weekdayIndex];
  if (options.includeYear) {
    return `${parsed.y}/${parsed.m}/${parsed.d}(${w})`;
  }
  return `${parsed.m}/${parsed.d}(${w})`;
}

/**
 * 開始日〜終了日の範囲をUTC基準で YYYY-MM-DD 配列に展開する（両端含む）。
 * 不正形式・逆転・上限超過時は { ok: false, code, message } を返す。
 */
export function expandDateRange(startYmd, endYmd, maxDays = 60) {
  const start = parseYmd(startYmd);
  const end = parseYmd(endYmd);
  if (!start || !end) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: '日付はYYYY-MM-DD形式で正しく指定してください。',
    };
  }
  if (start.utcMs > end.utcMs) {
    return {
      ok: false,
      code: 'REVERSED_RANGE',
      message: '終了日は開始日以降の日付を指定してください。',
    };
  }
  const count = Math.round((end.utcMs - start.utcMs) / MS_PER_UTC_DATE) + 1;
  if (!Number.isInteger(maxDays) || maxDays < 1 || count > maxDays) {
    return {
      ok: false,
      code: 'MAX_DAYS_EXCEEDED',
      message: `一度に追加できる候補日は最大${maxDays}日までです。`,
    };
  }
  const dates = [];
  for (let i = 0; i < count; i++) {
    const dt = new Date(start.utcMs + i * MS_PER_UTC_DATE);
    dates.push(toYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()));
  }
  return { ok: true, dates };
}

/**
 * 指定年・月（1〜12）の日曜始まり7列カレンダーセル配列を返す。
 * 各セルは { ymd, dateNum, weekdayIndex, inMonth } を持つ。
 */
export function getMonthCalendarCells(year, month) {
  const firstDt = new Date(Date.UTC(year, month - 1, 1));
  const firstWeekday = firstDt.getUTCDay();
  const lastDateNum = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const cells = [];
  for (let i = 0; i < firstWeekday; i++) {
    cells.push({ ymd: null, dateNum: null, weekdayIndex: i, inMonth: false });
  }
  for (let dateNum = 1; dateNum <= lastDateNum; dateNum++) {
    const weekdayIndex = (firstWeekday + dateNum - 1) % 7;
    cells.push({
      ymd: toYmd(year, month, dateNum),
      dateNum,
      weekdayIndex,
      inMonth: true,
    });
  }
  const trailing = (7 - (cells.length % 7)) % 7;
  const startTrailingWeekday = cells.length % 7;
  for (let i = 0; i < trailing; i++) {
    cells.push({
      ymd: null,
      dateNum: null,
      weekdayIndex: (startTrailingWeekday + i) % 7,
      inMonth: false,
    });
  }
  return cells;
}
