// いつ？どこ？ 日程回答画面（UI v2: B案ステップ型・タイトル横共有・カレンダー直接タップ・上方アクション・自由コメント1本化）
// 公開 Seam: renderEventView(root, route, ctx)

import { api } from '../api.js';
import {
  el,
  showConfirmModal,
  renderMonthCalendar,
  copyToClipboard,
  showLineShareModal,
  showQrModal,
} from '../ui.js';
import { createQrSvgElement } from '../qr.js';
import { formatDateJa } from '../date.js';
import { STATUS, lineShareUrl, lineShareText } from '../logic.js';
import { renderWishTab } from './wish.js';

const MAX_NAME_LENGTH = 20;
const STATUS_CYCLE = [null, STATUS.OK, STATUS.MAYBE, STATUS.NG];

const DATE_LEGEND_ITEMS = [
  { cls: 'is-o', sym: '〇', text: '参加できる' },
  { cls: 'is-t', sym: '△', text: '調整次第' },
  { cls: 'is-x', sym: '×', text: '参加できない' },
];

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
 * 共有用の絶対URLを組み立てる
 * @param {string} eventId
 * @param {'event' | 'wish'} activeTab
 * @returns {string}
 */
function buildShareUrl(eventId, activeTab) {
  const base =
    typeof window !== 'undefined' && window.location
      ? `${window.location.origin}${window.location.pathname}`
      : '';
  const params = new URLSearchParams();
  params.set('id', eventId);
  if (activeTab === 'wish') {
    params.set('t', 'wish');
  }
  return `${base}?${params.toString()}`;
}

/**
 * ブラウザ履歴のクエリ文字列を現在タブに合わせて更新する
 * @param {string} eventId
 * @param {'event' | 'wish'} activeTab
 */
function syncTabUrl(eventId, activeTab) {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const params = new URLSearchParams();
  params.set('id', eventId);
  if (activeTab === 'wish') {
    params.set('t', 'wish');
  }
  const nextUrl = `${window.location.pathname}?${params.toString()}`;
  window.history.replaceState({}, '', nextUrl);
}

/**
 * 画面遷移を安全に実行する
 * @param {{ navigate?: (url: string) => void }} ctx
 * @param {string} url
 */
function executeNavigate(ctx, url) {
  if (typeof ctx?.navigate === 'function') {
    ctx.navigate(url);
  } else if (typeof window !== 'undefined') {
    window.location.href = url;
  }
}

/**
 * 参加者の日程回答を Map(date -> { status, comment }) に変換する
 */
function buildDateAnswersMap(dates, answers) {
  const byDate = new Map();
  for (const ans of answers || []) {
    byDate.set(ans.date, {
      status: ans.status ?? null,
      comment: ans.comment ?? '',
    });
  }
  const result = new Map();
  for (const item of dates || []) {
    const found = byDate.get(item.date);
    result.set(item.date, {
      status: found ? found.status : null,
      comment: found ? found.comment : '',
    });
  }
  return result;
}

/**
 * 参加者の希望回答を Map(choiceId -> { status, comment }) に変換する
 */
function buildChoiceAnswersMap(choices, choiceAnswers) {
  const byChoice = new Map();
  for (const ans of choiceAnswers || []) {
    byChoice.set(ans.choiceId, {
      status: ans.status ?? null,
      comment: ans.comment ?? '',
    });
  }
  const result = new Map();
  for (const item of choices || []) {
    const found = byChoice.get(item.id);
    result.set(item.id, {
      status: found ? found.status : null,
      comment: found ? found.comment : '',
    });
  }
  return result;
}

/**
 * 回答Mapをディープコピーする
 */
function cloneAnswersMap(source) {
  const copy = new Map();
  for (const [key, val] of source.entries()) {
    copy.set(key, { status: val.status ?? null, comment: val.comment ?? '' });
  }
  return copy;
}

/**
 * 2つの回答Mapに未保存の差分があるかを判定する
 */
function hasMapDiff(baseMap, draftMap) {
  if (baseMap.size !== draftMap.size) return true;
  for (const [key, baseVal] of baseMap.entries()) {
    const draftVal = draftMap.get(key);
    if (!draftVal) return true;
    if ((baseVal.status ?? null) !== (draftVal.status ?? null)) return true;
    if ((baseVal.comment ?? '').trim() !== (draftVal.comment ?? '').trim()) return true;
  }
  return false;
}

