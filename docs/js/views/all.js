// ITuDoco マスター全ページ一覧画面（?v=all）
// 公開 Seam: renderAllView(root, route, ctx)

import { api, getPasscode, setPasscode, clearPasscode } from '../api.js';
import { el } from '../ui.js';
import { formatDateJa } from '../date.js';

const PASSCODE_PATTERN = /^\d{4}$/;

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
 * 候補日範囲の表示テキストを組み立てる
 * @param {{ minDate?: string | null, maxDate?: string | null, dateCount?: number }} eventItem
 * @returns {string}
 */
function formatDateRangeText(eventItem) {
  const minDate = eventItem?.minDate || null;
  const maxDate = eventItem?.maxDate || null;
  const dateCount = Number(eventItem?.dateCount ?? 0);

  if (minDate && maxDate) {
    const startText = formatDateJa(minDate, { includeYear: true }) || minDate;
    if (minDate === maxDate) {
      return `${startText}（${dateCount}日）`;
    }
    const endText = formatDateJa(maxDate, { includeYear: true }) || maxDate;
    return `${startText} 〜 ${endText}（${dateCount}日）`;
  }

  const singleDate = minDate || maxDate;
  if (singleDate) {
    const singleText = formatDateJa(singleDate, { includeYear: true }) || singleDate;
    return `${singleText}（${dateCount}日）`;
  }

  return '未設定';
}

/**
 * マスター全ページ一覧画面を描画する
 * @param {HTMLElement} root
 * @param {Record<string, unknown>} route
 * @param {{ navigate?: (url: string) => void, setHeaderSubtitle?: (text: string) => void }} [ctx]
 */
