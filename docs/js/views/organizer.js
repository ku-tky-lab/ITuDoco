// ITuDoco 幹事メニュー（候補日範囲追加・決定日・希望タブ選択肢・参加者・ページ削除管理）
// 公開 Seam: renderOrganizerMenu(container, eventData, callbacks = {})
// 設計書 §5.4・§8・§10A、ADR-005・ADR-007 準拠

import { api, getPasscode, setPasscode, clearPasscode } from '../api.js';
import { el, showConfirmModal, renderMonthCalendar } from '../ui.js';
import { formatDateJa, expandDateRange } from '../date.js';

const PASSCODE_PATTERN = /^\d{4}$/;
const MAX_TITLE_LENGTH = 60;
const MAX_RECORD_MEMO_LENGTH = 2000;
const MAX_DATE_MEMO_LENGTH = 30;
const MAX_CANDIDATE_DATES = 60;
const MAX_CHOICE_TITLE_LENGTH = 10;
const MAX_CHOICES = 20;
const MAX_CHOICE_LABEL_LENGTH = 30;
const MAX_CHOICE_MEMO_LENGTH = 50;
const MAX_CHOICE_URL_LENGTH = 500;

/**
 * サロゲートペアを考慮した文字数を返す
 * @param {string} str
 * @returns {number}
 */
function charLength(str) {
  return [...String(str ?? '')].length;
}

/**
 * http:// または https:// で始まる安全な URL（500字以内）かを検証する
 * @param {string} url
 * @returns {boolean}
 */
function isSafeHttpUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  if (charLength(url) > MAX_CHOICE_URL_LENGTH) return false;
  if (url !== url.trim()) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * YYYY-MM-DD から { year, month } を抽出する
 * @param {string} ymd
 * @returns {{ year: number, month: number } | null}
 */
function extractYearMonth(ymd) {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(ymd || ''));
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) };
}

/**
 * 指定された候補日に対する回答件数（記号またはコメントあり）を数える
 * @param {Record<string, any>} eventObj
 * @param {string} ymd
 * @returns {number}
 */
function countDateAnswers(eventObj, ymd) {
  let count = 0;
  for (const participant of eventObj?.participants || []) {
    const hit = (participant.answers || []).find(
      (ans) => ans.date === ymd && (ans.status !== null || (ans.comment && ans.comment.trim() !== '')),
    );
    if (hit) count += 1;
  }
  return count;
}

/**
 * 指定された選択肢に対する希望回答件数（記号またはコメントあり）を数える
 * @param {Record<string, any>} eventObj
 * @param {string} choiceId
 * @returns {number}
 */
function countChoiceAnswers(eventObj, choiceId) {
  let count = 0;
  for (const participant of eventObj?.participants || []) {
    const hit = (participant.choiceAnswers || []).find(
      (ans) =>
        ans.choiceId === choiceId &&
        (ans.status !== null || (ans.comment && ans.comment.trim() !== '')),
    );
    if (hit) count += 1;
  }
  return count;
}

/**
 * 指定参加者の回答件数（日程回答・希望回答）を数える
 * @param {Record<string, any>} participant
 * @returns {{ dateCount: number, choiceCount: number }}
 */
function countParticipantAnswers(participant) {
  const dateCount = (participant?.answers || []).filter(
    (ans) => ans.status !== null || (ans.comment && ans.comment.trim() !== ''),
  ).length;
  const choiceCount = (participant?.choiceAnswers || []).filter(
    (ans) => ans.status !== null || (ans.comment && ans.comment.trim() !== ''),
  ).length;
  return { dateCount, choiceCount };
}

/**
 * セクション用のフィードバックバナー表示部品を生成する
 */
function createFeedbackBanner() {
  const box = el('div', {
    role: 'status',
    style: { display: 'none', margin: '8px 0 0' },
  });

  return {
    node: box,
    clear() {
      box.textContent = '';
      box.className = '';
      box.style.display = 'none';
    },
    show(message, isError = false) {
      if (!message) {
        this.clear();
        return;
      }
      box.className = isError ? 'error-banner' : 'decided-banner';
      box.setAttribute('role', isError ? 'alert' : 'status');
      box.style.margin = '8px 0 0';
      box.style.display = 'block';
      box.textContent = message;
    },
  };
}

/**
 * 画面遷移を安全に実行する
 * @param {{ navigate?: (url: string) => void }} callbacks
 * @param {string} url
 */
function navigateTo(callbacks, url) {
  if (typeof callbacks?.navigate === 'function') {
    callbacks.navigate(url);
  } else if (typeof window !== 'undefined') {
    window.location.href = url;
  }
}

/**
 * 回答画面下部に配置する幹事メニューを描画する
 * @param {HTMLElement} container
 * @param {Record<string, any>} eventData
 * @param {{
 *   onEventUpdated?: (nextEvent: Record<string, any>) => void,
 *   onEventDeleted?: () => void,
 *   navigate?: (url: string) => void,
 * }} [callbacks]
 */
