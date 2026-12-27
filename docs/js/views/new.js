// ITuDoco ページ作成画面（範囲一括選択＋カレンダー個別選択・次回引き継ぎ対応）
// 公開 Seam: renderNewView(root, route, ctx)

import { api, getPasscode, setPasscode, clearPasscode } from '../api.js';
import { el, renderMonthCalendar, copyToClipboard, showLineShareModal } from '../ui.js';
import { formatDateJa, expandDateRange } from '../date.js';
import { lineShareUrl, lineShareText } from '../logic.js';

const PASSCODE_PATTERN = /^\d{4}$/;
const MAX_TITLE_LENGTH = 60;
const MAX_DATE_MEMO_LENGTH = 30;
const MAX_CANDIDATE_DATES = 60;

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
 * 共有用のイベントURL（?id=<ID> のみ）を組み立てる
 * @param {string} eventId
 * @returns {string}
 */
function buildEventShareUrl(eventId) {
  const base =
    typeof window !== 'undefined' && window.location
      ? `${window.location.origin}${window.location.pathname}`
      : '';
  return `${base}?id=${encodeURIComponent(eventId)}`;
}

/**
 * YYYY-MM-DD から { year, month } を取り出す
 * @param {string} ymd
 * @returns {{ year: number, month: number } | null}
 */
function extractYearMonth(ymd) {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(ymd || ''));
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) };
}

/**
 * ページ作成画面を描画する
 * @param {HTMLElement} root
 * @param {{ name?: string, from?: string | null }} route
 * @param {{ navigate?: (url: string) => void, setHeaderSubtitle?: (text: string) => void }} [ctx]
 */
