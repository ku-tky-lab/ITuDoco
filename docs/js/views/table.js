// ITuDoco 日程状況確認＆希望状況確認画面（設計書 §5.3, §6, §10, §10A 準拠）
// 公開 Seam: renderTableView(root, route, ctx)

import { api } from '../api.js';
import { el, showMessageModal, copyToClipboard, showLineShareModal } from '../ui.js';
import { formatDateJa } from '../date.js';
import { STATUS, STATUS_MARK, summarize, bestDates, lineShareUrl, lineShareText } from '../logic.js';

const STORAGE_KEY_DATE_AXIS = 'itudoco_table_axis';
const STORAGE_KEY_WISH_AXIS = 'itudoco_table_axis_wish';

const AXIS_PARTICIPANT_ROWS = 'participant-rows';
const AXIS_ITEM_ROWS = 'item-rows';

const SAFE_HTTP_URL_PATTERN = /^https?:\/\//i;

/**
 * 画面遷移を安全に実行する
 * @param {{ navigate?: (url: string) => void }} ctx
 * @param {string} url
 */
function navigateTo(ctx, url) {
  if (typeof ctx?.navigate === 'function') {
    ctx.navigate(url);
  } else if (typeof window !== 'undefined') {
    window.location.href = url;
  }
}

/**
 * トップ画面のURLを返す
 * @returns {string}
 */
function getTopUrl() {
  if (typeof window !== 'undefined' && window.location?.pathname) {
    return window.location.pathname;
  }
  return './';
}

/**
 * イベント画面（回答／状況確認、日程／希望タブ）の相対URLを組み立てる
 * @param {string} eventId
 * @param {{ isWish?: boolean, isTable?: boolean }} [options]
 * @returns {string}
 */
function buildEventRelativeUrl(eventId, { isWish = false, isTable = false } = {}) {
  const params = new URLSearchParams();
  params.set('id', eventId);
  if (isWish) params.set('t', 'wish');
  if (isTable) params.set('v', 'table');
  return `?${params.toString()}`;
}

/**
 * 共有用の絶対URLを組み立てる
 * @param {string} eventId
 * @param {{ isWish?: boolean, isTable?: boolean }} [options]
 * @returns {string}
 */
function buildAbsoluteShareUrl(eventId, options = {}) {
  const base =
    typeof window !== 'undefined' && window.location
      ? `${window.location.origin}${window.location.pathname}`
      : '';
  return `${base}${buildEventRelativeUrl(eventId, options)}`;
}

/**
 * http:// または https:// で始まる安全なURLか判定する
 * @param {string} url
 * @returns {boolean}
 */
function isSafeHttpUrl(url) {
  return typeof url === 'string' && SAFE_HTTP_URL_PATTERN.test(url.trim());
}

/**
 * localStorage から縦横切替状態を安全に読み込む
 * @param {string} key
 * @param {string} fallback
 * @returns {string}
 */