export async function renderAllView(root, route = {}, ctx = {}) {
  if (typeof ctx?.setHeaderSubtitle === 'function') {
    ctx.setHeaderSubtitle('全ページ一覧');
  }

  let loading = false;
  let authenticated = false;
  /** @type {Array<Record<string, unknown>>} */
  let eventsList = [];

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
      text: '全ページ一覧（マスター）',
    }),
    el('p', {
      style: { margin: '0', color: 'var(--text-secondary)', fontSize: '15px' },
      text: '作成された日程調整ページを新しい順に表示します。',
    }),
  );

  // --- マスター合言葉入力カード ---
  const authErrorBox = el('div', {
    className: 'error-banner',
    role: 'alert',
    style: { margin: '10px 0 0', display: 'none' },
  });

  function showAuthError(message) {
    if (!message) {
      authErrorBox.textContent = '';
      authErrorBox.style.display = 'none';
      return;
    }
    authErrorBox.textContent = message;
    authErrorBox.style.display = 'block';
  }

  const passcodeInput = el('input', {
    id: 'all-passcode-input',
    type: 'password',
    inputmode: 'numeric',
    maxlength: '4',
    autocomplete: 'off',
    placeholder: 'マスター合言葉（数字4桁）',
    className: 'text-input',
    'aria-label': 'マスター合言葉（数字4桁）',
  });

  const submitBtn = el('button', {
    type: 'submit',
    className: 'btn-primary',
    style: { marginTop: '10px' },
    text: '一覧を表示する',
  });

  const clearPasscodeAuthBtn = el('button', {
    type: 'button',
    className: 'btn-secondary',
    style: {
      marginTop: '8px',
      borderColor: 'var(--border-strong)',
      color: 'var(--text-secondary)',
      display: 'none',
    },
    text: '合言葉をクリア',
    onClick: () => handleClearPasscode(),
  });

  const authForm = el(
    'form',
    {
      onSubmit: async (evt) => {
        evt.preventDefault();
        await loadEventsWithPasscode(passcodeInput.value, { isAuto: false });
      },
    },
    el('p', {
      style: { margin: '0 0 10px', color: 'var(--text-secondary)', fontSize: '15px' },
      text: '全ページ一覧を表示するには、マスター合言葉（数字4桁）が必要です。',
    }),
    el('label', {
      for: 'all-passcode-input',
      style: { display: 'block', fontWeight: '700', marginBottom: '6px' },
      text: 'マスター合言葉（数字4桁）',
    }),
    passcodeInput,
    submitBtn,
    clearPasscodeAuthBtn,
  );

  const authCard = el(
    'section',
    { className: 'section-card' },
    el('h2', { className: 'section-title', text: 'マスター合言葉の確認' }),
    authForm,
    authErrorBox,
  );

  // --- 一覧コンテナ（認証後に表示） ---
  const listArea = el('div');

  /**
   * 画面の認証状態に応じて表示を切り替える
   */
  function syncViewVisibility() {
    const hasSaved = Boolean(getPasscode());
    clearPasscodeAuthBtn.style.display = hasSaved ? 'block' : 'none';

    if (authenticated) {
      authCard.style.display = 'none';
      listArea.style.display = 'block';
      renderEventsList();
    } else {
      authCard.style.display = 'block';
      listArea.style.display = 'none';
      listArea.replaceChildren();
    }
  }

  /**
   * 保存済みの合言葉をクリアして入力画面へ戻す
   */
  function handleClearPasscode() {
    clearPasscode();
    authenticated = false;
    eventsList = [];
    passcodeInput.value = '';
    showAuthError('');
    syncViewVisibility();
  }

  /**
   * 個別のイベントカードを生成する
   * @param {Record<string, unknown>} ev
   * @returns {HTMLElement}
   */
  function buildEventCard(ev) {
    const eventId = String(ev.id || '');
    const title = String(ev.title || '');
    const decidedDate = ev.decidedDate ? String(ev.decidedDate) : null;
    const participantCount = Number(ev.participantCount ?? 0);

    const rangeRow = el(
      'div',
      { style: { fontSize: '15px', color: 'var(--text-secondary)' } },
      el('strong', { style: { color: 'var(--text-primary)' }, text: '候補日: ' }),
      formatDateRangeText(ev),
    );

    const participantRow = el(
      'div',
      { style: { fontSize: '15px', color: 'var(--text-secondary)' } },
      el('strong', { style: { color: 'var(--text-primary)' }, text: '回答人数: ' }),
      `${participantCount}人`,
    );

    let decidedNode;
    if (decidedDate) {
      const decidedText = formatDateJa(decidedDate, { includeYear: true }) || decidedDate;
      decidedNode = el('div', {
        className: 'decided-banner',
        style: { marginTop: '4px', fontWeight: '700' },
        text: `決定日: ${decidedText}`,
      });
    } else {
      decidedNode = el(
        'div',
        { style: { fontSize: '15px', color: 'var(--text-muted)' } },
        el('strong', { style: { color: 'var(--text-secondary)' }, text: '決定日: ' }),
        '未決定',
      );
    }

    const openBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      text: 'ページを開く',
      onClick: () => navigateTo(ctx, `?id=${encodeURIComponent(eventId)}`),
    });

    const tableBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: '状況を見る',
      onClick: () => navigateTo(ctx, `?id=${encodeURIComponent(eventId)}&v=table`),
    });

    const nextBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'このメンバーで次回を作る',
      onClick: () => navigateTo(ctx, `?v=new&from=${encodeURIComponent(eventId)}`),
    });

    const actionsWrap = el(
      'div',
      { style: { display: 'grid', gap: '8px', marginTop: '12px' } },
      openBtn,
      tableBtn,
      nextBtn,
    );

    return el(
      'section',
      { className: 'section-card' },
      el('h2', {
        className: 'section-title',
        style: { fontSize: '18px', marginBottom: '8px', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' },
        text: title,
      }),
      el('div', { style: { display: 'grid', gap: '4px' } }, rangeRow, participantRow, decidedNode),
      actionsWrap,
    );
  }

  /**
   * 認証成功後の一覧エリアを描画する
   */
  function renderEventsList() {
    listArea.replaceChildren();

    const reloadErrorBox = el('div', {
      className: 'error-banner',
      role: 'alert',
      style: { margin: '10px 0 0', display: 'none' },
    });

    const reloadBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: '最新の状態に更新',
      onClick: async () => {
        if (loading) return;
        reloadErrorBox.textContent = '';
        reloadErrorBox.style.display = 'none';
        reloadBtn.disabled = true;
        reloadBtn.textContent = '更新中...';
        try {
          await loadEventsWithPasscode(getPasscode(), {
            isAuto: false,
            onReloadError: (msg) => {
              reloadErrorBox.textContent = msg;
              reloadErrorBox.style.display = 'block';
            },
          });
        } finally {
          reloadBtn.disabled = false;
          reloadBtn.textContent = '最新の状態に更新';
        }
      },
    });

    const newPageBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      text: '新しいページを作る',
      onClick: () => navigateTo(ctx, '?v=new'),
    });

    const clearBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' },
      text: '合言葉をクリア',
      onClick: () => handleClearPasscode(),
    });

    const controlButtons =
      eventsList.length > 0 ? [newPageBtn, reloadBtn, clearBtn] : [reloadBtn, clearBtn];

    const controlsCard = el(
      'section',
      { className: 'section-card' },
      el(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px',
            marginBottom: '10px',
          },
        },
        el('strong', { text: `登録ページ数: ${eventsList.length}件（新しい順）` }),
      ),
      el('div', { style: { display: 'grid', gap: '8px' } }, controlButtons),
      reloadErrorBox,
    );

    listArea.append(controlsCard);

    if (eventsList.length === 0) {
      const emptyCard = el(
        'section',
        { className: 'section-card' },
        el('p', {
          style: { margin: '0 0 12px', color: 'var(--text-secondary)', fontSize: '16px' },
          text: 'まだ作成されたページはありません',
        }),
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: '新しいページを作る',
          onClick: () => navigateTo(ctx, '?v=new'),
        }),
      );
      listArea.append(emptyCard);
      return;
    }

    for (const ev of eventsList) {
      listArea.append(buildEventCard(ev));
    }
  }

  /**
   * 指定した合言葉で GET /api/events を呼び出し、一覧を取得する
   * @param {string} rawCode
   * @param {{ isAuto?: boolean, onReloadError?: (msg: string) => void }} [options]
   */
  async function loadEventsWithPasscode(rawCode, options = {}) {
    if (loading) return;
    const code = String(rawCode ?? '').trim();

    if (!PASSCODE_PATTERN.test(code)) {
      if (!options.isAuto) {
        showAuthError('マスター合言葉は数字4桁で入力してください。');
      }
      return;
    }

    loading = true;
    showAuthError('');
    submitBtn.disabled = true;
    submitBtn.textContent = '読み込み中...';

    try {
      const res = await api.listEvents(code);
      setPasscode(code);
      eventsList = Array.isArray(res?.events) ? res.events : [];
      authenticated = true;
      passcodeInput.value = '';
      syncViewVisibility();
    } catch (err) {
      const status = err?.status;
      const errCode = err?.code;

      if (status === 403 || errCode === 'FORBIDDEN') {
        authenticated = false;
        eventsList = [];
        syncViewVisibility();
        showAuthError('マスター合言葉が必要です。マスター用の合言葉（数字4桁）を入力してください。');
      } else if (status === 401) {
        if (options.isAuto) {
          clearPasscode();
        }
        authenticated = false;
        eventsList = [];
        syncViewVisibility();
        showAuthError('マスター合言葉が必要です。正しい数字4桁を入力してください。');
      } else if (authenticated && typeof options.onReloadError === 'function') {
        options.onReloadError(err?.message || '一覧の再読み込みに失敗しました。');
      } else {
        authenticated = false;
        syncViewVisibility();
        showAuthError(err?.message || '一覧の取得に失敗しました。時間をおいて再度お試しください。');
      }
    } finally {
      loading = false;
      submitBtn.disabled = false;
      submitBtn.textContent = '一覧を表示する';
    }
  }

  // --- 初期描画 ---
  syncViewVisibility();
  root.replaceChildren(headerCard, authCard, listArea);

  // 既に sessionStorage に合言葉があれば自動で検証・一覧取得を試みる
  const savedPasscode = getPasscode();
  if (savedPasscode && PASSCODE_PATTERN.test(savedPasscode)) {
    await loadEventsWithPasscode(savedPasscode, { isAuto: true });
  }
}
