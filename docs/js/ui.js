// ITuDoco 共通UI部品（安全DOM生成・画面内モーダル・月カレンダー・URLコピー）
// すべてのユーザー入力は textContent で描画し、innerHTML / confirm() / alert() は一切使用しない。

import { createQrSvgElement } from './qr.js';

const BOOLEAN_PROPS = new Set([
  'disabled',
  'checked',
  'selected',
  'readOnly',
  'required',
  'hidden',
]);

const DIRECT_PROPS = new Set([
  'value',
  'type',
  'name',
  'id',
  'placeholder',
  'href',
  'target',
  'rel',
  'tabIndex',
]);

/**
 * 安全なDOM要素を生成する（innerHTML / outerHTML は使用禁止）
 * @param {string} tag
 * @param {Record<string, unknown>} [attrs]
 * @param {...unknown} children
 * @returns {HTMLElement}
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);

  if (attrs && typeof attrs === 'object') {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'innerHTML' || key === 'outerHTML') continue;

      if (key === 'className' || key === 'class') {
        node.className = String(val);
      } else if (key === 'text') {
        node.textContent = String(val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dKey, dVal] of Object.entries(val)) {
          if (dVal !== undefined && dVal !== null) {
            node.dataset[dKey] = String(dVal);
          }
        }
      } else if (key === 'style' && typeof val === 'object') {
        Object.assign(node.style, val);
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (BOOLEAN_PROPS.has(key)) {
        node[key] = Boolean(val);
      } else if (DIRECT_PROPS.has(key)) {
        node[key] = String(val);
        node.setAttribute(key.toLowerCase(), String(val));
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }

  const flatChildren = children.flat(Infinity);
  for (const child of flatChildren) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.append(document.createTextNode(String(child)));
    } else {
      node.append(child);
    }
  }

  return node;
}

/**
 * モーダル描画先コンテナを取得する
 * @param {HTMLElement} [modalRoot]
 * @returns {HTMLElement}
 */
function resolveModalRoot(modalRoot) {
  return modalRoot || document.getElementById('modal-root') || document.body;
}

/**
 * 画面内確認モーダルを表示し、ユーザーの選択結果（true / false）を返す（confirm() 代替）
 * @param {{
 *   title?: string,
 *   message: string,
 *   detail?: string,
 *   confirmText?: string,
 *   cancelText?: string,
 *   danger?: boolean,
 *   modalRoot?: HTMLElement,
 * }} options
 * @returns {Promise<boolean>}
 */
export function showConfirmModal({
  title = '確認',
  message = '',
  detail = '',
  confirmText = 'はい',
  cancelText = 'キャンセル',
  danger = false,
  modalRoot,
} = {}) {
  const root = resolveModalRoot(modalRoot);

  return new Promise((resolve) => {
    let settled = false;

    const cleanupAndResolve = (result) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve(result);
    };

    const onKeyDown = (evt) => {
      if (evt.key === 'Escape') {
        cleanupAndResolve(false);
      }
    };

    const cancelBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: cancelText,
      onClick: () => cleanupAndResolve(false),
    });

    const confirmBtn = el('button', {
      type: 'button',
      className: danger ? 'btn-danger' : 'btn-primary',
      text: confirmText,
      onClick: () => cleanupAndResolve(true),
    });

    const dialogChildren = [
      title ? el('h2', { className: 'section-title', text: title }) : null,
      message ? el('p', { text: message }) : null,
      detail ? el('p', { className: 'modal-detail', text: detail }) : null,
      el('div', { className: 'modal-actions' }, cancelBtn, confirmBtn),
    ];

    const dialog = el(
      'div',
      {
        className: 'modal-dialog',
        role: 'dialog',
        'aria-modal': 'true',
      },
      dialogChildren,
    );

    const backdrop = el(
      'div',
      {
        className: 'modal-backdrop',
        onClick: (evt) => {
          if (evt.target === backdrop) {
            cleanupAndResolve(false);
          }
        },
      },
      dialog,
    );

    document.addEventListener('keydown', onKeyDown);
    root.append(backdrop);
    confirmBtn.focus();
  });
}