/**
 * カレンダー表示用の marks オブジェクト（date -> status）を生成する
 */
function buildCalendarMarks(draftMap) {
  const marks = {};
  for (const [date, val] of draftMap.entries()) {
    marks[date] = val.status ?? null;
  }
  return marks;
}

/**
 * 404 または読み込みエラー画面を描画する
 */
function renderLoadError(root, { title, message, canRetry = false, onRetry, onGoTop }) {
  const actions = [];
  if (canRetry && typeof onRetry === 'function') {
    actions.push(
      el('button', {
        type: 'button',
        className: 'btn-primary',
        text: '再読み込みする',
        onClick: onRetry,
      }),
    );
  }
  actions.push(
    el('button', {
      type: 'button',
      className: canRetry ? 'btn-secondary' : 'btn-primary',
      text: 'トップへ戻る',
      onClick: onGoTop,
    }),
  );

  const card = el(
    'section',
    { className: 'section-card' },
    el('h1', { className: 'section-title', style: { fontSize: '20px' }, text: title }),
    el('p', {
      style: { margin: '0 0 14px', color: 'var(--text-secondary)' },
      text: message,
    }),
    el('div', { style: { display: 'grid', gap: '8px' } }, actions),
  );
  root.replaceChildren(card);
}

/**
 * 日程回答画面（および希望タブ回答画面）を描画する
 */