export async function renderNewView(root, route = {}, ctx = {}) {
  if (typeof ctx?.setHeaderSubtitle === 'function') {
    ctx.setHeaderSubtitle('ページ作成');
  }

  const fromEventId = route?.from ? String(route.from).trim() : '';
  let effectivePrevEventId = fromEventId || null;

  /** @type {string | null} */
  let verifiedRole = null;
  let verifyingPasscode = false;
  let submitting = false;

  /** @type {Map<string, string>} 選択済み候補日（YYYY-MM-DD -> 日別メモ） */
  const selectedDatesMap = new Map();

  // --- ヘッダーカード ---
  const backBtn = el('button', {
    type: 'button',
    className: 'btn-secondary',
    style: { width: 'auto', minHeight: '44px', padding: '6px 12px', marginBottom: '10px' },
    text: '← トップへ戻る',
    onClick: () => navigateTo(ctx, getTopUrl()),
  });

  const headerCard = el(
    'section',
    { className: 'section-card' },
    backBtn,
    el('h1', {
      className: 'section-title',
      style: { fontSize: '20px', marginBottom: '4px' },
      text: fromEventId ? '次回のページを作る' : '新しいページを作る',
    }),
    el('p', {
      style: { margin: '0', color: 'var(--text-secondary)', fontSize: '15px' },
      text: 'イベント名と候補日を設定して、日程調整ページを作成します。',
    }),
  );

  // --- 前回イベント引き継ぎ案内領域 ---
  const prevNoticeBox = el('div', { style: { display: 'none' } });

  // --- 幹事合言葉カード ---
  const authStatusBox = el('div');
  const authErrorBox = el('div', {
    className: 'error-banner',
    role: 'alert',
    style: { margin: '10px 0 0', display: 'none' },
  });

  function showAuthError(msg) {
    if (!msg) {
      authErrorBox.textContent = '';
      authErrorBox.style.display = 'none';
      return;
    }
    authErrorBox.textContent = msg;
    authErrorBox.style.display = 'block';
  }

  const passcodeInput = el('input', {
    id: 'new-passcode-input',
    type: 'password',
    inputmode: 'numeric',
    maxlength: '4',
    autocomplete: 'off',
    placeholder: '幹事の合言葉（数字4桁）',
    className: 'text-input',
    'aria-label': '幹事の合言葉（数字4桁）',
  });

  const verifyBtn = el('button', {
    type: 'button',
    className: 'btn-secondary',
    style: { marginTop: '8px' },
    text: '合言葉を確認する',
    onClick: () => verifyPasscode(passcodeInput.value),
  });

  const passcodeFormWrap = el(
    'div',
    {},
    el('p', {
      style: { margin: '0 0 8px', color: 'var(--text-secondary)', fontSize: '15px' },
      text: 'ページを作成するには、幹事またはマスターの合言葉（数字4桁）が必要です。',
    }),
    el('label', {
      for: 'new-passcode-input',
      style: { display: 'block', fontWeight: '700', marginBottom: '6px' },
      text: '合言葉（数字4桁）',
    }),
    passcodeInput,
    verifyBtn,
  );

  const authCard = el(
    'section',
    { className: 'section-card' },
    el('h2', { className: 'section-title', text: '1. 幹事の合言葉' }),
    authStatusBox,
    passcodeFormWrap,
    authErrorBox,
  );

  function renderAuthSection() {
    authStatusBox.replaceChildren();
    if (verifiedRole) {
      const label = verifiedRole === 'master' ? 'マスター' : '幹事';
      const banner = el('div', {
        className: 'decided-banner',
        style: { marginTop: '0', marginBottom: '8px' },
        text: `${label}の合言葉を確認済みです。`,
      });
      const changeBtn = el('button', {
        type: 'button',
        className: 'btn-secondary',
        style: { borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' },
        text: '合言葉を変更する',
        onClick: () => {
          clearPasscode();
          verifiedRole = null;
          passcodeInput.value = '';
          showAuthError('');
          renderAuthSection();
        },
      });
      authStatusBox.append(banner, changeBtn);
      passcodeFormWrap.style.display = 'none';
    } else {
      passcodeFormWrap.style.display = 'block';
    }
  }

  async function verifyPasscode(rawCode, options = {}) {
    if (verifyingPasscode) return false;
    const code = String(rawCode ?? '').trim();
    if (!PASSCODE_PATTERN.test(code)) {
      if (!options.silent) {
        showAuthError('合言葉は数字4桁で入力してください。');
      }
      return false;
    }

    verifyingPasscode = true;
    showAuthError('');
    verifyBtn.disabled = true;
    verifyBtn.textContent = '確認中...';

    try {
      const res = await api.auth(code);
      setPasscode(code);
      verifiedRole = res?.role === 'master' ? 'master' : 'organizer';
      passcodeInput.value = '';
      renderAuthSection();
      return true;
    } catch (err) {
      if (options.silent && err?.status === 401) {
        clearPasscode();
        verifiedRole = null;
        renderAuthSection();
      } else {
        showAuthError(err?.message || '合言葉の確認に失敗しました。');
      }
      return false;
    } finally {
      verifyingPasscode = false;
      verifyBtn.disabled = false;
      verifyBtn.textContent = '合言葉を確認する';
    }
  }

  // --- イベント名カード ---
  const titleCounter = el('div', {
    style: { fontSize: '13px', color: 'var(--text-muted)', textAlign: 'right', marginTop: '4px' },
    text: `0 / ${MAX_TITLE_LENGTH}字`,
  });

  const titleInput = el('textarea', {
    id: 'new-event-title',
    rows: '2',
    maxlength: String(MAX_TITLE_LENGTH),
    placeholder: '例: 5月のハイキング日程調整（改行もできます）',
    className: 'text-area',
    style: { minHeight: '72px' },
    onInput: () => {
      const len = [...titleInput.value.trim()].length;
      titleCounter.textContent = `${len} / ${MAX_TITLE_LENGTH}字`;
    },
  });

  const titleCard = el(
    'section',
    { className: 'section-card' },
    el('h2', { className: 'section-title', text: '2. イベント名' }),
    el('label', {
      for: 'new-event-title',
      style: { display: 'block', fontWeight: '700', marginBottom: '6px' },
      text: `イベント名（必須・${MAX_TITLE_LENGTH}字以内）`,
    }),
    titleInput,
    titleCounter,
  );

  // --- 候補日選択カード（ADR-007: 期間一括追加 ＋ カレンダー個別選択） ---
  const rangeStartInput = el('input', {
    id: 'range-start-date',
    type: 'date',
    className: 'text-input',
    'aria-label': '開始日',
  });

  const rangeEndInput = el('input', {
    id: 'range-end-date',
    type: 'date',
    className: 'text-input',
    'aria-label': '終了日',
  });

  const rangeFeedbackBox = el('div', { style: { display: 'none', marginTop: '8px' } });

  function showRangeFeedback(message, isError = false) {
    if (!message) {
      rangeFeedbackBox.textContent = '';
      rangeFeedbackBox.style.display = 'none';
      rangeFeedbackBox.className = '';
      return;
    }
    rangeFeedbackBox.className = isError ? 'error-banner' : 'decided-banner';
    rangeFeedbackBox.style.margin = '8px 0 0';
    rangeFeedbackBox.style.display = 'block';
    rangeFeedbackBox.textContent = message;
  }

  const addRangeBtn = el('button', {
    type: 'button',
    className: 'btn-secondary',
    style: { marginTop: '8px' },
    text: 'この期間を追加',
    onClick: () => {
      const startYmd = rangeStartInput.value;
      const endYmd = rangeEndInput.value;
      if (!startYmd || !endYmd) {
        showRangeFeedback('開始日と終了日の両方を指定してください。', true);
        return;
      }

      const expanded = expandDateRange(startYmd, endYmd, MAX_CANDIDATE_DATES);
      if (!expanded.ok) {
        showRangeFeedback(expanded.message, true);
        return;
      }

      const mergedSet = new Set([...selectedDatesMap.keys(), ...expanded.dates]);
      if (mergedSet.size > MAX_CANDIDATE_DATES) {
        showRangeFeedback(
          `候補日は合計${MAX_CANDIDATE_DATES}日までです（現在${selectedDatesMap.size}日選択中、追加後の合計が${mergedSet.size}日になります）。`,
          true,
        );
        return;
      }

      let newlyAddedCount = 0;
      for (const ymd of expanded.dates) {
        if (!selectedDatesMap.has(ymd)) {
          selectedDatesMap.set(ymd, '');
          newlyAddedCount += 1;
        }
      }

      const ym = extractYearMonth(startYmd);
      calendarEl.update({
        selectedDates: [...selectedDatesMap.keys()],
        ...(ym ? { year: ym.year, month: ym.month } : {}),
      });
      renderSelectedDatesList();

      if (newlyAddedCount > 0) {
        showRangeFeedback(
          `${newlyAddedCount}日を候補日に追加しました（合計 ${selectedDatesMap.size}日）。`,
          false,
        );
      } else {
        showRangeFeedback('指定した期間の日付はすべて選択済みです。', false);
      }
    },
  });

  const rangeSection = el(
    'div',
    {
      style: {
        paddingBottom: '14px',
        marginBottom: '14px',
        borderBottom: '1px solid var(--border-color)',
      },
    },
    el('h3', {
      style: { margin: '0 0 8px', fontSize: '15px', fontWeight: '700' },
      text: '期間でまとめて追加',
    }),
    el(
      'div',
      { style: { display: 'grid', gap: '8px' } },
      el(
        'div',
        {},
        el('label', {
          for: 'range-start-date',
          style: { display: 'block', fontSize: '14px', marginBottom: '4px', color: 'var(--text-secondary)' },
          text: '開始日',
        }),
        rangeStartInput,
      ),
      el(
        'div',
        {},
        el('label', {
          for: 'range-end-date',
          style: { display: 'block', fontSize: '14px', marginBottom: '4px', color: 'var(--text-secondary)' },
          text: '終了日',
        }),
        rangeEndInput,
      ),
    ),
    addRangeBtn,
    rangeFeedbackBox,
  );

  // 月カレンダー（個別タップで追加・解除）
  const calendarEl = renderMonthCalendar({
    mode: 'select',
    selectedDates: [],
    onSelectDate: (ymd, nextSelected) => {
      showRangeFeedback('');
      if (nextSelected) {
        if (selectedDatesMap.size >= MAX_CANDIDATE_DATES) {
          showRangeFeedback(`候補日は最大${MAX_CANDIDATE_DATES}日までです。`, true);
          // カレンダー側の選択状態を元に戻す
          calendarEl.update({ selectedDates: [...selectedDatesMap.keys()] });
          return;
        }
        if (!selectedDatesMap.has(ymd)) {
          selectedDatesMap.set(ymd, '');
        }
      } else {
        selectedDatesMap.delete(ymd);
      }
      renderSelectedDatesList();
    },
  });

  const calendarSection = el(
    'div',
    {},
    el('h3', {
      style: { margin: '0 0 8px', fontSize: '15px', fontWeight: '700' },
      text: 'カレンダーから個別に選ぶ',
    }),
    el('p', {
      style: { margin: '0 0 8px', fontSize: '14px', color: 'var(--text-secondary)' },
      text: '日付をタップすると追加・解除できます。期間追加した日も個別に外せます。',
    }),
    calendarEl,
  );

  const datePickerCard = el(
    'section',
    { className: 'section-card' },
    el('h2', { className: 'section-title', text: '3. 候補日を選ぶ' }),
    rangeSection,
    calendarSection,
  );

  // --- 選択済み候補日一覧カード ---
  const selectedCountText = el('span', {
    style: { fontSize: '14px', color: 'var(--text-secondary)', fontWeight: '600' },
    text: `現在 0 日 / 上限 ${MAX_CANDIDATE_DATES} 日`,
  });

  const clearAllDatesBtn = el('button', {
    type: 'button',
    className: 'btn-secondary',
    style: {
      width: 'auto',
      minHeight: '44px',
      padding: '4px 10px',
      fontSize: '14px',
      borderColor: 'var(--border-strong)',
      color: 'var(--text-secondary)',
      display: 'none',
    },
    text: 'すべて解除',
    onClick: () => {
      selectedDatesMap.clear();
      calendarEl.update({ selectedDates: [] });
      showRangeFeedback('');
      renderSelectedDatesList();
    },
  });

  const selectedListContainer = el('div', {
    style: { display: 'grid', gap: '10px', marginTop: '10px' },
  });

  function renderSelectedDatesList() {
    const sorted = [...selectedDatesMap.keys()].sort();
    selectedCountText.textContent = `現在 ${sorted.length} 日 / 上限 ${MAX_CANDIDATE_DATES} 日`;
    clearAllDatesBtn.style.display = sorted.length > 0 ? 'inline-block' : 'none';
    selectedListContainer.replaceChildren();

    if (sorted.length === 0) {
      selectedListContainer.append(
        el('p', {
          style: { margin: '0', color: 'var(--text-muted)', fontSize: '15px' },
          text: 'まだ候補日が選ばれていません。上の期間指定またはカレンダーから選んでください。',
        }),
      );
      return;
    }

    for (const ymd of sorted) {
      const formatted = formatDateJa(ymd, { includeYear: true });
      const currentMemo = selectedDatesMap.get(ymd) || '';

      const removeBtn = el('button', {
        type: 'button',
        className: 'btn-secondary',
        style: {
          width: 'auto',
          minHeight: '44px',
          padding: '4px 12px',
          fontSize: '14px',
          borderColor: 'var(--danger-border)',
          color: 'var(--danger-fg)',
        },
        'aria-label': `${formatted}を候補日から解除`,
        text: '解除',
        onClick: () => {
          selectedDatesMap.delete(ymd);
          calendarEl.update({ selectedDates: [...selectedDatesMap.keys()] });
          renderSelectedDatesList();
        },
      });

      const memoInput = el('input', {
        type: 'text',
        className: 'text-input',
        maxlength: String(MAX_DATE_MEMO_LENGTH),
        value: currentMemo,
        placeholder: `メモ（任意・${MAX_DATE_MEMO_LENGTH}字以内 例: 夜、雨天順延）`,
        'aria-label': `${formatted}のメモ`,
        onInput: (evt) => {
          selectedDatesMap.set(ymd, evt.target.value);
        },
      });

      const row = el(
        'div',
        {
          style: {
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-sm)',
            padding: '10px',
            background: 'var(--bg-subtle)',
            display: 'grid',
            gap: '8px',
          },
        },
        el(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
            },
          },
          el('strong', { text: formatted }),
          removeBtn,
        ),
        memoInput,
      );

      selectedListContainer.append(row);
    }
  }

  const selectedListCard = el(
    'section',
    { className: 'section-card' },
    el('h2', { className: 'section-title', text: '4. 選択済みの候補日・メモ' }),
    el(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '8px',
        },
      },
      selectedCountText,
      clearAllDatesBtn,
    ),
    selectedListContainer,
  );

  // --- 送信エラー＆作成ボタンカード ---
  const submitErrorBox = el('div', {
    className: 'error-banner',
    role: 'alert',
    style: { margin: '0 0 10px', display: 'none' },
  });

  function showSubmitError(msg) {
    if (!msg) {
      submitErrorBox.textContent = '';
      submitErrorBox.style.display = 'none';
      return;
    }
    submitErrorBox.textContent = msg;
    submitErrorBox.style.display = 'block';
  }

  const createBtn = el('button', {
    type: 'button',
    className: 'btn-primary',
    text: 'ページを作成する',
    onClick: handleCreateEvent,
  });

  const submitCard = el(
    'section',
    { className: 'section-card' },
    submitErrorBox,
    createBtn,
  );

  /**
   * 作成完了画面を描画する
   * @param {string} eventId
   * @param {string} eventTitle
   */
  function renderCreatedView(eventId, eventTitle) {
    const shareUrl = buildEventShareUrl(eventId);
    const shareText = lineShareText(eventTitle, shareUrl, { tab: 'event', view: 'answer' });
    const shareHref = lineShareUrl(eventTitle, shareUrl, { tab: 'event', view: 'answer' });

    const copyStatus = el('div', {
      style: { marginTop: '8px', fontSize: '14px', color: 'var(--accent-primary)', fontWeight: '700' },
    });
    const copyFallback = el('div', { style: { marginTop: '8px' } });

    const urlDisplayInput = el('input', {
      type: 'text',
      className: 'text-input',
      value: shareUrl,
      readOnly: true,
      'aria-label': '作成されたページのURL',
      onClick: () => urlDisplayInput.select(),
    });

    const lineLinkBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      text: 'LINEで送る',
      onClick: () => {
        showLineShareModal({
          text: shareText,
          shareHref,
        });
      },
    });

    const copyBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'URLをコピー',
      onClick: async () => {
        copyStatus.textContent = '';
        copyFallback.replaceChildren();
        const res = await copyToClipboard(shareUrl, { fallbackContainer: copyFallback });
        if (res.ok) {
          copyStatus.textContent = 'URLをコピーしました。';
        }
      },
    });

    const openPageBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'このページを開く',
      onClick: () => navigateTo(ctx, `?id=${encodeURIComponent(eventId)}`),
    });

    const toTopBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' },
      text: 'トップへ戻る',
      onClick: () => navigateTo(ctx, getTopUrl()),
    });

    const doneCard = el(
      'section',
      { className: 'section-card' },
      el('div', {
        className: 'decided-banner',
        style: { marginTop: '0', marginBottom: '12px', fontWeight: '700' },
        text: 'ページを作成しました！',
      }),
      el('h1', {
        className: 'section-title',
        style: { fontSize: '20px', marginBottom: '10px', whiteSpace: 'pre-wrap' },
        text: eventTitle,
      }),
      el('p', {
        style: { margin: '0 0 6px', fontSize: '14px', color: 'var(--text-secondary)' },
        text: '以下のURLを参加者に共有してください。',
      }),
      el('p', {
        style: { margin: '0 0 10px', fontSize: '13px', color: 'var(--text-muted)' },
        text: '※ お店やルートなどの選択ページ（希望タブ）を追加したい場合は、作成したページ下部の「幹事メニュー」から選択肢を登録できます。',
      }),
      urlDisplayInput,
      el(
        'div',
        { style: { display: 'grid', gap: '8px', marginTop: '12px' } },
        lineLinkBtn,
        copyBtn,
        openPageBtn,
        toTopBtn,
      ),
      copyStatus,
      copyFallback,
    );

    root.replaceChildren(doneCard);
  }

  /**
   * ページ作成APIを実行する
   */
  async function handleCreateEvent() {
    if (submitting) return;
    showSubmitError('');

    const activePasscode = verifiedRole ? getPasscode() : passcodeInput.value.trim();
    if (!PASSCODE_PATTERN.test(activePasscode)) {
      showSubmitError('幹事の合言葉（数字4桁）を入力してください。');
      passcodeInput.focus();
      return;
    }

    const trimmedTitle = titleInput.value.trim();
    if (!trimmedTitle) {
      showSubmitError('イベント名を入力してください。');
      titleInput.focus();
      return;
    }
    if (trimmedTitle.length > MAX_TITLE_LENGTH) {
      showSubmitError(`イベント名は${MAX_TITLE_LENGTH}字以内で入力してください。`);
      titleInput.focus();
      return;
    }

    const sortedDates = [...selectedDatesMap.keys()].sort();
    if (sortedDates.length === 0) {
      showSubmitError('候補日を1日以上選んでください。');
      return;
    }
    if (sortedDates.length > MAX_CANDIDATE_DATES) {
      showSubmitError(`候補日は最大${MAX_CANDIDATE_DATES}日までです。`);
      return;
    }

    const datesPayload = [];
    for (const date of sortedDates) {
      const memo = (selectedDatesMap.get(date) || '').trim();
      if (memo.length > MAX_DATE_MEMO_LENGTH) {
        showSubmitError(
          `${formatDateJa(date)}のメモは${MAX_DATE_MEMO_LENGTH}字以内で入力してください。`,
        );
        return;
      }
      datesPayload.push({ date, memo });
    }

    const payload = {
      title: trimmedTitle,
      dates: datesPayload,
    };
    if (effectivePrevEventId) {
      payload.prevEventId = effectivePrevEventId;
    }

    submitting = true;
    createBtn.disabled = true;
    createBtn.textContent = '作成中...';

    try {
      const res = await api.createEvent(payload, activePasscode);
      setPasscode(activePasscode);
      const createdId = res?.id || res?.event?.id;
      if (!createdId) {
        throw new Error('作成結果のイベントIDを取得できませんでした。');
      }
      renderCreatedView(createdId, trimmedTitle);
    } catch (err) {
      showSubmitError(err?.message || 'ページの作成に失敗しました。時間をおいて再度お試しください。');
    } finally {
      submitting = false;
      createBtn.disabled = false;
      createBtn.textContent = 'ページを作成する';
    }
  }

  // --- 初期描画 ---
  renderAuthSection();
  renderSelectedDatesList();
  root.replaceChildren(
    headerCard,
    prevNoticeBox,
    authCard,
    titleCard,
    datePickerCard,
    selectedListCard,
    submitCard,
  );

  // 並列で保存済み合言葉の確認と、前回イベント情報（?from=）の取得を行う
  const tasks = [];

  const savedPasscode = getPasscode();
  if (savedPasscode && PASSCODE_PATTERN.test(savedPasscode)) {
    tasks.push(verifyPasscode(savedPasscode, { silent: true }));
  }

  if (fromEventId) {
    tasks.push(
      (async () => {
        try {
          const prevData = await api.getEvent(fromEventId);
          const prevTitle = prevData?.event?.title ?? prevData?.title ?? '';
          const participantCount = Array.isArray(prevData?.participants)
            ? prevData.participants.length
            : 0;
          prevNoticeBox.className = 'section-card';
          prevNoticeBox.style.display = 'block';
          const bannerChildren = [
            el('div', {
              style: { fontWeight: '700' },
              text: `前回の参加者を引き継ぎます（${participantCount}名）`,
            }),
          ];
          if (prevTitle) {
            bannerChildren.push(
              el('div', {
                style: { marginTop: '4px', fontSize: '14px' },
                text: `前回イベント：${prevTitle}`,
              }),
            );
          }
          prevNoticeBox.replaceChildren(
            el('div', { className: 'decided-banner', style: { marginTop: '0' } }, bannerChildren),
          );
        } catch (err) {
          if (err?.status === 404) {
            effectivePrevEventId = null;
          }
          prevNoticeBox.className = 'section-card';
          prevNoticeBox.style.display = 'block';
          prevNoticeBox.replaceChildren(
            el('p', {
              style: { margin: '0', fontSize: '14px', color: 'var(--text-secondary)' },
              text: '前回イベントの情報を取得できませんでしたが、このまま新規作成を続行できます。',
            }),
          );
        }
      })(),
    );
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}