/**
 * 画面内メッセージモーダルを表示する（alert() 代替）
 * @param {{
 *   title?: string,
 *   message: string,
 *   detail?: string,
 *   closeText?: string,
 *   modalRoot?: HTMLElement,
 * }} options
 * @returns {Promise<void>}
 */
export function showMessageModal({
  title = '',
  message = '',
  detail = '',
  closeText = '閉じる',
  modalRoot,
} = {}) {
  const root = resolveModalRoot(modalRoot);

  return new Promise((resolve) => {
    let settled = false;

    const cleanupAndResolve = () => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve();
    };

    const onKeyDown = (evt) => {
      if (evt.key === 'Escape') {
        cleanupAndResolve();
      }
    };

    const closeBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      text: closeText,
      onClick: () => cleanupAndResolve(),
    });

    const dialogChildren = [
      title ? el('h2', { className: 'section-title', text: title }) : null,
      message ? el('p', { text: message }) : null,
      detail ? el('p', { className: 'modal-detail', text: detail }) : null,
      el('div', { className: 'modal-actions', style: { gridTemplateColumns: '1fr' } }, closeBtn),
    ];

    const dialog = el(
      'div',
      {
        className: 'modal-dialog',
        role: 'dialog',
        'aria-modal': 'true',
      },
      dialogChildren,
    );

    const backdrop = el(
      'div',
      {
        className: 'modal-backdrop',
        onClick: (evt) => {
          if (evt.target === backdrop) {
            cleanupAndResolve();
          }
        },
      },
      dialog,
    );

    document.addEventListener('keydown', onKeyDown);
    root.append(backdrop);
    closeBtn.focus();
  });
}

/**
 * ページURLのQRコードを大きく表示する画面内モーダルを表示する
 * @param {{
 *   url: string,
 *   title?: string,
 *   closeText?: string,
 *   modalRoot?: HTMLElement,
 * }} options
 * @returns {Promise<void>}
 */
export function showQrModal({
  url = '',
  title = 'このページのQRコード',
  closeText = '閉じる',
  modalRoot,
} = {}) {
  const root = resolveModalRoot(modalRoot);

  return new Promise((resolve) => {
    let settled = false;

    const cleanupAndResolve = () => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve();
    };

    const onKeyDown = (evt) => {
      if (evt.key === 'Escape') {
        cleanupAndResolve();
      }
    };

    const closeBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      text: closeText,
      onClick: () => cleanupAndResolve(),
    });

    let qrNode;
    try {
      qrNode = createQrSvgElement(url, { quietZone: 4, sizePx: 240 });
    } catch (err) {
      qrNode = el('p', {
        style: { margin: '0', color: 'var(--danger-fg)', fontSize: '14px' },
        text: err?.message || 'QRコードの生成に失敗しました。',
      });
    }

    const dialog = el(
      'div',
      {
        className: 'modal-dialog qr-modal-dialog',
        role: 'dialog',
        'aria-modal': 'true',
      },
      el('h2', { className: 'section-title', style: { textAlign: 'center' }, text: title }),
      el('p', {
        style: { margin: '0 0 10px', fontSize: '13px', color: 'var(--text-secondary)', textAlign: 'center' },
        text: 'スマホのカメラで読み取ると、このページをすぐに開けます。',
      }),
      el('div', { className: 'qr-modal-wrap' }, qrNode),
      el('p', { className: 'qr-modal-url', text: url }),
      el('div', { className: 'modal-actions', style: { gridTemplateColumns: '1fr', marginTop: '12px' } }, closeBtn),
    );

    const backdrop = el(
      'div',
      {
        className: 'modal-backdrop',
        onClick: (evt) => {
          if (evt.target === backdrop) {
            cleanupAndResolve();
          }
        },
      },
      dialog,
    );

    document.addEventListener('keydown', onKeyDown);
    root.append(backdrop);
    closeBtn.focus();
  });
}

