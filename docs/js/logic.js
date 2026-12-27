// 集計・ID生成・氏名正規化・LINE共有URL生成の純粋関数

/** 回答ステータス定数（1=〇, 2=△, 3=×） */
export const STATUS = Object.freeze({
  OK: 1,
  MAYBE: 2,
  NG: 3,
});

/** 回答ステータスに対応する表示記号 */
export const STATUS_MARK = Object.freeze({
  1: '〇',
  2: '△',
  3: '×',
});

/**
 * 回答ステータス配列（1=〇, 2=△, 3=×, null等は無視）を集計する。
 * @param {Iterable<number|null|undefined>} statuses
 * @returns {{ o: number, t: number, x: number, n: number, mark: string }}
 */
export function summarize(statuses) {
  const c = { o: 0, t: 0, x: 0 };
  for (const s of statuses) {
    if (s === 1) c.o++;
    else if (s === 2) c.t++;
    else if (s === 3) c.x++;
  }
  const n = c.o + c.t + c.x;
  const mark = n === 0 ? '−' : c.x > n / 2 ? '×' : c.x + c.t > 0 ? '△' : '〇';
  return { ...c, n, mark };
}

/**
 * 回答人数が最多の行のみを対象に、×最少→〇最多の有力な候補日（または選択肢ID）をすべて返す。
 * @param {Array<{ date: string, o: number, x: number, n: number }>} rows
 * @returns {string[]}
 */
export function bestDates(rows) {
  const max = Math.max(0, ...rows.map((r) => r.n));
  if (max === 0) return [];
  const pool = rows.filter((r) => r.n === max);
  const minX = Math.min(...pool.map((r) => r.x));
  const low = pool.filter((r) => r.x === minX);
  const maxO = Math.max(...low.map((r) => r.o));
  return low.filter((r) => r.o === maxO).map((r) => r.date);
}

/**
 * UUID v4 の16バイトを base64url にした22文字のイベントIDを生成する。
 * @returns {string}
 */
export function newId() {
  const hex = crypto.randomUUID().replaceAll('-', '');
  const bytes = hex.match(/../g).map((h) => parseInt(h, 16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/**
 * 参加者氏名を NFKC 正規化・全空白除去・小文字化して一意判定用の name_key を生成する。
 * @param {string|null|undefined} name
 * @returns {string}
 */
export function normalizeNameKey(name) {
  if (name == null) return '';
  return String(name).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/**
 * 共有用のURLを必要最小限のクエリ（id / t=wish / v=table）に正規化する。
 */
function normalizeSharePageUrl(pageUrl, isWish, isTable) {
  try {
    const parsed = new URL(pageUrl);
    const id = parsed.searchParams.get('id');
    if (!id) return pageUrl;
    const params = new URLSearchParams();
    params.set('id', id);
    if (isWish) params.set('t', 'wish');
    if (isTable) params.set('v', 'table');
    return `${parsed.origin}${parsed.pathname}?${params.toString()}`;
  } catch {
    return pageUrl;
  }
}

const DEFAULT_LINE_SHARE_BODY =
  '上記イベントをご案内申し上げます。ご参加いただく場合、\n' +
  '日程調整の為に、ご都合の良い日付に〇をお付けください。';

/**
 * LINE共有で送信する本文テキスト（見出し＋案内文＋URL）を生成する。
 * ADR-002 / §10 / §10A に従い、開いているタブ・画面に応じた見出しとURLを組み立てる。
 * @param {string} title イベント名
 * @param {string} pageUrl 対象ページのURL
 * @param {{ tab?: 'event'|'wish', choiceTitle?: string, view?: 'answer'|'table' }} [options]
 * @returns {string}
 */
export function lineShareText(title, pageUrl, options = {}) {
  let urlTab = 'event';
  let urlView = 'answer';
  try {
    const parsed = new URL(pageUrl);
    if (parsed.searchParams.get('t') === 'wish') urlTab = 'wish';
    if (parsed.searchParams.get('v') === 'table') urlView = 'table';
  } catch {
    // 相対URL等の場合はオプション指定をそのまま優先する
  }

  const isWish = options.tab ? options.tab === 'wish' : urlTab === 'wish';
  const isTable = options.view ? options.view === 'table' : urlView === 'table';
  const cleanUrl = normalizeSharePageUrl(pageUrl, isWish, isTable);

  const label = options.choiceTitle ? String(options.choiceTitle) : '希望';
  const heading = isWish ? `【${label}の希望】${title}` : `【日程調整】${title}`;
  return `${heading}\n${DEFAULT_LINE_SHARE_BODY}\n${cleanUrl}`;
}

/**
 * LINE共有リンク（https://line.me/R/share?text=...）を生成する。
 * @param {string} title イベント名
 * @param {string} pageUrl 対象ページのURL
 * @param {{ tab?: 'event'|'wish', choiceTitle?: string, view?: 'answer'|'table' }} [options]
 * @returns {string}
 */
export function lineShareUrl(title, pageUrl, options = {}) {
  const text = lineShareText(title, pageUrl, options);
  return 'https://line.me/R/share?text=' + encodeURIComponent(text);
}
