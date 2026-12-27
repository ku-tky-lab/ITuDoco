// ITuDoco トップ画面（使い方ガイド・合言葉認証・作成/一覧への入口）
// 公開 Seam: renderTopView(root, route, ctx)

import { api, getPasscode, setPasscode, clearPasscode } from '../api.js';
import { el } from '../ui.js';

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
 * 役割の日本語表示ラベルを返す
 * @param {string} role
 * @returns {string}
 */
function roleLabel(role) {
  return role === 'master' ? 'マスター' : '幹事';
}

/**
 * トップ画面を描画する
 * @param {HTMLElement} root
 * @param {Record<string, unknown>} route
 * @param {{ navigate?: (url: string) => void, setHeaderSubtitle?: (text: string) => void }} [ctx]
 */
export async function renderTopView(root, route, ctx = {}) {
  if (typeof ctx?.setHeaderSubtitle === 'function') {
    ctx.setHeaderSubtitle('');
  }

  let currentRole = null;
  let verifying = false;

  // --- ヘッダーカード ---
  const heroCard = el(
    'section',
    { className: 'section-card' },
    el('h1', {
      className: 'section-title',
      style: { fontSize: '20px', marginBottom: '6px' },
      text: 'いつ？どこ？（日程調整掲示板）',
    }),
    el('p', {
      style: { margin: '0', color: 'var(--text-secondary)' },
      text: '数人の宴会やハイキングの日程調整を、ログイン不要で手軽に行える掲示板です。',
    }),
  );

  // --- 使い方ガイドカード ---
  const guideList = el(
    'ol',
    { style: { margin: '0', paddingLeft: '20px', display: 'grid', gap: '6px' } },
    el('li', {
      text: '幹事が合言葉を入力し、候補日を選んで新しいページを作成します。',
    }),
    el('li', {
      text: '作成されたURLをLINEなどで共有します。参加者はログイン不要で回答できます。',
    }),
    el('li', {
      text: '全員の回答状況は表で確認でき、有力な候補日がひと目で分かります。',
    }),
  );

  const guideCard = el(
    'section',
    { className: 'section-card' },
    el('h2', { className: 'section-title', text: '使い方ガイド' }),
    guideList,
  );

  // --- 幹事・マスター認証カード ---
  const statusArea = el('div');
  const errorBox = el('div', {
    className: 'error-banner',
    role: 'alert',
    style: { margin: '10px 0 0', display: 'none' },
  });

  function showError(message) {
    if (!message) {
      errorBox.textContent = '';
      errorBox.style.display = 'none';
      return;
    }
    errorBox.textContent = message;
    errorBox.style.display = 'block';
  }

  const passcodeInput = el('input', {
    id: 'top-passcode-input',
    type: 'password',
    inputmode: 'numeric',
    maxlength: '4',
    autocomplete: 'off',
    placeholder: '数字4桁を入力',
    className: 'text-input',
    'aria-label': '幹事またはマスターの合言葉（数字4桁）',
  });

  const submitBtn = el('button', {
    type: 'submit',
    className: 'btn-primary',
    style: { marginTop: '10px' },
    text: '合言葉を確認する',
  });

  const authForm = el(
    'form',
    {
      onSubmit: async (evt) => {
        evt.preventDefault();
        await handleVerify(passcodeInput.value);
      },
    },
    el(
      'label',
      {
        for: 'top-passcode-input',
        style: { display: 'block', fontWeight: '700', marginBottom: '6px' },
        text: '合言葉（数字4桁）',
      },
    ),
    passcodeInput,
    submitBtn,
  );

  const authCard = el(
    'section',
    { className: 'section-card' },
    el('h2', { className: 'section-title', text: '幹事・マスターメニュー' }),
    el('p', {
      style: { margin: '0 0 10px', color: 'var(--text-secondary)', fontSize: '15px' },
      text: '新しいページの作成や全ページ一覧の表示には、数字4桁の合言葉が必要です。',
    }),
    statusArea,
    authForm,
    errorBox,
  );

  /**
   * 認証状態に応じた導線UIを描画する
   */
  function renderAuthStatus() {
    statusArea.replaceChildren();
    if (!currentRole) {
      return;
    }

    const badge = el('div', {
      className: 'decided-banner',
      style: { marginTop: '0', marginBottom: '12px' },
      text: `${roleLabel(currentRole)}として認証済みです。`,
    });

    const newPageBtn = el('button', {
      type: 'button',
      className: 'btn-primary',
      text: '新しいページを作る',
      onClick: () => navigateTo(ctx, '?v=new'),
    });

    const actionChildren = [newPageBtn];

    if (currentRole === 'master') {
      const allPagesBtn = el('button', {
        type: 'button',
        className: 'btn-secondary',
        text: '全ページ一覧を開く',
        onClick: () => navigateTo(ctx, '?v=all'),
      });
      actionChildren.push(allPagesBtn);
    }

    const clearBtn = el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' },
      text: '合言葉をクリア（ログアウト）',
      onClick: () => {
        clearPasscode();
        currentRole = null;
        passcodeInput.value = '';
        showError('');
        renderAuthStatus();
      },
    });
    actionChildren.push(clearBtn);

    const actionsWrap = el(
      'div',
      {
        style: {
          display: 'grid',
          gap: '8px',
          marginBottom: '14px',
          paddingBottom: '14px',
          borderBottom: '1px solid var(--border-color)',
        },
      },
      actionChildren,
    );

    const reenterHint = el('p', {
      style: { margin: '0 0 8px', fontSize: '14px', color: 'var(--text-secondary)' },
      text: '別の合言葉に切り替える場合は、下から再入力できます。',
    });

    statusArea.append(badge, actionsWrap, reenterHint);
  }

  /**
   * 合言葉をAPIで照合し、成功時は sessionStorage に保存する
   * @param {string} rawCode
   * @param {{ silentOn401?: boolean }} [options]
   */
  async function handleVerify(rawCode, options = {}) {
    if (verifying) return;
    const code = String(rawCode ?? '').trim();

    if (!PASSCODE_PATTERN.test(code)) {
      showError('合言葉は数字4桁で入力してください。');
      return;
    }

    verifying = true;
    showError('');
    submitBtn.disabled = true;
    submitBtn.textContent = '確認中...';

    try {
      const result = await api.auth(code);
      const role = result?.role === 'master' ? 'master' : 'organizer';
      setPasscode(code);
      currentRole = role;
      passcodeInput.value = '';
      renderAuthStatus();
    } catch (err) {
      if (options.silentOn401 && err?.status === 401) {
        clearPasscode();
        currentRole = null;
        renderAuthStatus();
      } else {
        showError(err?.message || '合言葉の確認に失敗しました。');
      }
    } finally {
      verifying = false;
      submitBtn.disabled = false;
      submitBtn.textContent = '合言葉を確認する';
    }
  }

  root.replaceChildren(heroCard, guideCard, authCard);

  // 既に sessionStorage に合言葉がある場合は自動確認して導線を表示する
  const savedPasscode = getPasscode();
  if (savedPasscode && PASSCODE_PATTERN.test(savedPasscode)) {
    await handleVerify(savedPasscode, { silentOn401: true });
  }
}