/**
 * 画像を拡大表示する画面内モーダルを表示する
 * @param {{
 *   src: string,
 *   alt?: string,
 *   title?: string,
 *   closeText?: string,
 *   modalRoot?: HTMLElement,
 * }} options
 * @returns {Promise<void>}
 */
export function showImageModal({
  src = '',
  alt = '',
  title = '',
  closeText = '閉じる',
  modalRoot,
} = {}) {
  const root = resolveModalRoot(modalRoot);

  return new Promise((resolve) => {
    let settled = false;

    const cleanupAndResolve = () => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve();
    };

    const onKeyDown = (evt) => {
      if (evt.key === 'Escape') {
        cleanupAndResolve();
      }
    };

    const closeBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      text: closeText,
      onClick: () => cleanupAndResolve(),
    });

    const img = el('img', {
      src,
      alt,
      className: 'image-modal-img',
    });

    const dialog = el(
      'div',
      {
        className: 'modal-dialog image-modal-dialog',
        role: 'dialog',
        'aria-modal': 'true',
      },
      title ? el('h2', { className: 'section-title', style: { textAlign: 'center' }, text: title }) : null,
      el('div', { className: 'image-modal-wrap' }, img),
      el('div', { className: 'modal-actions', style: { gridTemplateColumns: '1fr', marginTop: '12px' } }, closeBtn),
    );

    const backdrop = el(
      'div',
      {
        className: 'modal-backdrop',
        onClick: (evt) => {
          if (evt.target === backdrop) {
            cleanupAndResolve();
          }
        },
      },
      dialog,
    );

    document.addEventListener('keydown', onKeyDown);
    root.append(backdrop);
    closeBtn.focus();
  });
}

/**
 * LINEで送る文言を事前に確認・編集保存・コピー・LINEアプリ起動できる画面内モーダルを表示する。
 * @param {{
 *   title?: string,
 *   text: string,
 *   defaultText?: string,
 *   shareHref: string,
 *   onSave?: (nextText: string) => Promise<void> | void,
 *   modalRoot?: HTMLElement,
 * }} options
 * @returns {Promise<void>}
 */