export function renderOrganizerMenu(container, eventData, callbacks = {}) {
  if (!container || !eventData) return;

  let currentEvent = eventData;
  let isOpen = false;
  let verifiedRole = null;
  let verifyingAuth = false;
  let lastSuccessMessage = '';

  // 折りたたみトグルボタン
  const toggleBtn = el('button', {
    type: 'button',
    className: 'btn-secondary',
    'aria-expanded': 'false',
    text: '幹事メニューを開く ▾',
    onClick: handleToggleMenu,
  });

  // 展開領域（認証フォーム または 幹事メニュー本体）
  const bodyHost = el('div', { style: { display: 'none', marginTop: '12px' } });

  const outerCard = el(
    'section',
    { className: 'section-card', 'aria-label': '幹事メニュー' },
    toggleBtn,
    bodyHost,
  );

  container.replaceChildren(outerCard);

  function updateToggleLabel() {
    toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    toggleBtn.textContent = isOpen ? '幹事メニューを閉じる ▴' : '幹事メニューを開く ▾';
    bodyHost.style.display = isOpen ? 'block' : 'none';
  }

  /**
   * 認証エラー（401）時に保存済み合言葉を消去し再入力画面へ戻す
   * @param {unknown} err
   * @param {{ show: (msg: string, isError?: boolean) => void }} feedback
   */
  function handleApiError(err, feedback) {
    const status = err && typeof err === 'object' ? err.status : 0;
    const message =
      err && typeof err === 'object' && typeof err.message === 'string' && err.message
        ? err.message
        : '処理に失敗しました。時間をおいて再度お試しください。';

    if (status === 401) {
      clearPasscode();
      verifiedRole = null;
      renderAuthGate(message);
      return;
    }
    feedback.show(message, true);
  }

  /**
   * 幹事メニューの開閉制御
   */
  async function handleToggleMenu() {
    if (isOpen) {
      isOpen = false;
      updateToggleLabel();
      return;
    }

    isOpen = true;
    updateToggleLabel();

    if (verifiedRole) {
      renderMenuBody();
      return;
    }

    const saved = getPasscode();
    if (saved && PASSCODE_PATTERN.test(saved)) {
      await verifySavedPasscode(saved);
    } else {
      renderAuthGate('');
    }
  }

  /**
   * sessionStorage の合言葉を自動確認する
   * @param {string} savedCode
   */
  async function verifySavedPasscode(savedCode) {
    if (verifyingAuth) return;
    verifyingAuth = true;
    bodyHost.replaceChildren(
      el('p', {
        style: { margin: '0', color: 'var(--text-secondary)', fontSize: '15px' },
        text: '合言葉を確認しています...',
      }),
    );

    try {
      const res = await api.auth(savedCode);
      verifiedRole = res?.role === 'master' ? 'master' : 'organizer';
      renderMenuBody();
    } catch (err) {
      if (err?.status === 401) {
        clearPasscode();
        renderAuthGate('保存されていた合言葉が無効でした。もう一度入力してください。');
      } else {
        renderAuthGate(err?.message || '合言葉の確認に失敗しました。');
      }
    } finally {
      verifyingAuth = false;
    }
  }

  /**
   * 幹事合言葉入力フォームを描画する
   * @param {string} initialError
   */
  function renderAuthGate(initialError = '') {
    const authFeedback = createFeedbackBanner();
    if (initialError) {
      authFeedback.show(initialError, true);
    }

    const passcodeInput = el('input', {
      id: 'organizer-passcode-input',
      type: 'password',
      inputmode: 'numeric',
      maxlength: '4',
      autocomplete: 'off',
      placeholder: '数字4桁の合言葉',
      className: 'text-input',
      'aria-label': '幹事の合言葉（数字4桁）',
    });

    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn-primary',
      style: { marginTop: '8px' },
      text: '確認して幹事メニューを開く',
    });

    const form = el(
      'form',
      {
        onSubmit: async (evt) => {
          evt.preventDefault();
          if (verifyingAuth) return;
          authFeedback.clear();

          const code = passcodeInput.value.trim();
          if (!PASSCODE_PATTERN.test(code)) {
            authFeedback.show('合言葉は数字4桁で入力してください。', true);
            passcodeInput.focus();
            return;
          }

          verifyingAuth = true;
          submitBtn.disabled = true;
          submitBtn.textContent = '確認中...';

          try {
            const res = await api.auth(code);
            setPasscode(code);
            verifiedRole = res?.role === 'master' ? 'master' : 'organizer';
            renderMenuBody();
          } catch (err) {
            authFeedback.show(err?.message || '合言葉の確認に失敗しました。', true);
          } finally {
            verifyingAuth = false;
            submitBtn.disabled = false;
            submitBtn.textContent = '確認して幹事メニューを開く';
          }
        },
      },
      el('p', {
        style: { margin: '0 0 8px', color: 'var(--text-secondary)', fontSize: '15px' },
        text: '幹事メニューを使うには、数字4桁の合言葉を入力してください。',
      }),
      el('label', {
        for: 'organizer-passcode-input',
        style: { display: 'block', fontWeight: '700', marginBottom: '6px' },
        text: '幹事の合言葉（数字4桁）',
      }),
      passcodeInput,
      submitBtn,
      authFeedback.node,
    );

    bodyHost.replaceChildren(form);
  }

  /**
   * 認証成功後の幹事メニュー本体を描画する
   */
  function renderMenuBody() {
    const roleLabel = verifiedRole === 'master' ? 'マスター' : '幹事';
    const noticeBanner = lastSuccessMessage
      ? el('div', {
          className: 'decided-banner',
          role: 'status',
          style: { marginTop: '0', marginBottom: '12px' },
          text: lastSuccessMessage,
        })
      : null;
    lastSuccessMessage = '';

    const roleBar = el(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '8px',
          paddingBottom: '10px',
          marginBottom: '12px',
          borderBottom: '1px solid var(--border-color)',
        },
      },
      el('span', {
        style: { fontSize: '14px', fontWeight: '700', color: 'var(--accent-primary)' },
        text: `${roleLabel}として認証中`,
      }),
      el('button', {
        type: 'button',
        className: 'btn-secondary',
        style: {
          width: 'auto',
          minHeight: '44px',
          padding: '4px 12px',
          fontSize: '14px',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-secondary)',
        },
        text: '合言葉を解除',
        onClick: () => {
          clearPasscode();
          verifiedRole = null;
          renderAuthGate('');
        },
      }),
    );

    const decidedSection = buildDecidedSection();
    const datesSection = buildDatesSection();
    const choicesSection = buildChoicesSection();
    const participantsSection = buildParticipantsSection();
    const dangerSection = buildNextAndDeleteSection();

    bodyHost.replaceChildren(
      roleBar,
      ...(noticeBanner ? [noticeBanner] : []),
      decidedSection,
      datesSection,
      choicesSection,
      participantsSection,
      dangerSection,
    );
  }

  /**
   * 共通のサブセクション枠を作成する
   * @param {string} heading
   * @param {...HTMLElement} children
   */
  function createSubSection(heading, ...children) {
    return el(
      'div',
      {
        style: {
          paddingBottom: '16px',
          marginBottom: '16px',
          borderBottom: '1px solid var(--border-color)',
        },
      },
      el('h3', {
        className: 'section-title',
        style: { fontSize: '16px', marginBottom: '10px' },
        text: heading,
      }),
      ...children,
    );
  }

  /**
   * 1. イベント名・決定日・開催メモ（PATCH /api/events/:id）
   */
  function buildDecidedSection() {
    const feedback = createFeedbackBanner();
    let saving = false;

    const initialTitle = currentEvent.title || '';
    const titleCounter = el('div', {
      style: { fontSize: '13px', color: 'var(--text-muted)', textAlign: 'right', marginTop: '4px', marginBottom: '10px' },
      text: `${charLength(initialTitle)} / ${MAX_TITLE_LENGTH}字`,
    });

    const titleInput = el('textarea', {
      id: 'organizer-event-title',
      rows: '2',
      className: 'text-area',
      style: { minHeight: '72px' },
      maxlength: String(MAX_TITLE_LENGTH),
      placeholder: 'イベント名を入力（必須・60字以内・改行可）',
      onInput: () => {
        titleCounter.textContent = `${charLength(titleInput.value.trim())} / ${MAX_TITLE_LENGTH}字`;
      },
    });
    titleInput.value = initialTitle;

    const selectEl = el(
      'select',
      {
        id: 'organizer-decided-date',
        className: 'text-input',
        'aria-label': '決定日',
      },
      el('option', { value: '', text: '未決定（解除）' }),
      ...(currentEvent.dates || []).map((item) => {
        const label = item.memo
          ? `${formatDateJa(item.date, { includeYear: true })}（${item.memo}）`
          : formatDateJa(item.date, { includeYear: true });
        return el('option', {
          value: item.date,
          selected: currentEvent.decidedDate === item.date,
          text: label,
        });
      }),
    );
    selectEl.value = currentEvent.decidedDate || '';

    const initialMemo = currentEvent.recordMemo || '';
    const memoCounter = el('div', {
      style: { fontSize: '13px', color: 'var(--text-muted)', textAlign: 'right', marginTop: '4px' },
      text: `${charLength(initialMemo)} / ${MAX_RECORD_MEMO_LENGTH}字`,
    });

    const memoTextarea = el('textarea', {
      id: 'organizer-record-memo',
      className: 'text-area',
      maxlength: String(MAX_RECORD_MEMO_LENGTH),
      placeholder: '集合場所・時間・持ち物などの開催案内メモ（任意・2000字以内）',
      onInput: () => {
        memoCounter.textContent = `${charLength(memoTextarea.value)} / ${MAX_RECORD_MEMO_LENGTH}字`;
      },
    });
    memoTextarea.value = initialMemo;

    const saveBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      style: { marginTop: '10px' },
      text: 'イベント名・決定日・開催メモを保存',
      onClick: async () => {
        if (saving) return;
        feedback.clear();

        const title = titleInput.value.trim();
        if (!title) {
          feedback.show('イベント名を入力してください。', true);
          titleInput.focus();
          return;
        }
        if (charLength(title) > MAX_TITLE_LENGTH) {
          feedback.show(`イベント名は${MAX_TITLE_LENGTH}字以内で入力してください。`, true);
          titleInput.focus();
          return;
        }

        const decidedDate = selectEl.value ? selectEl.value : null;
        const recordMemo = memoTextarea.value;
        if (charLength(recordMemo) > MAX_RECORD_MEMO_LENGTH) {
          feedback.show(`開催メモは${MAX_RECORD_MEMO_LENGTH}字以内で入力してください。`, true);
          memoTextarea.focus();
          return;
        }

        saving = true;
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中...';

        try {
          const nextEvent = await api.updateEvent(currentEvent.id, {
            title,
            decidedDate,
            recordMemo,
          });
          currentEvent = nextEvent;
          lastSuccessMessage = 'イベント名・決定日・開催メモを保存しました。';
          renderMenuBody();
          callbacks.onEventUpdated?.(nextEvent);
        } catch (err) {
          handleApiError(err, feedback);
        } finally {
          saving = false;
          saveBtn.disabled = false;
          saveBtn.textContent = 'イベント名・決定日・開催メモを保存';
        }
      },
    });

    return createSubSection(
      '1. イベント名・決定日・開催メモ',
      el('label', {
        for: 'organizer-event-title',
        style: { display: 'block', fontSize: '14px', fontWeight: '700', marginBottom: '4px' },
        text: 'イベント名（タイトル）',
      }),
      titleInput,
      titleCounter,
      el('label', {
        for: 'organizer-decided-date',
        style: { display: 'block', fontSize: '14px', fontWeight: '700', marginBottom: '4px' },
        text: '決定日',
      }),
      selectEl,
      el('label', {
        for: 'organizer-record-memo',
        style: {
          display: 'block',
          fontSize: '14px',
          fontWeight: '700',
          marginTop: '10px',
          marginBottom: '4px',
        },
        text: `開催メモ（${MAX_RECORD_MEMO_LENGTH}字以内）`,
      }),
      memoTextarea,
      memoCounter,
      saveBtn,
      feedback.node,
    );
  }

  /**
   * 2. 候補日の編集（PUT /api/events/:id/dates、ADR-007 範囲一括追加対応）
   */
  function buildDatesSection() {
    const rangeFeedback = createFeedbackBanner();
    const saveFeedback = createFeedbackBanner();
    let saving = false;

    /** @type {Map<string, string>} サーバー上の既存候補日（初期メモ） */
    const originalMemos = new Map();
    /** @type {Map<string, string>} 既存候補日の編集中メモ */
    const editedExistingMemos = new Map();
    for (const item of currentEvent.dates || []) {
      originalMemos.set(item.date, item.memo || '');
      editedExistingMemos.set(item.date, item.memo || '');
    }

    /** @type {Set<string>} 削除予定の既存候補日 */
    const removedDatesSet = new Set();
    /** @type {Map<string, string>} 新規追加予定の候補日（date -> memo） */
    const addedDatesMap = new Map();

    function getActiveDateList() {
      const active = [];
      for (const ymd of originalMemos.keys()) {
        if (!removedDatesSet.has(ymd)) active.push(ymd);
      }
      for (const ymd of addedDatesMap.keys()) {
        active.push(ymd);
      }
      return active.sort();
    }

    // 期間一括追加UI
    const startInput = el('input', {
      id: 'organizer-range-start',
      type: 'date',
      className: 'text-input',
      'aria-label': '追加する期間の開始日',
    });

    const endInput = el('input', {
      id: 'organizer-range-end',
      type: 'date',
      className: 'text-input',
      'aria-label': '追加する期間の終了日',
    });

    const addRangeBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { marginTop: '8px' },
      text: 'この期間を追加',
      onClick: () => {
        rangeFeedback.clear();
        saveFeedback.clear();
        const startYmd = startInput.value;
        const endYmd = endInput.value;
        if (!startYmd || !endYmd) {
          rangeFeedback.show('開始日と終了日の両方を指定してください。', true);
          return;
        }

        const expanded = expandDateRange(startYmd, endYmd, MAX_CANDIDATE_DATES);
        if (!expanded.ok) {
          rangeFeedback.show(expanded.message, true);
          return;
        }

        const activeSet = new Set(getActiveDateList());
        const mergedSet = new Set([...activeSet, ...expanded.dates]);
        if (mergedSet.size > MAX_CANDIDATE_DATES) {
          rangeFeedback.show(
            `候補日は合計${MAX_CANDIDATE_DATES}日までです（現在${activeSet.size}日、追加後の合計が${mergedSet.size}日になります）。`,
            true,
          );
          return;
        }

        let newlyAdded = 0;
        let restored = 0;
        for (const ymd of expanded.dates) {
          if (originalMemos.has(ymd)) {
            if (removedDatesSet.has(ymd)) {
              removedDatesSet.delete(ymd);
              restored += 1;
            }
          } else if (!addedDatesMap.has(ymd)) {
            addedDatesMap.set(ymd, '');
            newlyAdded += 1;
          }
        }

        const ym = extractYearMonth(startYmd);
        calendarEl.update({
          selectedDates: getActiveDateList(),
          ...(ym ? { year: ym.year, month: ym.month } : {}),
        });
        renderDateRows();

        if (newlyAdded > 0 || restored > 0) {
          const parts = [];
          if (newlyAdded > 0) parts.push(`${newlyAdded}日を追加予定`);
          if (restored > 0) parts.push(`${restored}日の削除予定を解除`);
          rangeFeedback.show(
            `${parts.join('・')}にしました（下の「候補日の変更を保存」で確定します）。`,
            false,
          );
        } else {
          rangeFeedback.show('指定した期間の日付はすべて候補日に含まれています。', false);
        }
      },
    });

    // カレンダー個別追加UI
    const calendarEl = renderMonthCalendar({
      mode: 'select',
      selectedDates: getActiveDateList(),
      onSelectDate: (ymd, nextSelected) => {
        rangeFeedback.clear();
        saveFeedback.clear();

        if (originalMemos.has(ymd)) {
          if (nextSelected) {
            // 削除予定だった既存候補日を復活
            if (removedDatesSet.has(ymd)) {
              if (getActiveDateList().length >= MAX_CANDIDATE_DATES) {
                rangeFeedback.show(`候補日は合計${MAX_CANDIDATE_DATES}日までです。`, true);
                calendarEl.update({ selectedDates: getActiveDateList() });
                return;
              }
              removedDatesSet.delete(ymd);
              renderDateRows();
            }
          } else {
            // 既存候補日の誤削除を防ぐため、リスト側の確認付き削除ボタンへ案内する
            rangeFeedback.show(
              '既存の候補日を削除する場合は、下の候補日一覧の「削除」ボタンから操作してください。',
              false,
            );
            calendarEl.update({ selectedDates: getActiveDateList() });
          }
          return;
        }

        if (nextSelected) {
          if (getActiveDateList().length >= MAX_CANDIDATE_DATES) {
            rangeFeedback.show(`候補日は合計${MAX_CANDIDATE_DATES}日までです。`, true);
            calendarEl.update({ selectedDates: getActiveDateList() });
            return;
          }
          addedDatesMap.set(ymd, '');
        } else {
          addedDatesMap.delete(ymd);
        }
        renderDateRows();
      },
    });

    const countLabel = el('p', {
      style: { margin: '12px 0 8px', fontSize: '14px', fontWeight: '700', color: 'var(--text-secondary)' },
    });

    const rowsHost = el('div', { style: { display: 'grid', gap: '8px' } });

    function renderDateRows() {
      const activeList = getActiveDateList();
      const activeCount = activeList.length;
      countLabel.textContent = `候補日一覧（有効 ${activeCount} 日 / 上限 ${MAX_CANDIDATE_DATES} 日）`;

      const allDates = [...new Set([...originalMemos.keys(), ...addedDatesMap.keys()])].sort();
      rowsHost.replaceChildren();

      for (const ymd of allDates) {
        const isExisting = originalMemos.has(ymd);
        const isRemoved = removedDatesSet.has(ymd);
        const isDecided = currentEvent.decidedDate === ymd;
        const formatted = formatDateJa(ymd, { includeYear: true });

        if (isExisting && isRemoved) {
          const restoreBtn = el('button', {
            type: 'button',
            className: 'btn-secondary',
            style: { width: 'auto', minHeight: '44px', padding: '4px 12px', fontSize: '14px' },
            text: '元に戻す',
            onClick: () => {
              if (getActiveDateList().length >= MAX_CANDIDATE_DATES) {
                saveFeedback.show(`候補日は合計${MAX_CANDIDATE_DATES}日までです。`, true);
                return;
              }
              removedDatesSet.delete(ymd);
              calendarEl.update({ selectedDates: getActiveDateList() });
              renderDateRows();
            },
          });

          rowsHost.append(
            el(
              'div',
              {
                style: {
                  border: '1px dashed var(--danger-border)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '10px',
                  background: 'var(--danger-bg)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                },
              },
              el(
                'div',
                {},
                el('strong', {
                  style: { textDecoration: 'line-through', color: 'var(--danger-fg)' },
                  text: formatted,
                }),
                el('div', {
                  style: { fontSize: '13px', color: 'var(--danger-fg)' },
                  text: '削除予定（「候補日の変更を保存」で確定）',
                }),
              ),
              restoreBtn,
            ),
          );
          continue;
        }

        const badgeText = !isExisting ? '新規追加' : isDecided ? '決定日' : '';
        const badgeEl = badgeText
          ? el('span', {
              style: {
                fontSize: '12px',
                fontWeight: '700',
                padding: '2px 8px',
                borderRadius: '999px',
                background: !isExisting ? 'var(--accent-soft)' : 'var(--mark-o-bg)',
                color: !isExisting ? 'var(--accent-primary)' : 'var(--mark-o-fg)',
              },
              text: badgeText,
            })
          : null;

        let actionBtn;
        let cannotDeleteNotice = null;

        if (!isExisting) {
          actionBtn = el('button', {
            type: 'button',
            className: 'btn-secondary',
            style: {
              width: 'auto',
              minHeight: '44px',
              padding: '4px 12px',
              fontSize: '14px',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-secondary)',
            },
            text: '取り消す',
            onClick: () => {
              addedDatesMap.delete(ymd);
              calendarEl.update({ selectedDates: getActiveDateList() });
              renderDateRows();
            },
          });
        } else {
          const isLastRemaining = activeCount <= 1;
          actionBtn = el('button', {
            type: 'button',
            className: 'btn-secondary',
            disabled: isLastRemaining,
            style: {
              width: 'auto',
              minHeight: '44px',
              padding: '4px 12px',
              fontSize: '14px',
              borderColor: 'var(--danger-border)',
              color: 'var(--danger-fg)',
            },
            'aria-label': `${formatted}を削除`,
            text: '削除',
            onClick: async () => {
              if (getActiveDateList().length <= 1) return;
              const ansCount = countDateAnswers(currentEvent, ymd);
              const detailLines = [
                ansCount > 0
                  ? `この候補日に登録されている回答（${ansCount}件）もすべて消去されます。`
                  : 'この候補日に登録済みの回答はありません。',
              ];
              if (isDecided) {
                detailLines.push('また、現在の決定日も解除されます。');
              }
              detailLines.push('「候補日の変更を保存」を押すと確定します。');

              const confirmed = await showConfirmModal({
                title: '候補日を削除',
                message: `${formatted} を削除予定にしますか？`,
                detail: detailLines.join('\n'),
                confirmText: '削除予定にする',
                cancelText: 'キャンセル',
                danger: true,
              });
              if (!confirmed) return;

              removedDatesSet.add(ymd);
              calendarEl.update({ selectedDates: getActiveDateList() });
              renderDateRows();
            },
          });

          if (isLastRemaining) {
            cannotDeleteNotice = el('div', {
              style: { fontSize: '13px', color: 'var(--text-muted)' },
              text: '※候補日は最低1日残す必要があるため削除できません。',
            });
          }
        }

        const currentMemo = isExisting
          ? editedExistingMemos.get(ymd) || ''
          : addedDatesMap.get(ymd) || '';

        const memoInput = el('input', {
          type: 'text',
          className: 'text-input',
          maxlength: String(MAX_DATE_MEMO_LENGTH),
          value: currentMemo,
          placeholder: `メモ（任意・${MAX_DATE_MEMO_LENGTH}字以内）`,
          'aria-label': `${formatted}のメモ`,
          onInput: (evt) => {
            if (isExisting) {
              editedExistingMemos.set(ymd, evt.target.value);
            } else {
              addedDatesMap.set(ymd, evt.target.value);
            }
          },
        });

        rowsHost.append(
          el(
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
                  flexWrap: 'wrap',
                  gap: '8px',
                },
              },
              el(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                el('strong', { text: formatted }),
                badgeEl,
              ),
              actionBtn,
            ),
            memoInput,
            cannotDeleteNotice,
          ),
        );
      }
    }

    renderDateRows();

    const saveDatesBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      style: { marginTop: '12px' },
      text: '候補日の変更を保存',
      onClick: async () => {
        if (saving) return;
        saveFeedback.clear();

        const activeCount = getActiveDateList().length;
        if (activeCount < 1) {
          saveFeedback.show('候補日は最低1日残してください。', true);
          return;
        }
        if (activeCount > MAX_CANDIDATE_DATES) {
          saveFeedback.show(`候補日は合計${MAX_CANDIDATE_DATES}日以内にしてください。`, true);
          return;
        }

        const add = [];
        for (const [date, rawMemo] of [...addedDatesMap.entries()].sort((a, b) =>
          a[0].localeCompare(b[0]),
        )) {
          const memo = rawMemo.trim();
          if (charLength(memo) > MAX_DATE_MEMO_LENGTH) {
            saveFeedback.show(
              `${formatDateJa(date)}のメモは${MAX_DATE_MEMO_LENGTH}字以内で入力してください。`,
              true,
            );
            return;
          }
          add.push({ date, memo });
        }

        const update = [];
        for (const [date, origMemo] of originalMemos.entries()) {
          if (removedDatesSet.has(date)) continue;
          const nextMemo = (editedExistingMemos.get(date) || '').trim();
          if (charLength(nextMemo) > MAX_DATE_MEMO_LENGTH) {
            saveFeedback.show(
              `${formatDateJa(date)}のメモは${MAX_DATE_MEMO_LENGTH}字以内で入力してください。`,
              true,
            );
            return;
          }
          if (nextMemo !== origMemo) {
            update.push({ date, memo: nextMemo });
          }
        }

        const remove = [...removedDatesSet].sort();

        if (add.length === 0 && update.length === 0 && remove.length === 0) {
          saveFeedback.show('候補日に変更はありません。', false);
          return;
        }

        saving = true;
        saveDatesBtn.disabled = true;
        saveDatesBtn.textContent = '保存中...';

        try {
          const nextEvent = await api.updateDates(currentEvent.id, { add, update, remove });
          currentEvent = nextEvent;
          lastSuccessMessage = '候補日の変更を保存しました。';
          renderMenuBody();
          callbacks.onEventUpdated?.(nextEvent);
        } catch (err) {
          handleApiError(err, saveFeedback);
        } finally {
          saving = false;
          saveDatesBtn.disabled = false;
          saveDatesBtn.textContent = '候補日の変更を保存';
        }
      },
    });

    return createSubSection(
      '2. 候補日の編集',
      el(
        'div',
        {
          style: {
            paddingBottom: '12px',
            marginBottom: '12px',
            borderBottom: '1px solid var(--border-color)',
          },
        },
        el('div', {
          style: { fontSize: '14px', fontWeight: '700', marginBottom: '6px' },
          text: '期間でまとめて追加',
        }),
        el(
          'div',
          { style: { display: 'grid', gap: '8px' } },
          el(
            'div',
            {},
            el('label', {
              for: 'organizer-range-start',
              style: { display: 'block', fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '4px' },
              text: '開始日',
            }),
            startInput,
          ),
          el(
            'div',
            {},
            el('label', {
              for: 'organizer-range-end',
              style: { display: 'block', fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '4px' },
              text: '終了日',
            }),
            endInput,
          ),
        ),
        addRangeBtn,
        rangeFeedback.node,
      ),
      el('div', {
        style: { fontSize: '14px', fontWeight: '700', marginBottom: '6px' },
        text: 'カレンダーから個別に追加',
      }),
      calendarEl,
      countLabel,
      rowsHost,
      saveDatesBtn,
      saveFeedback.node,
    );
  }

  /**
   * 3. 希望タブの設定・選択肢管理（PUT /api/events/:id/choices）
   */
  function buildChoicesSection() {
    const addFeedback = createFeedbackBanner();
    const saveFeedback = createFeedbackBanner();
    let saving = false;
    let tempSeq = 1;

    const existingChoices = (currentEvent.choices || []).map((c) => ({
      id: c.id,
      origLabel: c.label || '',
      origMemo: c.memo || '',
      origUrl: c.url || '',
      label: c.label || '',
      memo: c.memo || '',
      url: c.url || '',
      removed: false,
    }));

    /** @type {Array<{ tempId: number, label: string, memo: string, url: string }>} */
    const addedChoices = [];

    function getActiveChoiceCount() {
      return existingChoices.filter((c) => !c.removed).length + addedChoices.length;
    }

    const choiceTitleInput = el('input', {
      id: 'organizer-choice-title',
      type: 'text',
      className: 'text-input',
      maxlength: String(MAX_CHOICE_TITLE_LENGTH),
      value: currentEvent.choiceTitle || '希望',
      placeholder: '例: お店、ルート、料理（10字以内）',
    });

    const countLabel = el('p', {
      style: { margin: '12px 0 8px', fontSize: '14px', fontWeight: '700', color: 'var(--text-secondary)' },
    });

    const choicesHost = el('div', { style: { display: 'grid', gap: '10px' } });

    function renderChoiceRows() {
      const activeCount = getActiveChoiceCount();
      countLabel.textContent = `登録済みの選択肢（有効 ${activeCount} 件 / 上限 ${MAX_CHOICES} 件）`;
      choicesHost.replaceChildren();

      if (existingChoices.length === 0 && addedChoices.length === 0) {
        choicesHost.append(
          el('p', {
            style: { margin: '0', fontSize: '14px', color: 'var(--text-muted)' },
            text: '選択肢はまだありません。下のフォームから追加できます（0件のときは希望タブは表示されません）。',
          }),
        );
        return;
      }

      for (const item of existingChoices) {
        if (item.removed) {
          const restoreBtn = el('button', {
            type: 'button',
            className: 'btn-secondary',
            style: { width: 'auto', minHeight: '44px', padding: '4px 12px', fontSize: '14px' },
            text: '元に戻す',
            onClick: () => {
              if (getActiveChoiceCount() >= MAX_CHOICES) {
                saveFeedback.show(`選択肢は合計${MAX_CHOICES}件以内にしてください。`, true);
                return;
              }
              item.removed = false;
              renderChoiceRows();
            },
          });

          choicesHost.append(
            el(
              'div',
              {
                style: {
                  border: '1px dashed var(--danger-border)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '10px',
                  background: 'var(--danger-bg)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                },
              },
              el(
                'div',
                {},
                el('strong', {
                  style: { textDecoration: 'line-through', color: 'var(--danger-fg)' },
                  text: item.origLabel,
                }),
                el('div', {
                  style: { fontSize: '13px', color: 'var(--danger-fg)' },
                  text: '削除予定（「希望タブの変更を保存」で確定）',
                }),
              ),
              restoreBtn,
            ),
          );
          continue;
        }

        const labelInput = el('input', {
          type: 'text',
          className: 'text-input',
          maxlength: String(MAX_CHOICE_LABEL_LENGTH),
          value: item.label,
          placeholder: `名称（必須・${MAX_CHOICE_LABEL_LENGTH}字以内）`,
          'aria-label': '選択肢の名称',
          onInput: (evt) => {
            item.label = evt.target.value;
          },
        });

        const memoInput = el('input', {
          type: 'text',
          className: 'text-input',
          maxlength: String(MAX_CHOICE_MEMO_LENGTH),
          value: item.memo,
          placeholder: `メモ（任意・${MAX_CHOICE_MEMO_LENGTH}字以内）`,
          'aria-label': '選択肢のメモ',
          onInput: (evt) => {
            item.memo = evt.target.value;
          },
        });

        const urlInput = el('input', {
          type: 'url',
          className: 'text-input',
          maxlength: String(MAX_CHOICE_URL_LENGTH),
          value: item.url,
          placeholder: 'URL（任意・https:// または http://）',
          'aria-label': '選択肢のURL',
          onInput: (evt) => {
            item.url = evt.target.value;
          },
        });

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
          text: '削除',
          onClick: async () => {
            const ansCount = countChoiceAnswers(currentEvent, item.id);
            const detailText =
              ansCount > 0
                ? `この選択肢に登録されている希望回答（${ansCount}件）もすべて消去されます。\n「希望タブの変更を保存」を押すと確定します。`
                : 'この選択肢に登録済みの希望回答はありません。\n「希望タブの変更を保存」を押すと確定します。';

            const confirmed = await showConfirmModal({
              title: '選択肢を削除',
              message: `「${item.origLabel}」を削除予定にしますか？`,
              detail: detailText,
              confirmText: '削除予定にする',
              cancelText: 'キャンセル',
              danger: true,
            });
            if (!confirmed) return;

            item.removed = true;
            renderChoiceRows();
          },
        });

        choicesHost.append(
          el(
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
              el('strong', { style: { fontSize: '14px' }, text: item.origLabel }),
              removeBtn,
            ),
            labelInput,
            memoInput,
            urlInput,
          ),
        );
      }

      for (const added of addedChoices) {
        const labelInput = el('input', {
          type: 'text',
          className: 'text-input',
          maxlength: String(MAX_CHOICE_LABEL_LENGTH),
          value: added.label,
          placeholder: `名称（必須・${MAX_CHOICE_LABEL_LENGTH}字以内）`,
          'aria-label': '新規選択肢の名称',
          onInput: (evt) => {
            added.label = evt.target.value;
          },
        });

        const memoInput = el('input', {
          type: 'text',
          className: 'text-input',
          maxlength: String(MAX_CHOICE_MEMO_LENGTH),
          value: added.memo,
          placeholder: `メモ（任意・${MAX_CHOICE_MEMO_LENGTH}字以内）`,
          'aria-label': '新規選択肢のメモ',
          onInput: (evt) => {
            added.memo = evt.target.value;
          },
        });

        const urlInput = el('input', {
          type: 'url',
          className: 'text-input',
          maxlength: String(MAX_CHOICE_URL_LENGTH),
          value: added.url,
          placeholder: 'URL（任意・https:// または http://）',
          'aria-label': '新規選択肢のURL',
          onInput: (evt) => {
            added.url = evt.target.value;
          },
        });

        const cancelAddBtn = el('button', {
          type: 'button',
          className: 'btn-secondary',
          style: {
            width: 'auto',
            minHeight: '44px',
            padding: '4px 12px',
            fontSize: '14px',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-secondary)',
          },
          text: '取り消す',
          onClick: () => {
            const idx = addedChoices.findIndex((x) => x.tempId === added.tempId);
            if (idx >= 0) {
              addedChoices.splice(idx, 1);
              renderChoiceRows();
            }
          },
        });

        choicesHost.append(
          el(
            'div',
            {
              style: {
                border: '1px solid var(--accent-primary)',
                borderRadius: 'var(--radius-sm)',
                padding: '10px',
                background: 'var(--accent-soft)',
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
              el('span', {
                style: { fontSize: '13px', fontWeight: '700', color: 'var(--accent-primary)' },
                text: '新規追加（保存で確定）',
              }),
              cancelAddBtn,
            ),
            labelInput,
            memoInput,
            urlInput,
          ),
        );
      }
    }

    renderChoiceRows();

    // 新規選択肢追加フォーム
    const newLabelInput = el('input', {
      type: 'text',
      className: 'text-input',
      maxlength: String(MAX_CHOICE_LABEL_LENGTH),
      placeholder: `名称（必須・${MAX_CHOICE_LABEL_LENGTH}字以内）`,
      'aria-label': '追加する選択肢の名称',
    });

    const newMemoInput = el('input', {
      type: 'text',
      className: 'text-input',
      maxlength: String(MAX_CHOICE_MEMO_LENGTH),
      placeholder: `メモ（任意・${MAX_CHOICE_MEMO_LENGTH}字以内）`,
      'aria-label': '追加する選択肢のメモ',
    });

    const newUrlInput = el('input', {
      type: 'url',
      className: 'text-input',
      maxlength: String(MAX_CHOICE_URL_LENGTH),
      placeholder: 'URL（任意・https:// または http://）',
      'aria-label': '追加する選択肢のURL',
    });

    function validateChoiceDraft(labelRaw, memoRaw, urlRaw) {
      const label = String(labelRaw ?? '').trim();
      const memo = String(memoRaw ?? '').trim();
      const url = String(urlRaw ?? '').trim();

      if (!label || charLength(label) > MAX_CHOICE_LABEL_LENGTH) {
        return {
          ok: false,
          message: `選択肢の名称は1〜${MAX_CHOICE_LABEL_LENGTH}字で入力してください。`,
        };
      }
      if (charLength(memo) > MAX_CHOICE_MEMO_LENGTH) {
        return {
          ok: false,
          message: `選択肢のメモは${MAX_CHOICE_MEMO_LENGTH}字以内で入力してください。`,
        };
      }
      if (url && !isSafeHttpUrl(url)) {
        return {
          ok: false,
          message: `URLは http:// または https:// で始まる${MAX_CHOICE_URL_LENGTH}字以内の形式で入力してください。`,
        };
      }
      return { ok: true, value: { label, memo, url } };
    }

    const addChoiceBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: '選択肢をリストに追加',
      onClick: () => {
        addFeedback.clear();
        saveFeedback.clear();
        if (getActiveChoiceCount() >= MAX_CHOICES) {
          addFeedback.show(`選択肢は合計${MAX_CHOICES}件までです。`, true);
          return;
        }
        const checked = validateChoiceDraft(
          newLabelInput.value,
          newMemoInput.value,
          newUrlInput.value,
        );
        if (!checked.ok) {
          addFeedback.show(checked.message, true);
          return;
        }
        addedChoices.push({
          tempId: tempSeq++,
          ...checked.value,
        });
        newLabelInput.value = '';
        newMemoInput.value = '';
        newUrlInput.value = '';
        renderChoiceRows();
        addFeedback.show(
          `「${checked.value.label}」を追加予定にしました（下の「希望タブの変更を保存」で確定します）。`,
          false,
        );
      },
    });

    const saveChoicesBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      style: { marginTop: '12px' },
      text: '希望タブの変更を保存',
      onClick: async () => {
        if (saving) return;
        saveFeedback.clear();
        addFeedback.clear();

        const trimmedTitle = choiceTitleInput.value.trim();
        if (!trimmedTitle || charLength(trimmedTitle) > MAX_CHOICE_TITLE_LENGTH) {
          saveFeedback.show(
            `希望タブ名は1〜${MAX_CHOICE_TITLE_LENGTH}字で入力してください。`,
            true,
          );
          choiceTitleInput.focus();
          return;
        }

        // 新規フォームに入力途中の項目があれば併せて検証して取り込む
        const pendingInline =
          newLabelInput.value.trim() || newMemoInput.value.trim() || newUrlInput.value.trim();
        const addPayload = [];

        for (const added of addedChoices) {
          const checked = validateChoiceDraft(added.label, added.memo, added.url);
          if (!checked.ok) {
            saveFeedback.show(checked.message, true);
            return;
          }
          addPayload.push(checked.value);
        }

        if (pendingInline) {
          const checked = validateChoiceDraft(
            newLabelInput.value,
            newMemoInput.value,
            newUrlInput.value,
          );
          if (!checked.ok) {
            saveFeedback.show(checked.message, true);
            return;
          }
          addPayload.push(checked.value);
        }

        const updatePayload = [];
        const removePayload = [];

        for (const item of existingChoices) {
          if (item.removed) {
            removePayload.push(item.id);
            continue;
          }
          const checked = validateChoiceDraft(item.label, item.memo, item.url);
          if (!checked.ok) {
            saveFeedback.show(checked.message, true);
            return;
          }
          if (
            checked.value.label !== item.origLabel ||
            checked.value.memo !== item.origMemo ||
            checked.value.url !== item.origUrl
          ) {
            updatePayload.push({
              id: item.id,
              ...checked.value,
            });
          }
        }

        const finalCount =
          existingChoices.length - removePayload.length + addPayload.length;
        if (finalCount > MAX_CHOICES) {
          saveFeedback.show(`選択肢は合計${MAX_CHOICES}件以内にしてください。`, true);
          return;
        }

        const titleChanged = trimmedTitle !== (currentEvent.choiceTitle || '希望');
        if (
          !titleChanged &&
          addPayload.length === 0 &&
          updatePayload.length === 0 &&
          removePayload.length === 0
        ) {
          saveFeedback.show('希望タブに変更はありません。', false);
          return;
        }

        saving = true;
        saveChoicesBtn.disabled = true;
        saveChoicesBtn.textContent = '保存中...';

        try {
          const nextEvent = await api.updateChoices(currentEvent.id, {
            title: trimmedTitle,
            add: addPayload,
            update: updatePayload,
            remove: removePayload,
          });
          currentEvent = nextEvent;
          lastSuccessMessage = '希望タブの変更を保存しました。';
          renderMenuBody();
          callbacks.onEventUpdated?.(nextEvent);
        } catch (err) {
          handleApiError(err, saveFeedback);
        } finally {
          saving = false;
          saveChoicesBtn.disabled = false;
          saveChoicesBtn.textContent = '希望タブの変更を保存';
        }
      },
    });

    return createSubSection(
      '3. 希望タブの設定・選択肢管理',
      el('p', {
        style: { margin: '0 0 10px', fontSize: '13px', color: 'var(--text-secondary)', lineHeight: '1.5' },
        text: '選択肢を1件以上登録して保存すると、画面上部に「お店」などのタブが表示され、お店・料理・ルート等の選択ページが使えるようになります。',
      }),
      el('label', {
        for: 'organizer-choice-title',
        style: { display: 'block', fontSize: '14px', fontWeight: '700', marginBottom: '4px' },
        text: `タブ名（${MAX_CHOICE_TITLE_LENGTH}字以内 例: お店・ルート・料理）`,
      }),
      choiceTitleInput,
      countLabel,
      choicesHost,
      el(
        'div',
        {
          style: {
            marginTop: '12px',
            padding: '10px',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-surface)',
            display: 'grid',
            gap: '8px',
          },
        },
        el('div', {
          style: { fontSize: '14px', fontWeight: '700' },
          text: '新しい選択肢を追加',
        }),
        newLabelInput,
        newMemoInput,
        newUrlInput,
        addChoiceBtn,
        addFeedback.node,
      ),
      saveChoicesBtn,
      saveFeedback.node,
    );
  }

  /**
   * 4. 参加者の管理（DELETE /api/events/:id/participants/:pid）
   */
  function buildParticipantsSection() {
    const feedback = createFeedbackBanner();
    const listHost = el('div', { style: { display: 'grid', gap: '8px' } });
    let deletingId = null;

    const participants = currentEvent.participants || [];
    if (participants.length === 0) {
      listHost.append(
        el('p', {
          style: { margin: '0', fontSize: '14px', color: 'var(--text-muted)' },
          text: '登録済みの参加者はまだいません。',
        }),
      );
    } else {
      for (const participant of participants) {
        const delBtn = el('button', {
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
          'aria-label': `${participant.name}を削除`,
          text: '削除',
          onClick: async () => {
            if (deletingId) return;
            feedback.clear();

            const { dateCount, choiceCount } = countParticipantAnswers(participant);
            const detail = `この人の日程回答（${dateCount}件）と希望回答（${choiceCount}件）もすべて消去され、元に戻せません。`;

            const confirmed = await showConfirmModal({
              title: '参加者を削除',
              message: `「${participant.name}」さんを削除しますか？`,
              detail,
              confirmText: '削除する',
              cancelText: 'キャンセル',
              danger: true,
            });
            if (!confirmed) return;

            deletingId = participant.id;
            delBtn.disabled = true;
            delBtn.textContent = '削除中...';

            try {
              const nextEvent = await api.deleteParticipant(currentEvent.id, participant.id);
              currentEvent = nextEvent;
              lastSuccessMessage = `「${participant.name}」さんを削除しました。`;
              renderMenuBody();
              callbacks.onEventUpdated?.(nextEvent);
            } catch (err) {
              handleApiError(err, feedback);
              delBtn.disabled = false;
              delBtn.textContent = '削除';
            } finally {
              deletingId = null;
            }
          },
        });

        listHost.append(
          el(
            'div',
            {
              style: {
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-sm)',
                padding: '8px 10px',
                background: 'var(--bg-subtle)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
              },
            },
            el('span', { style: { fontWeight: '700' }, text: participant.name }),
            delBtn,
          ),
        );
      }
    }

    return createSubSection(
      `4. 参加者の管理（${participants.length}人）`,
      listHost,
      feedback.node,
    );
  }

  /**
   * 5. 次回ページの作成＆ページの削除（DELETE /api/events/:id）
   */
  function buildNextAndDeleteSection() {
    const feedback = createFeedbackBanner();
    let deleting = false;

    const nextEventBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'このメンバーで次回のページを作る',
      onClick: () => {
        navigateTo(callbacks, `?v=new&from=${encodeURIComponent(currentEvent.id)}`);
      },
    });

    const deleteEventBtn = el('button', {
      type: 'button',
      className: 'btn-danger',
      style: { marginTop: '10px' },
      text: 'このページを削除する',
      onClick: async () => {
        if (deleting) return;
        feedback.clear();

        const confirmed = await showConfirmModal({
          title: 'このページを削除',
          message: `「${currentEvent.title}」を削除しますか？`,
          detail:
            'このイベント・すべての候補日・すべての参加者と日程回答・希望タブの選択肢と回答が完全に消去され、元に戻せません。',
          confirmText: '完全に削除する',
          cancelText: 'キャンセル',
          danger: true,
        });
        if (!confirmed) return;

        deleting = true;
        deleteEventBtn.disabled = true;
        deleteEventBtn.textContent = '削除中...';

        try {
          await api.deleteEvent(currentEvent.id);
          if (typeof callbacks?.onEventDeleted === 'function') {
            callbacks.onEventDeleted();
          } else {
            navigateTo(callbacks, './');
          }
        } catch (err) {
          handleApiError(err, feedback);
          deleteEventBtn.disabled = false;
          deleteEventBtn.textContent = 'このページを削除する';
        } finally {
          deleting = false;
        }
      },
    });

    return el(
      'div',
      {},
      el('h3', {
        className: 'section-title',
        style: { fontSize: '16px', marginBottom: '10px' },
        text: '5. 次回作成・ページの削除',
      }),
      nextEventBtn,
      deleteEventBtn,
      feedback.node,
    );
  }
}