export async function renderEventView(root, route = {}, ctx = {}) {
  const eventId = route?.id ? String(route.id).trim() : '';

  if (typeof ctx?.setHeaderSubtitle === 'function') {
    ctx.setHeaderSubtitle('');
  }

  if (!eventId) {
    renderLoadError(root, {
      title: 'ページが見つかりませんでした',
      message: 'イベントIDが指定されていません。URLを確認してください。',
      onGoTop: () => executeNavigate(ctx, getTopUrl()),
    });
    return;
  }

  root.replaceChildren(
    el(
      'section',
      { className: 'section-card' },
      el('p', {
        style: { margin: '0', color: 'var(--text-secondary)' },
        text: '読み込み中...',
      }),
    ),
  );

  let eventData;
  try {
    eventData = await api.getEvent(eventId);
  } catch (err) {
    if (err?.status === 404) {
      renderLoadError(root, {
        title: 'ページが見つかりませんでした',
        message: 'URLが間違っているか、このイベントはすでに削除された可能性があります。',
        onGoTop: () => executeNavigate(ctx, getTopUrl()),
      });
    } else {
      renderLoadError(root, {
        title: '読み込みに失敗しました',
        message: err?.message || '通信エラーが発生しました。時間をおいて再度お試しください。',
        canRetry: true,
        onRetry: () => renderEventView(root, route, ctx),
        onGoTop: () => executeNavigate(ctx, getTopUrl()),
      });
    }
    return;
  }

  // --- 画面状態 ---
  let activeTab =
    route?.tab === 'wish' && (eventData.choices?.length || 0) > 0 ? 'wish' : 'event';
  let selectedParticipantId = null;
  let newParticipantName = '';
  let isNewMode = (eventData.participants?.length || 0) === 0;
  let saving = false;
  let dateErrorMessage = '';
  let dateSuccessMessage = '';
  let wishErrorMessage = '';
  let wishSuccessMessage = '';

  let initialDateAnswers = buildDateAnswersMap(eventData.dates, []);
  let draftDateAnswers = cloneAnswersMap(initialDateAnswers);
  let initialDateComment = '';
  let draftDateComment = '';

  let initialChoiceAnswers = buildChoiceAnswersMap(eventData.choices, []);
  let draftChoiceAnswers = cloneAnswersMap(initialChoiceAnswers);
  let initialWishComment = '';
  let draftWishComment = '';

  // カレンダー表示月（月送り状態を保持する）
  let calendarYearMonth = null;

  function getSelectedParticipant() {
    if (!selectedParticipantId) return null;
    return (eventData.participants || []).find((p) => p.id === selectedParticipantId) || null;
  }

  function isDateTabDirty() {
    if (isNewMode && newParticipantName.trim() !== '') return true;
    if (draftDateComment !== initialDateComment) return true;
    return hasMapDiff(initialDateAnswers, draftDateAnswers);
  }

  function isWishTabDirty() {
    if (isNewMode && newParticipantName.trim() !== '') return true;
    if (draftWishComment !== initialWishComment) return true;
    return hasMapDiff(initialChoiceAnswers, draftChoiceAnswers);
  }

  function isAnyDirty() {
    return isDateTabDirty() || isWishTabDirty();
  }

  async function confirmDiscardIfDirty(
    detailMessage = '保存していない入力内容が失われます。このまま続けますか？',
  ) {
    if (!isAnyDirty()) return true;
    return showConfirmModal({
      title: '未保存の変更があります',
      message: detailMessage,
      confirmText: '破棄して続ける',
      cancelText: 'キャンセル',
      danger: true,
    });
  }

  async function safeNavigate(url) {
    const ok = await confirmDiscardIfDirty(
      '保存していない入力内容が失われます。このまま別の画面へ移動しますか？',
    );
    if (!ok) return;
    executeNavigate(ctx, url);
  }

  function loadParticipantState(participantId, { newMode = false } = {}) {
    selectedParticipantId = participantId;
    isNewMode = newMode;
    newParticipantName = '';
    dateErrorMessage = '';
    dateSuccessMessage = '';
    wishErrorMessage = '';
    wishSuccessMessage = '';

    const target = participantId
      ? (eventData.participants || []).find((p) => p.id === participantId) || null
      : null;

    if (target) {
      initialDateAnswers = buildDateAnswersMap(eventData.dates, target.answers);
      initialChoiceAnswers = buildChoiceAnswersMap(eventData.choices, target.choiceAnswers);
      initialDateComment = typeof target.dateComment === 'string' ? target.dateComment : '';
      initialWishComment = typeof target.wishComment === 'string' ? target.wishComment : '';
    } else {
      initialDateAnswers = buildDateAnswersMap(eventData.dates, []);
      initialChoiceAnswers = buildChoiceAnswersMap(eventData.choices, []);
      initialDateComment = '';
      initialWishComment = '';
    }
    draftDateAnswers = cloneAnswersMap(initialDateAnswers);
    draftChoiceAnswers = cloneAnswersMap(initialChoiceAnswers);
    draftDateComment = initialDateComment;
    draftWishComment = initialWishComment;
  }

  // --- DOM コンテナ骨格（B案：上部タブ → イベントヘッダー → お名前 → 上方アクション帯 → タブ本体 → 幹事メニュー） ---
  const topTabsWrap = el('div');
  const headerWrap = el('div');
  const participantWrap = el('div');
  const actionBarWrap = el('div');
  const tabBodyWrap = el('div');
  const organizerContainer = el('div', { className: 'organizer-container' });

  root.replaceChildren(
    topTabsWrap,
    headerWrap,
    participantWrap,
    actionBarWrap,
    tabBodyWrap,
    organizerContainer,
  );

  // --- 1. 上部固定2タブ（選択肢0件のときは非表示） ---
  function renderTopTabs() {
    const choices = eventData.choices || [];
    if (choices.length === 0) {
      topTabsWrap.replaceChildren();
      return;
    }

    const choiceTitle = eventData.choiceTitle || '希望';

    const dateTabBtn = el('button', {
      type: 'button',
      className: activeTab === 'event' ? 'top-tab-btn is-active' : 'top-tab-btn',
      role: 'tab',
      'aria-selected': activeTab === 'event' ? 'true' : 'false',
      text: '日程',
      onClick: async () => {
        if (activeTab === 'event') return;
        const ok = await confirmDiscardIfDirty(
          '保存していない希望の入力内容が失われます。日程タブへ切り替えますか？',
        );
        if (!ok) return;
        draftChoiceAnswers = cloneAnswersMap(initialChoiceAnswers);
        draftWishComment = initialWishComment;
        wishErrorMessage = '';
        wishSuccessMessage = '';
        activeTab = 'event';
        syncTabUrl(eventData.id, activeTab);
        renderAllSections();
      },
    });

    const wishTabBtn = el('button', {
      type: 'button',
      className: activeTab === 'wish' ? 'top-tab-btn is-active' : 'top-tab-btn',
      role: 'tab',
      'aria-selected': activeTab === 'wish' ? 'true' : 'false',
      text: choiceTitle,
      onClick: async () => {
        if (activeTab === 'wish') return;
        const ok = await confirmDiscardIfDirty(
          '保存していない日程の入力内容が失われます。タブを切り替えますか？',
        );
        if (!ok) return;
        draftDateAnswers = cloneAnswersMap(initialDateAnswers);
        draftDateComment = initialDateComment;
        dateErrorMessage = '';
        dateSuccessMessage = '';
        activeTab = 'wish';
        syncTabUrl(eventData.id, activeTab);
        renderAllSections();
      },
    });

    topTabsWrap.replaceChildren(
      el('nav', { className: 'top-tabs', role: 'tablist', 'aria-label': '表示タブ' }, dateTabBtn, wishTabBtn),
    );
  }

  // --- 2. イベント情報ヘッダー（タイトル横にLINE/URL共有を凝縮） ---
  function renderHeaderBand() {
    if (typeof ctx?.setHeaderSubtitle === 'function') {
      ctx.setHeaderSubtitle(eventData.title || '');
    }

    const shareUrl = buildShareUrl(eventData.id, activeTab);
    const shareOpts = {
      tab: activeTab,
      choiceTitle: eventData.choiceTitle || '希望',
      view: 'answer',
    };
    const defaultLineText = lineShareText(eventData.title, shareUrl, shareOpts);
    const savedLineText =
      activeTab === 'wish' ? eventData.wishLineShareText : eventData.lineShareText;
    const currentLineText =
      typeof savedLineText === 'string' && savedLineText.length > 0
        ? savedLineText
        : defaultLineText;
    const lineHref = lineShareUrl(eventData.title, shareUrl, shareOpts);

    const copyStatus = el('div', {
      style: {
        marginTop: '6px',
        fontSize: '13px',
        color: 'var(--accent-primary)',
        fontWeight: '700',
        display: 'none',
      },
    });
    const copyFallback = el('div', { style: { marginTop: '6px' } });

    const lineBtn = el('button', {
      type: 'button',
      className: 'btn-mini-line',
      'aria-label': 'LINEで送る',
      text: 'LINE',
      onClick: () => {
        const latestSaved =
          activeTab === 'wish' ? eventData.wishLineShareText : eventData.lineShareText;
        const textToShow =
          typeof latestSaved === 'string' && latestSaved.length > 0
            ? latestSaved
            : defaultLineText;
        showLineShareModal({
          text: textToShow,
          defaultText: defaultLineText,
          shareHref: lineHref,
          onSave: async (editedText) => {
            const updated = await api.updateLineShareText(eventData.id, {
              tab: activeTab,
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
      className: 'btn-mini-copy',
      'aria-label': 'URLをコピー',
      text: 'URL',
      onClick: async () => {
        copyStatus.style.display = 'none';
        copyStatus.textContent = '';
        copyFallback.replaceChildren();
        const res = await copyToClipboard(shareUrl, { fallbackContainer: copyFallback });
        if (res.ok) {
          copyStatus.textContent = 'URLをコピーしました。';
          copyStatus.style.display = 'block';
        }
      },
    });

    let qrThumbNode = null;
    try {
      qrThumbNode = createQrSvgElement(shareUrl, { quietZone: 2, sizePx: 34 });
    } catch {
      qrThumbNode = el('span', { text: 'QR' });
    }

    const qrBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn-mini-qr',
        title: 'QRコードを拡大表示',
        'aria-label': 'このページのQRコードを表示',
        onClick: () => {
          showQrModal({
            url: shareUrl,
            title: 'このページのQRコード',
          });
        },
      },
      qrThumbNode,
    );

    const bandChildren = [
      el(
        'div',
        { className: 'event-head-row' },
        el('h1', { className: 'event-head-title', text: eventData.title }),
        el('div', { className: 'share-inline' }, lineBtn, copyBtn, qrBtn),
      ),
      copyStatus,
      copyFallback,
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
              marginTop: eventData.decidedDate ? '4px' : '0',
              whiteSpace: 'pre-wrap',
            },
            text: eventData.recordMemo,
          }),
        );
      }
      bandChildren.push(el('div', { className: 'decided-banner' }, bannerChildren));
    }

    if (eventData.prevEvent && eventData.prevEvent.id) {
      bandChildren.push(
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          style: {
            marginTop: '8px',
            minHeight: '44px',
            fontSize: '14px',
            textAlign: 'left',
          },
          text: `前回のページを見る: ${eventData.prevEvent.title}`,
          onClick: () => safeNavigate(`?id=${encodeURIComponent(eventData.prevEvent.id)}`),
        }),
      );
    }

    headerWrap.replaceChildren(el('section', { className: 'flat-band' }, bandChildren));
  }

  // --- 3. STEP 1: お名前選択帯（日程・希望の両タブで「＋ 新しいお名前として回答」を表示） ---
  function renderParticipantBand() {
    const participants = eventData.participants || [];
    const pillButtons = [];

    for (const participant of participants) {
      const isSelected = !isNewMode && selectedParticipantId === participant.id;
      pillButtons.push(
        el('button', {
          type: 'button',
          className: isSelected ? 'name-pill is-selected' : 'name-pill',
          'aria-pressed': isSelected ? 'true' : 'false',
          disabled: saving,
          text: participant.name,
          onClick: async () => {
            if (!isNewMode && selectedParticipantId === participant.id) return;
            const ok = await confirmDiscardIfDirty(
              '保存していない入力内容が失われます。別のお名前に切り替えますか？',
            );
            if (!ok) return;
            loadParticipantState(participant.id, { newMode: false });
            renderParticipantBand();
            renderActionBand();
            renderTabBody();
          },
        }),
      );
    }

    // 項目10: お店の希望タブでも「＋ 新しいお名前として回答」を表示
    pillButtons.push(
      el('button', {
        type: 'button',
        className: isNewMode ? 'name-pill is-selected' : 'name-pill',
        'aria-pressed': isNewMode ? 'true' : 'false',
        disabled: saving,
        text: '＋ 新しいお名前として回答',
        onClick: async () => {
          if (isNewMode) return;
          const ok = await confirmDiscardIfDirty(
            '保存していない入力内容が失われます。新しいお名前として入力を始めますか？',
          );
          if (!ok) return;
          loadParticipantState(null, { newMode: true });
          renderParticipantBand();
          renderActionBand();
          renderTabBody();
        },
      }),
    );

    const bandChildren = [
      el(
        'h2',
        { className: 'step-heading' },
        el('span', { className: 'step-num', text: '1' }),
        'お名前',
      ),
      el('p', {
        style: { margin: '0 0 8px', fontSize: '13px', color: 'var(--text-secondary)' },
        text: '登録済みのお名前をタップして登録・修正するか、「新しいお名前として回答」をクリックしてください。',
      }),
      el('div', { className: 'name-pills' }, pillButtons),
    ];

    if (isNewMode) {
      const nameInput = el('input', {
        id: 'participant-new-name',
        type: 'text',
        className: 'text-input',
        maxlength: String(MAX_NAME_LENGTH),
        value: newParticipantName,
        disabled: saving,
        placeholder: `お名前を入力（${MAX_NAME_LENGTH}字以内）`,
        'aria-label': `新しいお名前（${MAX_NAME_LENGTH}字以内）`,
        onInput: (evt) => {
          newParticipantName = evt.target.value;
        },
      });

      bandChildren.push(
        el(
          'div',
          { style: { marginTop: '8px' } },
          nameInput,
        ),
      );
    }

    participantWrap.replaceChildren(
      el('section', { className: 'flat-band is-tinted' }, bandChildren),
    );
  }

  // --- 4. 上方アクション帯（お名前直下にオレンジ「保存」× ディープブルー「状況を見る」） ---
  function renderActionBand() {
    const isWish = activeTab === 'wish';
    const selectedParticipant = getSelectedParticipant();
    const saveDisabled = saving || (!isNewMode && !selectedParticipant);

    const saveBtn = el('button', {
      type: 'button',
      className: 'btn-save-orange',
      disabled: saveDisabled,
      text: saving ? '保存中...' : isWish ? '希望を保存する' : '回答を保存する',
      onClick: () => {
        if (isWish) {
          handleSaveWishAnswers();
        } else {
          handleSaveDateAnswers();
        }
      },
    });

    const tableUrl = isWish
      ? `?id=${encodeURIComponent(eventData.id)}&t=wish&v=table`
      : `?id=${encodeURIComponent(eventData.id)}&v=table`;

    const tableBtn = el('button', {
      type: 'button',
      className: 'btn-status-blue',
      disabled: saving,
      text: '状況を見る',
      onClick: () => safeNavigate(tableUrl),
    });

    actionBarWrap.replaceChildren(
      el('div', { className: 'flat-band' }, el('div', { className: 'action-bar' }, saveBtn, tableBtn)),
    );
  }

  // --- 5. タブ本体描画（日程タブ / 希望タブ） ---
  function renderDateTabBody() {
    const dates = eventData.dates || [];
    const selectedParticipant = getSelectedParticipant();
    const canEdit = isNewMode || Boolean(selectedParticipant);

    const nodes = [];

    if (dateErrorMessage) {
      nodes.push(
        el('div', {
          className: 'error-banner',
          role: 'alert',
          text: dateErrorMessage,
        }),
      );
    }

    if (dateSuccessMessage) {
      nodes.push(
        el(
          'div',
          { className: 'flat-band' },
          el('div', {
            className: 'decided-banner',
            role: 'status',
            style: { marginTop: '0', fontWeight: '700' },
            text: dateSuccessMessage,
          }),
        ),
      );
    }

    // 〇△×の凡例
    const legendEl = el(
      'div',
      { className: 'mark-legend', 'aria-label': '記号の意味' },
      ...DATE_LEGEND_ITEMS.map((it) =>
        el(
          'span',
          { className: 'legend-item' },
          el('span', { className: `legend-dot ${it.cls}`, text: it.sym }),
          el('span', { text: it.text }),
        ),
      ),
    );

    // 候補カレンダー（直接タップで 未選択 → 〇 → △ → × → 未選択）
    const calendarEl = renderMonthCalendar({
      mode: 'answer',
      year: calendarYearMonth?.year,
      month: calendarYearMonth?.month,
      candidateDates: dates.map((d) => d.date),
      marks: buildCalendarMarks(draftDateAnswers),
      onMonthChange: (y, m) => {
        calendarYearMonth = { year: y, month: m };
      },
      onSelectDate: (ymd) => {
        if (saving) return;
        if (!canEdit) {
          dateErrorMessage =
            '先に上のお名前一覧から選ぶか、「＋ 新しいお名前として回答」を押してください。';
          renderDateTabBody();
          return;
        }
        const current = draftDateAnswers.get(ymd) || { status: null, comment: '' };
        const idx = STATUS_CYCLE.indexOf(current.status ?? null);
        const nextStatus = STATUS_CYCLE[(idx + 1) % STATUS_CYCLE.length];
        draftDateAnswers.set(ymd, { status: nextStatus, comment: current.comment ?? '' });
        calendarEl.update({ marks: buildCalendarMarks(draftDateAnswers) });
      },
    });

    // 日別メモまたは決定日がある場合のみカレンダー下にコンパクト表示
    const memoItems = dates.filter((d) => d.memo || eventData.decidedDate === d.date);
    const memoListEl =
      memoItems.length > 0
        ? el(
            'ul',
            { className: 'date-memo-list' },
            ...memoItems.map((m) => {
              const label = formatDateJa(m.date);
              const decidedTag = eventData.decidedDate === m.date ? '【決定日】' : '';
              const body = [decidedTag, m.memo].filter(Boolean).join(' ');
              return el('li', { text: `📌 ${label}: ${body}` });
            }),
          )
        : null;

    nodes.push(
      el(
        'section',
        { className: 'flat-band' },
        el(
          'h2',
          { className: 'step-heading' },
          el('span', { className: 'step-num', text: '2' }),
          '候補カレンダーに印をつける',
        ),
        el('p', {
          style: { margin: '0 0 6px', fontSize: '13px', color: 'var(--text-secondary)' },
          text: '候補日をタップするたびに 〇 → △ → × → 未選択 と切り替わります。',
        }),
        legendEl,
        !canEdit
          ? el('p', {
              style: { margin: '0 0 8px', fontSize: '13px', color: 'var(--text-secondary)' },
              text: '上のお名前一覧から選ぶか、「＋ 新しいお名前として回答」を押すと入力できます。',
            })
          : null,
        calendarEl,
        memoListEl,
      ),
    );

    // STEP 3: 自由コメント欄（1つだけ・長さ制限なし）
    const commentTextarea = el('textarea', {
      id: 'date-free-comment',
      className: 'text-area',
      rows: '3',
      disabled: !canEdit || saving,
      placeholder: '日程や参加についてのコメントを自由にご記入ください（文字数制限なし）',
      'aria-label': '日程についてのコメント',
      onInput: (evt) => {
        draftDateComment = evt.target.value;
      },
    });
    commentTextarea.value = draftDateComment;

    nodes.push(
      el(
        'section',
        { className: 'flat-band is-tinted' },
        el(
          'h2',
          { className: 'step-heading' },
          el('span', { className: 'step-num', text: '3' }),
          'コメント',
        ),
        commentTextarea,
      ),
    );

    tabBodyWrap.replaceChildren(...nodes);
  }

  function renderWishTabBody() {
    const selectedParticipant = getSelectedParticipant();
    const canEdit = isNewMode || Boolean(selectedParticipant);
    renderWishTab(
      tabBodyWrap,
      {
        event: eventData,
        participantId: selectedParticipant ? selectedParticipant.id : null,
        canEdit,
        draftAnswers: draftChoiceAnswers,
        draftComment: draftWishComment,
        saving,
        errorMessage: wishErrorMessage,
        successMessage: wishSuccessMessage,
      },
      {
        onChangeAnswer: (choiceId, nextStatus, nextComment) => {
          draftChoiceAnswers.set(choiceId, {
            status: nextStatus,
            comment: nextComment,
          });
        },
        onChangeComment: (nextComment) => {
          draftWishComment = nextComment;
        },
      },
    );
  }

  function renderTabBody() {
    if (activeTab === 'wish') {
      renderWishTabBody();
    } else {
      renderDateTabBody();
    }
  }

  // --- 6. 保存処理（日程回答 / 希望回答） ---
  function buildDateAnswersPayload() {
    const payload = [];
    for (const item of eventData.dates || []) {
      const val = draftDateAnswers.get(item.date) || { status: null, comment: '' };
      const trimmedComment = (val.comment || '').trim();
      if (val.status !== null || trimmedComment !== '') {
        payload.push({
          date: item.date,
          status: val.status,
          comment: trimmedComment,
        });
      }
    }
    return payload;
  }

  function buildChoiceAnswersPayload() {
    const payload = [];
    for (const choice of eventData.choices || []) {
      const val = draftChoiceAnswers.get(choice.id) || { status: null, comment: '' };
      const trimmedComment = (val.comment || '').trim();
      if (val.status !== null || trimmedComment !== '') {
        payload.push({
          choiceId: choice.id,
          status: val.status,
          comment: trimmedComment,
        });
      }
    }
    return payload;
  }

  async function handleSaveDateAnswers() {
    if (saving) return;
    dateErrorMessage = '';
    dateSuccessMessage = '';

    const selectedParticipant = getSelectedParticipant();
    if (!isNewMode && !selectedParticipant) {
      dateErrorMessage =
        '先に上のお名前一覧から選ぶか、「＋ 新しいお名前として回答」を押してください。';
      renderDateTabBody();
      return;
    }

    const trimmedName = newParticipantName.trim();
    if (isNewMode) {
      if (!trimmedName) {
        dateErrorMessage = 'お名前を入力してください。';
        renderDateTabBody();
        return;
      }
      if (trimmedName.length > MAX_NAME_LENGTH) {
        dateErrorMessage = `お名前は${MAX_NAME_LENGTH}字以内で入力してください。`;
        renderDateTabBody();
        return;
      }
    }

    const answersPayload = buildDateAnswersPayload();

    saving = true;
    renderParticipantBand();
    renderActionBand();
    renderDateTabBody();

    try {
      let updatedEvent;
      let targetParticipantId;

      if (isNewMode) {
        try {
          const created = await api.createParticipant(eventData.id, {
            name: trimmedName,
            answers: answersPayload,
            dateComment: draftDateComment,
          });
          targetParticipantId = created?.participantId;
          updatedEvent = created?.event || (await api.getEvent(eventData.id));
        } catch (err) {
          if (err?.status === 409 && err?.code === 'NAME_EXISTS' && err?.participantId) {
            const shouldShowExisting = await showConfirmModal({
              title: '登録済みのお名前です',
              message: '登録済みです。その回答を表示しますか？',
              detail: '既存の回答は上書きされません。表示してから必要に応じて修正・保存できます。',
              confirmText: '回答を表示',
              cancelText: 'キャンセル',
              danger: false,
            });
            if (!shouldShowExisting) return;
            eventData = await api.getEvent(eventData.id);
            loadParticipantState(err.participantId, { newMode: false });
            dateSuccessMessage = '登録済みの回答を表示しました。';
            return;
          }
          throw err;
        }
      } else {
        targetParticipantId = selectedParticipant.id;
        updatedEvent = await api.updateParticipantAnswers(
          eventData.id,
          targetParticipantId,
          answersPayload,
          draftDateComment,
        );
      }

      eventData = updatedEvent;
      loadParticipantState(targetParticipantId, { newMode: false });
      dateSuccessMessage = '回答を保存しました。';
      mountOrganizerMenu();
    } catch (err) {
      dateErrorMessage =
        err?.message || '回答の保存に失敗しました。時間をおいて再度お試しください。';
    } finally {
      saving = false;
      renderAllSections();
    }
  }

  async function handleSaveWishAnswers() {
    if (saving) return;
    wishErrorMessage = '';
    wishSuccessMessage = '';

    const selectedParticipant = getSelectedParticipant();
    if (!isNewMode && !selectedParticipant) {
      wishErrorMessage =
        '先に上のお名前一覧から選ぶか、「＋ 新しいお名前として回答」を押してください。';
      renderWishTabBody();
      return;
    }

    const trimmedName = newParticipantName.trim();
    if (isNewMode) {
      if (!trimmedName) {
        wishErrorMessage = 'お名前を入力してください。';
        renderWishTabBody();
        return;
      }
      if (trimmedName.length > MAX_NAME_LENGTH) {
        wishErrorMessage = `お名前は${MAX_NAME_LENGTH}字以内で入力してください。`;
        renderWishTabBody();
        return;
      }
    }

    const choicePayload = buildChoiceAnswersPayload();

    saving = true;
    renderParticipantBand();
    renderActionBand();
    renderWishTabBody();

    try {
      let updatedEvent;
      let targetParticipantId;

      if (isNewMode) {
        try {
          const created = await api.createParticipant(eventData.id, {
            name: trimmedName,
            answers: [],
            choiceAnswers: choicePayload,
            wishComment: draftWishComment,
          });
          targetParticipantId = created?.participantId;
          updatedEvent = created?.event || (await api.getEvent(eventData.id));
        } catch (err) {
          if (err?.status === 409 && err?.code === 'NAME_EXISTS' && err?.participantId) {
            const shouldShowExisting = await showConfirmModal({
              title: '登録済みのお名前です',
              message: '登録済みです。その回答を表示しますか？',
              detail: '既存の回答は上書きされません。表示してから必要に応じて修正・保存できます。',
              confirmText: '回答を表示',
              cancelText: 'キャンセル',
              danger: false,
            });
            if (!shouldShowExisting) return;
            eventData = await api.getEvent(eventData.id);
            loadParticipantState(err.participantId, { newMode: false });
            wishSuccessMessage = '登録済みの回答を表示しました。';
            return;
          }
          throw err;
        }
      } else {
        targetParticipantId = selectedParticipant.id;
        updatedEvent = await api.updateParticipantChoices(
          eventData.id,
          targetParticipantId,
          choicePayload,
          draftWishComment,
        );
      }

      eventData = updatedEvent;
      loadParticipantState(targetParticipantId, { newMode: false });
      wishSuccessMessage = '希望を保存しました。';
      mountOrganizerMenu();
    } catch (err) {
      wishErrorMessage =
        err?.message || '希望の保存に失敗しました。時間をおいて再度お試しください。';
    } finally {
      saving = false;
      renderAllSections();
    }
  }

  // --- 7. 幹事メニュー枠 ---
  function mountOrganizerMenu() {
    organizerContainer.replaceChildren();
    if (typeof ctx?.renderOrganizerMenu !== 'function') {
      return;
    }
    ctx.renderOrganizerMenu(organizerContainer, eventData, {
      onEventUpdated: (nextEvent) => {
        if (!nextEvent || typeof nextEvent !== 'object') return;
        eventData = nextEvent;
        if ((eventData.choices?.length || 0) === 0 && activeTab === 'wish') {
          activeTab = 'event';
          syncTabUrl(eventData.id, activeTab);
        }
        const stillExists =
          selectedParticipantId &&
          (eventData.participants || []).some((p) => p.id === selectedParticipantId);
        if (stillExists) {
          loadParticipantState(selectedParticipantId, { newMode: false });
        } else {
          loadParticipantState(null, {
            newMode: (eventData.participants?.length || 0) === 0,
          });
        }
        renderAllSections();
      },
      onEventDeleted: () => {
        executeNavigate(ctx, getTopUrl());
      },
      navigate: (url) => safeNavigate(url),
    });
  }

  function renderAllSections() {
    renderTopTabs();
    renderHeaderBand();
    renderParticipantBand();
    renderActionBand();
    renderTabBody();
  }

  renderAllSections();
  mountOrganizerMenu();
}