export function showLineShareModal({
  title = 'LINEで送る内容の編集・確認',
  text = '',
  defaultText,
  shareHref = '',
  onSave,
  modalRoot,
} = {}) {
  const root = resolveModalRoot(modalRoot);

  return new Promise((resolve) => {
    let settled = false;
    let saving = false;

    const cleanupAndResolve = () => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve();
    };

    const onKeyDown = (evt) => {
      if (evt.key === 'Escape') {
        cleanupAndResolve();
      }
    };

    const initialText = String(text);
    const resetTargetText = defaultText !== undefined ? String(defaultText) : initialText;

    const previewArea = el('textarea', {
      className: 'text-area',
      rows: '6',
      'aria-label': 'LINEで送信される文言（編集可）',
      style: {
        minHeight: '140px',
        backgroundColor: 'var(--bg-surface)',
        fontSize: '15px',
        lineHeight: '1.5',
      },
    });
    previewArea.value = initialText;

    const copyStatus = el('div', {
      style: {
        marginTop: '6px',
        fontSize: '13px',
        color: 'var(--accent-primary)',
        fontWeight: '700',
        minHeight: '18px',
      },
    });
    const copyFallback = el('div', { style: { marginTop: '4px' } });

    const isSafeLineHref = typeof shareHref === 'string' && /^https:\/\//i.test(shareHref);
    const buildDynamicLineHref = (currentText) =>
      'https://line.me/R/share?text=' + encodeURIComponent(currentText);

    const updateBtn =
      typeof onSave === 'function'
        ? el('button', {
            type: 'button',
            className: 'btn-primary',
            text: '更新（編集結果を保存）',
            onClick: async () => {
              if (saving) return;
              saving = true;
              updateBtn.disabled = true;
              updateBtn.textContent = '更新中...';
              copyStatus.style.color = 'var(--accent-primary)';
              copyStatus.textContent = '';
              try {
                await onSave(previewArea.value);
                copyStatus.textContent = '編集結果を保存しました。';
              } catch (err) {
                copyStatus.style.color = 'var(--danger-fg)';
                copyStatus.textContent = err?.message || '保存に失敗しました。';
              } finally {
                saving = false;
                updateBtn.disabled = false;
                updateBtn.textContent = '更新（編集結果を保存）';
              }
            },
          })
        : null;

    const openLineLink = isSafeLineHref
      ? el('a', {
          href: buildDynamicLineHref(initialText),
          target: '_blank',
          rel: 'noopener noreferrer',
          className: updateBtn ? 'btn-secondary' : 'btn-primary',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            textDecoration: 'none',
          },
          text: 'LINEアプリで開く',
        })
      : null;

    const syncEditedText = () => {
      copyStatus.textContent = '';
      if (openLineLink) {
        openLineLink.setAttribute('href', buildDynamicLineHref(previewArea.value));
      }
    };
    previewArea.addEventListener('input', syncEditedText);

    const copyTextBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: '文言をコピー',
      onClick: async () => {
        copyStatus.style.color = 'var(--accent-primary)';
        copyStatus.textContent = '';
        copyFallback.replaceChildren();
        const res = await copyToClipboard(previewArea.value, { fallbackContainer: copyFallback });
        if (res.ok) {
          copyStatus.textContent = '編集後の送信文言をコピーしました。LINE等に貼り付けて送れます。';
        }
      },
    });

    const resetBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: {
        minHeight: '44px',
        fontSize: '13px',
        borderColor: 'var(--border-color)',
        color: 'var(--text-secondary)',
      },
      text: '初期文章に戻す',
      onClick: () => {
        previewArea.value = resetTargetText;
        syncEditedText();
        copyStatus.style.color = 'var(--accent-primary)';
        copyStatus.textContent = updateBtn
          ? '初期文章に戻しました（「更新」を押すと保存されます）。'
          : '初期文章に戻しました。';
      },
    });

    const closeBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' },
      text: '閉じる',
      onClick: () => cleanupAndResolve(),
    });

    const dialog = el(
      'div',
      {
        className: 'modal-dialog',
        role: 'dialog',
        'aria-modal': 'true',
      },
      el('h2', { className: 'section-title', text: title }),
      el('p', {
        style: { margin: '0 0 8px', fontSize: '14px', color: 'var(--text-secondary)' },
        text: updateBtn
          ? '文章を修正して「更新」を押すと、編集結果が保存されます。'
          : '送信する文言を自由に編集できます。編集内容は「LINEアプリで開く」「文言をコピー」の両方に反映されます。',
      }),
      previewArea,
      copyStatus,
      copyFallback,
      el(
        'div',
        {
          className: 'modal-actions',
          style: { gridTemplateColumns: '1fr', gap: '8px', marginTop: '12px' },
        },
        updateBtn,
        el('div', { style: { display: 'grid', gridTemplateColumns: openLineLink ? '1fr 1fr' : '1fr', gap: '8px' } }, openLineLink, copyTextBtn),
        el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } }, resetBtn, closeBtn),
      ),
    );

    const backdrop = el(
      'div',
      {
        className: 'modal-backdrop',
        onClick: (evt) => {
          if (evt.target === backdrop) {
            cleanupAndResolve();
          }
        },
      },
      dialog,
    );

    document.addEventListener('keydown', onKeyDown);
    root.append(backdrop);
    (updateBtn || copyTextBtn).focus();
  });
}

const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];

const STATUS_MARK_MAP = {
  1: { symbol: '〇', cls: 'is-mark-o' },
  2: { symbol: '△', cls: 'is-mark-t' },
  3: { symbol: '×', cls: 'is-mark-x' },
};

/** YYYY-MM-DD を 2桁ゼロ埋め文字列に整形する */
function toYmd(year, month, dateNum) {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(dateNum).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** YYYY-MM-DD から { year, month } を抽出する（不正形式は null） */
function parseYearMonth(ymd) {
  if (typeof ymd !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(ymd);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]) };
}

