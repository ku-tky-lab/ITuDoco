// いつ？どこ？ 希望タブ回答画面（UI v2: 回答カード廃止・コンパクト店舗カード・自由コメント1本化）
// 公開 Seam: renderWishTab(container, state, callbacks)

import { el } from '../ui.js';
import { STATUS } from '../logic.js';

const SAFE_HTTP_URL_PATTERN = /^https?:\/\/\S+$/i;

const MARK_OPTIONS = [
  { value: STATUS.OK, symbol: '〇', activeClass: 'is-o', label: '〇（希望する）', short: '希望する' },
  { value: STATUS.MAYBE, symbol: '△', activeClass: 'is-t', label: '△（どちらでも）', short: 'どちらでも' },
  { value: STATUS.NG, symbol: '×', activeClass: 'is-x', label: '×（希望しない）', short: '希望しない' },
];

/**
 * http:// または https:// で始まる安全なURLのみ許可する（設計書 §10A）
 * @param {string} rawUrl
 * @returns {string}
 */
function sanitizeHttpUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || !SAFE_HTTP_URL_PATTERN.test(trimmed)) {
    return '';
  }
  return trimmed;
}

/**
 * 希望タブ用の〇△×凡例バーを生成する
 * @returns {HTMLElement}
 */
function createWishLegend() {
  return el(
    'div',
    { className: 'mark-legend', 'aria-label': '記号の意味' },
    ...MARK_OPTIONS.map((opt) =>
      el(
        'span',
        { className: 'legend-item' },
        el('span', { className: `legend-dot ${opt.activeClass}`, text: opt.symbol }),
        el('span', { text: opt.short }),
      ),
    ),
  );
}

/**
 * 希望タブの回答画面を描画する
 * @param {HTMLElement} container
 * @param {{
 *   event: {
 *     id: string,
 *     title: string,
 *     choiceTitle?: string,
 *     choices?: Array<{ id: string, label: string, memo?: string, url?: string, position?: number }>,
 *   },
 *   participantId: string | null,
 *   canEdit?: boolean,
 *   draftAnswers: Map<string, { status: number | null, comment: string }>,
 *   draftComment?: string,
 *   saving?: boolean,
 *   errorMessage?: string,
 *   successMessage?: string,
 * }} state
 * @param {{
 *   onChangeAnswer?: (choiceId: string, nextStatus: number | null, nextComment: string) => void,
 *   onChangeComment?: (nextComment: string) => void,
 * }} [callbacks]
 */
export function renderWishTab(container, state, callbacks = {}) {
  const eventData = state?.event || {};
  const choices = Array.isArray(eventData.choices) ? eventData.choices : [];
  const choiceTitle = eventData.choiceTitle || '希望';
  const canEdit =
    state?.canEdit !== undefined ? Boolean(state.canEdit) : Boolean(state?.participantId);
  const draftAnswers = state?.draftAnswers instanceof Map ? state.draftAnswers : new Map();
  const draftComment = typeof state?.draftComment === 'string' ? state.draftComment : '';

  const nodes = [];

  if (state?.errorMessage) {
    nodes.push(
      el('div', {
        className: 'error-banner',
        role: 'alert',
        text: state.errorMessage,
      }),
    );
  }
  if (state?.successMessage) {
    nodes.push(
      el(
        'div',
        { className: 'flat-band' },
        el('div', {
          className: 'decided-banner',
          role: 'status',
          style: { marginTop: '0', fontWeight: '700' },
          text: state.successMessage,
        }),
      ),
    );
  }

  if (choices.length === 0) {
    nodes.push(
      el(
        'div',
        { className: 'flat-band' },
        el('p', {
          style: { margin: '0', color: 'var(--text-muted)' },
          text: '現在、選択肢は登録されていません。',
        }),
      ),
    );
    container.replaceChildren(...nodes);
    return;
  }

  // STEP 2: 選択肢カード群（「〇〇の回答」カードは廃止）
  const shopCards = [];
  for (const choice of choices) {
    const current = draftAnswers.get(choice.id) || { status: null, comment: '' };
    let activeStatus = current.status ?? null;
    const preservedComment = current.comment ?? '';

    const headChildren = [el('h3', { className: 'shop-name', text: choice.label })];
    const safeUrl = sanitizeHttpUrl(choice.url);
    if (safeUrl) {
      headChildren.push(
        el('a', {
          href: safeUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          style: {
            fontSize: '13px',
            fontWeight: '700',
            whiteSpace: 'nowrap',
          },
          text: '詳細 ↗',
        }),
      );
    }

    const markButtons = [];
    const syncMarkButtons = () => {
      for (let i = 0; i < MARK_OPTIONS.length; i += 1) {
        const opt = MARK_OPTIONS[i];
        const btn = markButtons[i];
        const isSelected = activeStatus === opt.value;
        btn.className = isSelected ? `mark-btn ${opt.activeClass}` : 'mark-btn';
        btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      }
    };

    for (const opt of MARK_OPTIONS) {
      const btn = el('button', {
        type: 'button',
        className: activeStatus === opt.value ? `mark-btn ${opt.activeClass}` : 'mark-btn',
        disabled: !canEdit || Boolean(state?.saving),
        'aria-label': `${choice.label}を${opt.label}`,
        'aria-pressed': activeStatus === opt.value ? 'true' : 'false',
        text: opt.symbol,
        onClick: () => {
          if (!canEdit || state?.saving) return;
          activeStatus = activeStatus === opt.value ? null : opt.value;
          syncMarkButtons();
          if (typeof callbacks?.onChangeAnswer === 'function') {
            callbacks.onChangeAnswer(choice.id, activeStatus, preservedComment);
          }
        },
      });
      markButtons.push(btn);
    }

    shopCards.push(
      el(
        'div',
        {
          className: 'shop-row-card',
          dataset: { choiceId: choice.id },
        },
        el('div', { className: 'shop-head' }, headChildren),
        choice.memo ? el('p', { className: 'shop-memo', text: choice.memo }) : null,
        el('div', { className: 'mark-group' }, markButtons),
      ),
    );
  }

  nodes.push(
    el(
      'section',
      { className: 'flat-band' },
      el(
        'h2',
        { className: 'step-heading' },
        el('span', { className: 'step-num', text: '2' }),
        `${choiceTitle}を選ぶ`,
      ),
      createWishLegend(),
      !canEdit
        ? el('p', {
            style: { margin: '0 0 8px', fontSize: '13px', color: 'var(--text-secondary)' },
            text: '上のお名前一覧から選ぶか、「＋ 新しいお名前として回答」を押すと入力できます。',
          })
        : null,
      el('div', {}, shopCards),
    ),
  );

  // STEP 3: お店・希望についての自由コメント欄（1つだけ・長さ制限なし）
  const commentTextarea = el('textarea', {
    id: 'wish-free-comment',
    className: 'text-area',
    rows: '3',
    disabled: !canEdit || Boolean(state?.saving),
    placeholder: 'お店や希望についてのコメントを自由にご記入ください（文字数制限なし）',
    'aria-label': `${choiceTitle}についてのコメント`,
    onInput: (evt) => {
      if (typeof callbacks?.onChangeComment === 'function') {
        callbacks.onChangeComment(evt.target.value);
      }
    },
  });
  commentTextarea.value = draftComment;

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

  container.replaceChildren(...nodes);
}
