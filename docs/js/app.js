// ITuDoco メインルーター＆画面統合（Wave 4 / SLICE-010）
// 画面遷移は history.pushState を使用し、戻るボタン（popstate）に対応する。

import { renderTopView } from './views/top.js';
import { renderNewView } from './views/new.js';
import { renderEventView } from './views/event.js';
import { renderTableView } from './views/table.js';
import { renderAllView } from './views/all.js';
import { renderOrganizerMenu } from './views/organizer.js';
import { showImageModal, el } from './ui.js';
import { APP_META } from '../config.js';

/**
 * URL クエリ文字列から表示ルートを判定する。
 * @param {string} [search]
 */
export function parseRoute(search = window.location.search) {
  const params = new URLSearchParams(search);
  const id = params.get('id');
  const v = params.get('v');
  const t = params.get('t') === 'wish' ? 'wish' : 'event';
  const from = params.get('from');

  if (v === 'new') return { name: 'new', from };
  if (v === 'all') return { name: 'all' };
  if (id && v === 'table') return { name: 'table', id, tab: t };
  if (id) return { name: 'event', id, tab: t };
  return { name: 'top' };
}

/**
 * ヘッダー副題（存在する場合）およびページタイトルを安全に更新する。
 * @param {string} [subtitle]
 */
function setHeaderSubtitle(subtitle) {
  if (typeof document === 'undefined') return;
  const singleLine = typeof subtitle === 'string' ? subtitle.replace(/\r?\n+/g, ' ').trim() : '';
  document.title = singleLine ? `${singleLine} | いつ？どこ？` : 'いつ？どこ？';
}

export function navigate(url) {
  window.history.pushState({}, '', url);
  renderCurrentRoute();
  if (typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

let routeHandlers = {
  top: renderTopView,
  new: renderNewView,
  event: renderEventView,
  table: renderTableView,
  all: renderAllView,
};

export function registerRoutes(handlers) {
  routeHandlers = { ...routeHandlers, ...handlers };
}

export async function renderCurrentRoute() {
  const root = document.getElementById('app');
  if (!root) return;
  const route = parseRoute(window.location.search);
  const handler = routeHandlers[route.name];
  if (typeof handler === 'function') {
    try {
      await handler(root, route, {
        navigate,
        setHeaderSubtitle,
        renderOrganizerMenu,
      });
    } catch (err) {
      root.replaceChildren();
      const card = document.createElement('section');
      card.className = 'section-card';
      const h1 = document.createElement('h1');
      h1.className = 'section-title';
      h1.textContent = '画面の表示に失敗しました';
      const p = document.createElement('p');
      p.textContent = err?.message || '時間をおいて再度お試しください。';
      card.append(h1, p);
      root.append(card);
    }
    return;
  }

  root.replaceChildren();
  const card = document.createElement('section');
  card.className = 'section-card';
  const h1 = document.createElement('h1');
  h1.className = 'section-title';
  h1.textContent = 'いつ？どこ？ - 日程調整掲示板';
  const p = document.createElement('p');
  p.textContent = `指定されたルート "${route.name}" は存在しません。`;
  card.append(h1, p);
  root.append(card);
}

function renderAppFooter() {
  const footer = document.getElementById('app-footer');
  if (!footer) return;
  const line1 = el('div', {
    className: 'app-footer-line',
    text: `${APP_META.name} v${APP_META.version} ｜ 作成: ${APP_META.createdAt} ／ 更新: ${APP_META.updatedAt}`,
  });
  const authorLink = el('a', {
    href: APP_META.authorUrl,
    target: '_blank',
    rel: 'noopener noreferrer',
    text: `${APP_META.authorName} (GitHub)`,
  });
  const line2Children = ['作成者: ', authorLink];
  if (typeof APP_META.supportUrl === 'string' && /^https?:\/\//i.test(APP_META.supportUrl.trim())) {
    line2Children.push(
      ' ｜ ',
      el('a', {
        href: APP_META.supportUrl.trim(),
        target: '_blank',
        rel: 'noopener noreferrer',
        text: APP_META.supportLabel || '開発を応援する',
      }),
    );
  }
  const line2 = el('div', { className: 'app-footer-line' }, line2Children);
  footer.replaceChildren(line1, line2);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('popstate', renderCurrentRoute);
  document.addEventListener('DOMContentLoaded', () => {
    const iconBtn = document.getElementById('brand-icon-btn');
    if (iconBtn) {
      iconBtn.addEventListener('click', () => {
        showImageModal({
          src: './icons/icon-512.png',
          alt: 'いつ？どこ？ マスコットアイコン',
          title: 'いつ？どこ？',
        });
      });
    }
    renderAppFooter();
    renderCurrentRoute();
  });
}