/** 初期表示年月を解決する */
function resolveInitialYearMonth(year, month, candidateDates, selectedDates) {
  if (Number.isInteger(year) && Number.isInteger(month) && month >= 1 && month <= 12) {
    return { year, month };
  }
  const firstList = [...(candidateDates || []), ...(selectedDates || [])].sort();
  for (const ymd of firstList) {
    const parsed = parseYearMonth(ymd);
    if (parsed) return parsed;
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

/** marks（Object または Map）から指定日の status を取得する */
function readMark(marks, ymd) {
  if (!marks) return null;
  if (marks instanceof Map) return marks.get(ymd) ?? null;
  return marks[ymd] ?? null;
}

/**
 * 日曜始まりの月カレンダーを描画する（ページ作成用 select / 回答用 answer の両モード対応）
 * @param {{
 *   year?: number,
 *   month?: number,
 *   mode?: 'select' | 'answer',
 *   selectedDates?: Iterable<string>,
 *   candidateDates?: Iterable<string>,
 *   marks?: Record<string, number|null> | Map<string, number|null>,
 *   onSelectDate?: (ymd: string, nextSelected?: boolean) => void,
 *   onMonthChange?: (year: number, month: number) => void,
 * }} [options]
 * @returns {HTMLElement & { update: (nextOptions?: Record<string, unknown>) => void }}
 */
export function renderMonthCalendar(options = {}) {
  const initial = resolveInitialYearMonth(
    options.year,
    options.month,
    options.candidateDates,
    options.selectedDates,
  );

  const state = {
    year: initial.year,
    month: initial.month,
    mode: options.mode === 'answer' ? 'answer' : 'select',
    selectedSet: new Set(options.selectedDates || []),
    candidateSet: new Set(options.candidateDates || []),
    marks: options.marks || {},
    onSelectDate: options.onSelectDate,
    onMonthChange: options.onMonthChange,
  };

  const container = el('div', { className: 'cal-container' });

  function shiftMonth(delta) {
    let nextMonth = state.month + delta;
    let nextYear = state.year;
    if (nextMonth < 1) {
      nextMonth = 12;
      nextYear -= 1;
    } else if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }
    state.year = nextYear;
    state.month = nextMonth;
    draw();
    if (typeof state.onMonthChange === 'function') {
      state.onMonthChange(state.year, state.month);
    }
  }

  function draw() {
    const prevBtn = el('button', {
      type: 'button',
      className: 'cal-nav-btn',
      'aria-label': '前の月',
      text: '‹',
      onClick: () => shiftMonth(-1),
    });

    const titleSpan = el('span', {
      className: 'cal-title',
      text: `${state.year}年${state.month}月`,
    });

    const nextBtn = el('button', {
      type: 'button',
      className: 'cal-nav-btn',
      'aria-label': '次の月',
      text: '›',
      onClick: () => shiftMonth(1),
    });

    const header = el('div', { className: 'cal-header' }, prevBtn, titleSpan, nextBtn);

    const gridChildren = WEEKDAY_LABELS.map((label, idx) => {
      const cls =
        idx === 0
          ? 'cal-dow is-sun'
          : idx === 6
            ? 'cal-dow is-sat'
            : 'cal-dow';
      return el('div', { className: cls, text: label });
    });

    // UTC基準で1日の曜日（0=日..6=土）と月末日数を計算する（時差ずれ防止）
    const firstDow = new Date(Date.UTC(state.year, state.month - 1, 1)).getUTCDay();
    const totalDates = new Date(Date.UTC(state.year, state.month, 0)).getUTCDate();

    for (let i = 0; i < firstDow; i += 1) {
      gridChildren.push(
        el('div', { className: 'cal-cell is-empty', 'aria-hidden': 'true' }),
      );
    }

    for (let dateNum = 1; dateNum <= totalDates; dateNum += 1) {
      const ymd = toYmd(state.year, state.month, dateNum);
      const classes = ['cal-cell'];
      const cellChildren = [el('span', { text: String(dateNum) })];
      const cellAttrs = {
        type: 'button',
        dataset: { date: ymd },
      };

      if (state.mode === 'select') {
        const isSelected = state.selectedSet.has(ymd);
        if (isSelected) {
          classes.push('is-selected');
        }
        cellAttrs['aria-pressed'] = isSelected ? 'true' : 'false';
        cellAttrs.onClick = () => {
          const nextSelected = !state.selectedSet.has(ymd);
          if (nextSelected) {
            state.selectedSet.add(ymd);
          } else {
            state.selectedSet.delete(ymd);
          }
          if (typeof state.onSelectDate === 'function') {
            state.onSelectDate(ymd, nextSelected);
          }
          draw();
        };
      } else {
        const isCandidate = state.candidateSet.has(ymd);
        if (isCandidate) {
          classes.push('is-candidate');
          const status = readMark(state.marks, ymd);
          const markInfo = STATUS_MARK_MAP[status];
          if (markInfo) {
            classes.push(markInfo.cls);
            cellChildren.push(
              el('span', { className: 'cal-cell-badge', text: markInfo.symbol }),
            );
          }
          cellAttrs.onClick = () => {
            if (typeof state.onSelectDate === 'function') {
              state.onSelectDate(ymd);
            }
          };
        } else {
          cellAttrs.disabled = true;
        }
      }

      cellAttrs.className = classes.join(' ');
      gridChildren.push(el('button', cellAttrs, cellChildren));
    }

    const grid = el('div', { className: 'cal-grid' }, gridChildren);
    container.replaceChildren(header, grid);
  }

  container.update = (nextOptions = {}) => {
    if (Number.isInteger(nextOptions.year)) state.year = nextOptions.year;
    if (Number.isInteger(nextOptions.month) && nextOptions.month >= 1 && nextOptions.month <= 12) {
      state.month = nextOptions.month;
    }
    if (nextOptions.mode === 'select' || nextOptions.mode === 'answer') {
      state.mode = nextOptions.mode;
    }
    if (nextOptions.selectedDates !== undefined) {
      state.selectedSet = new Set(nextOptions.selectedDates || []);
    }
    if (nextOptions.candidateDates !== undefined) {
      state.candidateSet = new Set(nextOptions.candidateDates || []);
    }
    if (nextOptions.marks !== undefined) {
      state.marks = nextOptions.marks || {};
    }
    if (nextOptions.onSelectDate !== undefined) {
      state.onSelectDate = nextOptions.onSelectDate;
    }
    if (nextOptions.onMonthChange !== undefined) {
      state.onMonthChange = nextOptions.onMonthChange;
    }
    draw();
  };

  draw();
  return container;
}

/**
 * テキスト（URL等）をクリップボードにコピーする。
 * 失敗時は fallbackContainer に選択可能な読み取り専用入力欄を表示する（設計書 §10）。
 * @param {string} text
 * @param {{ clipboard?: { writeText?: (t: string) => Promise<void> }, fallbackContainer?: HTMLElement }} [options]
 * @returns {Promise<{ ok: boolean }>}
 */
export async function copyToClipboard(text, options = {}) {
  const value = String(text ?? '');
  const clipboard =
    options.clipboard !== undefined
      ? options.clipboard
      : typeof globalThis !== 'undefined'
        ? globalThis.navigator?.clipboard
        : null;

  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(value);
      return { ok: true };
    } catch {
      // フォールバックへ進む
    }
  }

  if (options.fallbackContainer) {
    const label = el('p', {
      text: '自動コピーできないため、下のURLを選択してコピーしてください。',
    });
    const input = el('input', {
      type: 'text',
      className: 'text-input',
      value,
      readOnly: true,
      'aria-label': '共有URL',
      onClick: () => input.select(),
    });
    options.fallbackContainer.replaceChildren(label, input);
    input.focus();
    input.select();
  }

  return { ok: false };
}