function readAxisPreference(key, fallback) {
  try {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) {
      return fallback;
    }
    const val = globalThis.localStorage.getItem(key);
    if (val === AXIS_PARTICIPANT_ROWS || val === AXIS_ITEM_ROWS) {
      return val;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * localStorage に縦横切替状態を安全に保存する
 * @param {string} key
 * @param {string} value
 */
function writeAxisPreference(key, value) {
  try {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) {
      return;
    }
    globalThis.localStorage.setItem(key, value);
  } catch {
    // プライベートブラウズ等で書込不可の場合は無視
  }
}

/**
 * ステータス値に対応する表示色・背景スタイルを返す
 * @param {number|null|undefined} status
 * @returns {{ symbol: string, color: string, bg: string }}
 */
function getStatusStyle(status) {
  if (status === STATUS.OK) {
    return { symbol: STATUS_MARK[1], color: 'var(--mark-o-fg)', bg: 'var(--mark-o-bg)' };
  }
  if (status === STATUS.MAYBE) {
    return { symbol: STATUS_MARK[2], color: 'var(--mark-t-fg)', bg: 'var(--mark-t-bg)' };
  }
  if (status === STATUS.NG) {
    return { symbol: STATUS_MARK[3], color: 'var(--mark-x-fg)', bg: 'var(--mark-x-bg)' };
  }
  return { symbol: '−', color: 'var(--text-muted)', bg: 'transparent' };
}

/**
 * 集計記号（〇/△/×/−）に対応する文字色を返す
 * @param {string} mark
 * @returns {string}
 */
function getTallyMarkColor(mark) {
  if (mark === '〇') return 'var(--mark-o-fg)';
  if (mark === '△') return 'var(--mark-t-fg)';
  if (mark === '×') return 'var(--mark-x-fg)';
  return 'var(--text-muted)';
}

/**
 * 決定日に参加可能（〇または△）な参加者のみに絞り込む（設計書 §10A）
 * @param {Array<{ id: string, name: string, answers?: Array<{ date: string, status: number|null }> }>} participants
 * @param {string} decidedDate
 * @returns {Array}
 */
function filterParticipantsForDecidedDate(participants, decidedDate) {
  if (!decidedDate) return participants;
  return participants.filter((p) => {
    const ans = (p.answers || []).find((a) => a.date === decidedDate);
    return ans && (ans.status === STATUS.OK || ans.status === STATUS.MAYBE);
  });
}

/**
 * 参加者ID -> アイテムキー -> { status, comment } の参照マップを構築する
 * @param {Array} participants
 * @param {boolean} isWish
 * @returns {Map<string, Map<string, { status: number|null, comment: string }>>}
 */
function buildAnswerMap(participants, isWish) {
  const outer = new Map();
  for (const p of participants) {
    const inner = new Map();
    const list = isWish ? p.choiceAnswers || [] : p.answers || [];
    for (const a of list) {
      const key = isWish ? a.choiceId : a.date;
      if (key) {
        inner.set(key, {
          status: a.status === null || a.status === undefined ? null : Number(a.status),
          comment: typeof a.comment === 'string' ? a.comment : '',
        });
      }
    }
    outer.set(p.id, inner);
  }
  return outer;
}

/**
 * 各候補日（または選択肢）の集計結果と有力アイテム集合を算出する
 * @param {Array<{ key: string }>} items
 * @param {Array<{ id: string }>} participants
 * @param {Map<string, Map<string, { status: number|null, comment: string }>>} answerMap
 * @returns {{ tallyByKey: Map<string, { o: number, t: number, x: number, n: number, mark: string }>, bestKeySet: Set<string> }}
 */
function computeItemTallies(items, participants, answerMap) {
  const tallyByKey = new Map();
  const rows = [];

  for (const item of items) {
    const statuses = participants.map((p) => {
      const entry = answerMap.get(p.id)?.get(item.key);
      return entry ? entry.status : null;
    });
    const tally = summarize(statuses);
    tallyByKey.set(item.key, tally);
    rows.push({
      date: item.key,
      o: tally.o,
      x: tally.x,
      n: tally.n,
    });
  }

  const bestKeySet = new Set(bestDates(rows));
  return { tallyByKey, bestKeySet };
}

/**
 * 回答セル（記号＋コメント印タップモーダル）を生成する
 * @param {{ status: number|null, comment: string } | undefined} entry
 * @param {string} participantName
 * @param {string} itemTitle
 * @returns {HTMLElement}
 */
function createAnswerCell(entry, participantName, itemTitle) {
  const status = entry ? entry.status : null;
  const comment = entry && typeof entry.comment === 'string' ? entry.comment.trim() : '';
  const styleInfo = getStatusStyle(status);

  const tdStyle = {};
  if (styleInfo.bg !== 'transparent') {
    tdStyle.background = styleInfo.bg;
  }

  const markSpan = el('span', {
    style: {
      fontWeight: '700',
      fontSize: '17px',
      color: styleInfo.color,
    },
    text: styleInfo.symbol,
  });

  if (!comment) {
    return el('td', { style: tdStyle }, markSpan);
  }

  // コメントがある場合はセル全体をタップしやすいボタンにし、コメント印を添える
  const commentBtn = el(
    'button',
    {
      type: 'button',
      'aria-label': `${participantName}・${itemTitle}のコメントを表示`,
      style: {
        border: '0',
        background: 'transparent',
        padding: '4px 6px',
        minHeight: '44px',
        minWidth: '44px',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '3px',
      },
      onClick: () => {
        showMessageModal({
          title: `${participantName} のコメント`,
          detail: `対象: ${itemTitle}（回答: ${styleInfo.symbol}）`,
          message: comment,
          closeText: '閉じる',
        });
      },
    },
    markSpan,
    el('span', {
      'aria-hidden': 'true',
      style: { fontSize: '13px', lineHeight: '1' },
      text: '💬',
    }),
  );

  return el('td', { style: { ...tdStyle, padding: '4px 6px' } }, commentBtn);
}

/**
 * 集計セル（記号・人数内訳・未回答あり・有力表示）を生成する
 * @param {{ o: number, t: number, x: number, n: number, mark: string }} tally
 * @param {boolean} isBest
 * @param {number} totalParticipants
 * @returns {HTMLElement}
 */
function createTallyCell(tally, isBest, totalParticipants) {
  const hasUnanswered = totalParticipants > 0 && tally.n < totalParticipants;
  const children = [
    el('div', {
      style: {
        fontWeight: '700',
        fontSize: '18px',
        color: getTallyMarkColor(tally.mark),
        lineHeight: '1.2',
      },
      text: isBest ? `★ ${tally.mark}` : tally.mark,
    }),
    el('span', {
      className: 'summary-counts',
      text: `〇${tally.o} △${tally.t} ×${tally.x}`,
    }),
  ];

  if (hasUnanswered) {
    children.push(
      el('span', {
        className: 'summary-counts',
        style: { color: 'var(--mark-t-fg)', fontWeight: '600' },
        text: '未回答あり',
      }),
    );
  }

  return el(
    'td',
    {
      className: isBest ? 'is-best' : '',
      style: { verticalAlign: 'middle' },
    },
    children,
  );
}

/**
 * 候補日または選択肢の見出しセル（th）を生成する
 * @param {{ key: string, title: string, memo: string, url?: string }} item
 * @param {{ isWish: boolean, isBest: boolean, isStickyCol: boolean }} options
 * @returns {HTMLElement}
 */
function createItemHeaderCell(item, { isWish, isBest, isStickyCol }) {
  const classes = [];
  if (isStickyCol) classes.push('sticky-col');
  if (isBest) classes.push('is-best');

  const style = isStickyCol
    ? {
        maxWidth: isWish ? '170px' : '140px',
        whiteSpace: 'normal',
        wordBreak: 'break-word',
        textAlign: 'left',
      }
    : {
        minWidth: isWish ? '120px' : '84px',
        maxWidth: isWish ? '180px' : 'none',
        whiteSpace: isWish ? 'normal' : 'nowrap',
        wordBreak: isWish ? 'break-word' : 'normal',
      };

  const titleLine = el('div', {
    style: { fontWeight: '700', lineHeight: '1.3' },
    text: isBest ? `★ ${item.title}` : item.title,
  });

  const children = [titleLine];

  if (item.memo) {
    children.push(
      el('div', {
        style: {
          fontSize: '12px',
          fontWeight: '400',
          color: 'var(--text-secondary)',
          marginTop: '2px',
          lineHeight: '1.3',
        },
        text: item.memo,
      }),
    );
  }

  if (isWish && isSafeHttpUrl(item.url)) {
    children.push(
      el('div', { style: { marginTop: '4px' } },
        el('a', {
          href: item.url.trim(),
          target: '_blank',
          rel: 'noopener noreferrer',
          style: {
            fontSize: '12px',
            fontWeight: '600',
            textDecoration: 'underline',
          },
          text: '詳細を見る ↗',
        }),
      ),
    );
  }

  return el('th', { scope: isStickyCol ? 'row' : 'col', className: classes.join(' '), style }, children);
}

/**
 * 参加者の自由コメント（日程/希望）を取得する
 * @param {{ dateComment?: string, wishComment?: string }} participant
 * @param {boolean} isWish
 * @returns {string}
 */
function getParticipantFreeComment(participant, isWish) {
  const raw = isWish ? participant?.wishComment : participant?.dateComment;
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * 参加者名の見出しセル（コメントがある場合は💬ボタン付き）を生成する
 */
function createParticipantNameCell(participant, isWish, isStickyCol) {
  const comment = getParticipantFreeComment(participant, isWish);
  const children = [el('span', { text: participant.name })];
  if (comment) {
    children.push(
      el('button', {
        type: 'button',
        className: 'no-print',
        'aria-label': `${participant.name}のコメントを表示`,
        style: {
          border: '0',
          background: 'transparent',
          padding: '2px 4px',
          marginLeft: '4px',
          minHeight: '36px',
          minWidth: '32px',
          fontSize: '14px',
          verticalAlign: 'middle',
        },
        text: '💬',
        onClick: () => {
          showMessageModal({
            title: `${participant.name} さんのコメント`,
            message: comment,
            closeText: '閉じる',
          });
        },
      }),
    );
  }

  return el(
    'th',
    {
      scope: isStickyCol ? 'row' : 'col',
      className: isStickyCol ? 'sticky-col' : '',
      style: isStickyCol
        ? {
            maxWidth: '132px',
            whiteSpace: 'normal',
            wordBreak: 'break-word',
          }
        : {
            minWidth: '68px',
            maxWidth: '120px',
            whiteSpace: 'normal',
            wordBreak: 'break-word',
          },
    },
    children,
  );
}

/**
 * 状況確認テーブルを構築する
 * @param {{
 *   items: Array<{ key: string, title: string, memo: string, url?: string }>,
 *   participants: Array<{ id: string, name: string }>,
 *   answerMap: Map<string, Map<string, { status: number|null, comment: string }>>,
 *   tallyByKey: Map<string, { o: number, t: number, x: number, n: number, mark: string }>,
 *   bestKeySet: Set<string>,
 *   isWish: boolean,
 *   axisMode: string,
 * }} params
 * @returns {HTMLElement}
 */
function buildStatusTable({
  items,
  participants,
  answerMap,
  tallyByKey,
  bestKeySet,
  isWish,
  axisMode,
}) {
  const itemsAsRows = axisMode === AXIS_ITEM_ROWS;
  const totalParticipants = participants.length;

  const theadRow = el('tr');
  const tbodyRows = [];

  if (!itemsAsRows) {
    // 縦＝氏名、横＝候補日（または選択肢）、最下行が集計
    theadRow.append(
      el('th', {
        scope: 'col',
        className: 'sticky-col',
        style: { minWidth: '88px' },
        text: '氏名',
      }),
    );
    for (const item of items) {
      theadRow.append(
        createItemHeaderCell(item, {
          isWish,
          isBest: bestKeySet.has(item.key),
          isStickyCol: false,
        }),
      );
    }

    for (const p of participants) {
      const tr = el('tr');
      tr.append(createParticipantNameCell(p, isWish, true));
      for (const item of items) {
        const entry = answerMap.get(p.id)?.get(item.key);
        tr.append(createAnswerCell(entry, p.name, item.title));
      }
      tbodyRows.push(tr);
    }

    // 最下行：集計
    const tallyTr = el('tr');
    tallyTr.append(
      el('th', {
        scope: 'row',
        className: 'sticky-col',
        style: { background: 'var(--bg-subtle)' },
        text: '集計',
      }),
    );
    for (const item of items) {
      const tally = tallyByKey.get(item.key) || { o: 0, t: 0, x: 0, n: 0, mark: '−' };
      tallyTr.append(createTallyCell(tally, bestKeySet.has(item.key), totalParticipants));
    }
    tbodyRows.push(tallyTr);
  } else {
    // 縦＝候補日（または選択肢）、横＝氏名、最右列が集計
    theadRow.append(
      el('th', {
        scope: 'col',
        className: 'sticky-col',
        style: { minWidth: isWish ? '120px' : '96px' },
        text: isWish ? '選択肢' : '日付',
      }),
    );
    for (const p of participants) {
      theadRow.append(createParticipantNameCell(p, isWish, false));
    }
    theadRow.append(
      el('th', {
        scope: 'col',
        style: { minWidth: '104px' },
        text: '集計',
      }),
    );

    for (const item of items) {
      const tr = el('tr');
      const isBest = bestKeySet.has(item.key);
      tr.append(
        createItemHeaderCell(item, {
          isWish,
          isBest,
          isStickyCol: true,
        }),
      );
      for (const p of participants) {
        const entry = answerMap.get(p.id)?.get(item.key);
        tr.append(createAnswerCell(entry, p.name, item.title));
      }
      const tally = tallyByKey.get(item.key) || { o: 0, t: 0, x: 0, n: 0, mark: '−' };
      tr.append(createTallyCell(tally, isBest, totalParticipants));
      tbodyRows.push(tr);
    }
  }

  const table = el(
    'table',
    { className: 'status-table matrix-table' },
    el('thead', {}, theadRow),
    el('tbody', {}, tbodyRows),
  );

  return el('div', { className: 'table-wrap' }, table);
}

/**
 * エラーカード（404／通信エラー）を描画する
 * @param {HTMLElement} root
 * @param {{ title: string, message: string, onRetry?: () => void, ctx: { navigate?: (url: string) => void } }} options
 */
function renderErrorCard(root, { title, message, onRetry, ctx }) {
  const actions = [];
  if (typeof onRetry === 'function') {
    actions.push(
      el('button', {
        type: 'button',
        className: 'btn-primary',
        text: '再読み込み',
        onClick: onRetry,
      }),
    );
  }
  actions.push(
    el('button', {
      type: 'button',
      className: actions.length > 0 ? 'btn-secondary' : 'btn-primary',
      text: 'トップへ戻る',
      onClick: () => navigateTo(ctx, getTopUrl()),
    }),
  );

  const card = el(
    'section',
    { className: 'section-card' },
    el('h1', { className: 'section-title', text: title }),
    el('p', { style: { margin: '0 0 14px', color: 'var(--text-secondary)' }, text: message }),
    el('div', { style: { display: 'grid', gap: '8px' } }, actions),
  );

  root.replaceChildren(card);
}

/**
 * 日程状況確認＆希望状況確認画面を描画する
 * @param {HTMLElement} root
 * @param {{ name?: string, id?: string, tab?: string }} route
 * @param {{ navigate?: (url: string) => void, setHeaderSubtitle?: (text: string) => void }} [ctx]
 */
export async function renderTableView(root, route = {}, ctx = {}) {
  const eventId = route?.id ? String(route.id).trim() : '';
  if (!eventId) {
    renderErrorCard(root, {
      title: 'ページが見つかりません',
      message: 'イベントIDが指定されていません。URLを確認してください。',
      ctx,
    });
    return;
  }

  if (typeof ctx?.setHeaderSubtitle === 'function') {
    ctx.setHeaderSubtitle('状況確認');
  }

  // 読み込み中表示
  root.replaceChildren(
    el(
      'section',
      { className: 'section-card' },
      el('p', { style: { margin: '0', color: 'var(--text-secondary)' }, text: '読み込み中...' }),
    ),
  );

  let eventData;
  try {
    eventData = await api.getEvent(eventId);
  } catch (err) {
    if (err?.status === 404) {
      renderErrorCard(root, {
        title: 'ページが見つかりません',
        message: '指定された日程調整ページは存在しないか、すでに削除されています。',
        ctx,
      });
    } else {
      renderErrorCard(root, {
        title: '読み込みに失敗しました',
        message: err?.message || '通信エラーが発生しました。時間をおいて再度お試しください。',
        onRetry: () => renderTableView(root, route, ctx),
        ctx,
      });
    }
    return;
  }

  const choices = Array.isArray(eventData.choices) ? eventData.choices : [];
  const hasChoices = choices.length > 0;
  const choiceTitle = eventData.choiceTitle || '希望';

  // 選択肢0件のときは ?t=wish で開かれても日程状況確認へフォールバックする
  const isWish = hasChoices && route?.tab === 'wish';

  if (typeof ctx?.setHeaderSubtitle === 'function') {
    ctx.setHeaderSubtitle(isWish ? `${choiceTitle}状況確認` : '日程状況確認');
  }

  const axisStorageKey = isWish ? STORAGE_KEY_WISH_AXIS : STORAGE_KEY_DATE_AXIS;
  const defaultAxis = isWish ? AXIS_ITEM_ROWS : AXIS_PARTICIPANT_ROWS;
  let axisMode = readAxisPreference(axisStorageKey, defaultAxis);

  // 希望タブ固有：決定日〇△絞り込みトグル（初期状態はオフ）
  let onlyDecidedParticipants = false;

  const allParticipants = Array.isArray(eventData.participants) ? eventData.participants : [];
  const candidateDates = Array.isArray(eventData.dates) ? eventData.dates : [];

  const items = isWish
    ? choices.map((c) => ({
        key: c.id,
        title: c.label,
        memo: c.memo || '',
        url: c.url || '',
      }))
    : candidateDates.map((d) => ({
        key: d.date,
        title: formatDateJa(d.date),
        memo: d.memo || '',
      }));

  // --- 1. 上部固定2タブ（選択肢が1件以上ある場合のみ表示） ---
  let topTabsNode = null;
  if (hasChoices) {
    const dateTabBtn = el('button', {
      type: 'button',
      role: 'tab',
      'aria-selected': isWish ? 'false' : 'true',
      className: `top-tab-btn${isWish ? '' : ' is-active'}`,
      text: '日程',
      onClick: () => {
        if (isWish) {
          navigateTo(ctx, buildEventRelativeUrl(eventId, { isWish: false, isTable: true }));
        }
      },
    });

    const wishTabBtn = el('button', {
      type: 'button',
      role: 'tab',
      'aria-selected': isWish ? 'true' : 'false',
      className: `top-tab-btn${isWish ? ' is-active' : ''}`,
      text: choiceTitle,
      onClick: () => {
        if (!isWish) {
          navigateTo(ctx, buildEventRelativeUrl(eventId, { isWish: true, isTable: true }));
        }
      },
    });

    topTabsNode = el('nav', { className: 'top-tabs', role: 'tablist', 'aria-label': '表示切替タブ' }, dateTabBtn, wishTabBtn);
  }

  // --- 2. イベントヘッダー・決定日バナー＆開催メモ ---
  const now = new Date();
  const printStamp = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()}`;
  const headerChildren = [
    el('h1', {
      className: 'section-title print-event-title',
      style: { fontSize: '20px', marginBottom: '4px', whiteSpace: 'pre-wrap' },
      text: eventData.title || '',
    }),
    el('p', {
      style: { margin: '0', fontSize: '14px', color: 'var(--text-secondary)' },
      text: isWish ? `${choiceTitle}状況確認` : '日程状況確認',
    }),
    el('p', {
      className: 'print-only print-meta-line',
      text: `作成日: ${printStamp}（いつ？どこ？）`,
    }),
  ];

  if (eventData.decidedDate || eventData.recordMemo) {
    const bannerChildren = [];
    if (eventData.decidedDate) {
      bannerChildren.push(
        el('div', {
          style: { fontWeight: '700' },
          text: `決定日: ${formatDateJa(eventData.decidedDate, { includeYear: true })}`,
        }),
      );
    }
    if (eventData.recordMemo) {
      bannerChildren.push(
        el('div', {
          style: {
            marginTop: eventData.decidedDate ? '6px' : '0',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          },
          text: eventData.recordMemo,
        }),
      );
    }
    headerChildren.push(el('div', { className: 'decided-banner' }, bannerChildren));
  }

  const headerCard = el('section', { className: 'section-card' }, headerChildren);

  // --- 3. 表コントロール＋表本体カード ---
  const tableContainer = el('div');
  const filterInfoText = el('p', {
    style: { margin: '6px 0 0', fontSize: '13px', color: 'var(--text-secondary)', display: 'none' },
  });

  function getAxisToggleLabel() {
    if (isWish) {
      return axisMode === AXIS_ITEM_ROWS
        ? '縦横を切替（氏名×選択肢にする）'
        : '縦横を切替（選択肢×氏名にする）';
    }
    return axisMode === AXIS_PARTICIPANT_ROWS
      ? '縦横を切替（日付×氏名にする）'
      : '縦横を切替（氏名×日付にする）';
  }

  const axisToggleBtn = el('button', {
    type: 'button',
    className: 'btn-secondary no-print',
    text: getAxisToggleLabel(),
    onClick: () => {
      axisMode = axisMode === AXIS_PARTICIPANT_ROWS ? AXIS_ITEM_ROWS : AXIS_PARTICIPANT_ROWS;
      writeAxisPreference(axisStorageKey, axisMode);
      axisToggleBtn.textContent = getAxisToggleLabel();
      renderTableArea();
    },
  });

  const printPdfBtn = el('button', {
    type: 'button',
    className: 'btn-status-blue no-print',
    style: { minHeight: '46px', fontSize: '15px' },
    text: '一覧表を印刷 / PDF保存',
    onClick: () => {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
      }
    },
  });

  const controlsBar = el(
    'div',
    { className: 'table-controls-bar no-print' },
    axisToggleBtn,
    printPdfBtn,
  );

  // 希望タブかつ決定日ありの場合のみ「決定日に来られる人だけで集計」トグルを表示
  let decidedFilterWrap = null;
  if (isWish && eventData.decidedDate) {
    const filterCheckbox = el('input', {
      type: 'checkbox',
      id: 'wish-decided-filter',
      checked: onlyDecidedParticipants,
      style: { width: '20px', height: '20px', margin: '0', flexShrink: '0' },
      onChange: () => {
        onlyDecidedParticipants = filterCheckbox.checked;
        renderTableArea();
      },
    });

    const filterLabel = el(
      'label',
      {
        for: 'wish-decided-filter',
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          minHeight: '44px',
          padding: '8px 10px',
          marginTop: '8px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-subtle)',
          border: '1px solid var(--border-color)',
          fontWeight: '600',
          fontSize: '15px',
          cursor: 'pointer',
        },
      },
      filterCheckbox,
      el('span', { text: '決定日に来られる人だけで集計（〇・△のみ）' }),
    );

    decidedFilterWrap = el('div', { className: 'no-print' }, filterLabel, filterInfoText);
  }

  function renderTableArea() {
    const targetParticipants =
      isWish && onlyDecidedParticipants && eventData.decidedDate
        ? filterParticipantsForDecidedDate(allParticipants, eventData.decidedDate)
        : allParticipants;

    if (isWish && eventData.decidedDate) {
      if (onlyDecidedParticipants) {
        filterInfoText.style.display = 'block';
        filterInfoText.textContent = `決定日（${formatDateJa(eventData.decidedDate)}）が〇・△の対象者: ${targetParticipants.length}人 / 全${allParticipants.length}人`;
      } else {
        filterInfoText.style.display = 'none';
        filterInfoText.textContent = '';
      }
    }

    if (isWish && onlyDecidedParticipants && targetParticipants.length === 0) {
      tableContainer.replaceChildren(
        el('p', {
          style: {
            margin: '12px 0 4px',
            padding: '14px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-subtle)',
            color: 'var(--text-secondary)',
            textAlign: 'center',
            fontWeight: '600',
          },
          text: '対象者がいません',
        }),
      );
      return;
    }

    const answerMap = buildAnswerMap(targetParticipants, isWish);
    const { tallyByKey, bestKeySet } = computeItemTallies(items, targetParticipants, answerMap);

    const hintLine = el('p', {
      className: 'no-print',
      style: { margin: '10px 0 8px', fontSize: '13px', color: 'var(--text-secondary)' },
      text: '★ は有力候補です。💬 の付いたセルをタップするとコメントを読めます。',
    });

    const tableWrap = buildStatusTable({
      items,
      participants: targetParticipants,
      answerMap,
      tallyByKey,
      bestKeySet,
      isWish,
      axisMode,
    });

    const emptyNotice =
      targetParticipants.length === 0
        ? el('p', {
            style: { margin: '10px 0 0', fontSize: '14px', color: 'var(--text-secondary)' },
            text: 'まだ回答が登録されていません。',
          })
        : null;

    // みんなのコメント一覧（1人1つの自由コメントを名前付きで全文表示）
    const freeComments = targetParticipants
      .map((p) => ({ name: p.name, text: getParticipantFreeComment(p, isWish) }))
      .filter((c) => c.text.length > 0);

    const commentsSection = el(
      'div',
      { style: { marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--border-color)' } },
      el('h3', { className: 'section-title', text: 'みんなのコメント一覧' }),
      freeComments.length > 0
        ? el(
            'div',
            {},
            ...freeComments.map((c) =>
              el(
                'div',
                { className: 'comment-list-item' },
                el('div', { className: 'comment-list-name', text: c.name }),
                el('p', { className: 'comment-list-body', text: c.text }),
              ),
            ),
          )
        : el('p', {
            style: { margin: '0', fontSize: '14px', color: 'var(--text-muted)' },
            text: 'コメントはまだありません。',
          }),
    );

    tableContainer.replaceChildren(
      hintLine,
      tableWrap,
      ...(emptyNotice ? [emptyNotice] : []),
      commentsSection,
    );
  }

  const tableCardChildren = [controlsBar];
  if (decidedFilterWrap) {
    tableCardChildren.push(decidedFilterWrap);
  }
  tableCardChildren.push(tableContainer);

  const tableCard = el('section', { className: 'section-card' }, tableCardChildren);
  renderTableArea();

  // --- 4. 共有＆ナビゲーションカード ---
  const sharePageUrl = buildAbsoluteShareUrl(eventId, { isWish, isTable: true });
  const shareOpts = {
    tab: isWish ? 'wish' : 'event',
    choiceTitle,
    view: 'table',
  };
  const lineText = lineShareText(eventData.title || '', sharePageUrl, shareOpts);
  const lineHref = lineShareUrl(eventData.title || '', sharePageUrl, shareOpts);

  const copyFeedback = el('p', {
    style: {
      margin: '6px 0 0',
      fontSize: '14px',
      color: 'var(--accent-primary)',
      fontWeight: '600',
      display: 'none',
    },
  });
  const copyFallbackBox = el('div', { style: { marginTop: '8px' } });

  const backToAnswerBtn = el('button', {
    type: 'button',
    className: 'btn-primary',
    text: '回答画面へ戻る',
    onClick: () => {
      navigateTo(ctx, buildEventRelativeUrl(eventId, { isWish, isTable: false }));
    },
  });

  const lineShareLink = el('button', {
    type: 'button',
    className: 'btn-secondary',
    text: 'LINEで送る',
    onClick: () => {
      const savedText = isWish ? eventData.wishLineShareText : eventData.lineShareText;
      const textToShow =
        typeof savedText === 'string' && savedText.length > 0 ? savedText : lineText;
      showLineShareModal({
        text: textToShow,
        defaultText: lineText,
        shareHref: lineHref,
        onSave: async (editedText) => {
          const updated = await api.updateLineShareText(eventId, {
            tab: isWish ? 'wish' : 'event',
            text: editedText,
          });
          if (updated && typeof updated === 'object') {
            eventData = updated;
          }
        },
      });
    },
  });

  const copyBtn = el('button', {
    type: 'button',
    className: 'btn-secondary',
    text: 'URLをコピー',
    onClick: async () => {
      copyFallbackBox.replaceChildren();
      const result = await copyToClipboard(sharePageUrl, {
        fallbackContainer: copyFallbackBox,
      });
      if (result.ok) {
        copyFeedback.textContent = 'URLをコピーしました。';
        copyFeedback.style.display = 'block';
      } else {
        copyFeedback.textContent = '';
        copyFeedback.style.display = 'none';
      }
    },
  });

  const shareCard = el(
    'section',
    { className: 'section-card no-print' },
    el('h2', { className: 'section-title', text: '共有・移動' }),
    el('div', { style: { display: 'grid', gap: '8px' } }, backToAnswerBtn, lineShareLink, copyBtn),
    copyFeedback,
    copyFallbackBox,
  );

  const pageNodes = [];
  if (topTabsNode) pageNodes.push(topTabsNode);
  pageNodes.push(headerCard, tableCard, shareCard);

  root.replaceChildren(...pageNodes);
}
