import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  ApiError,
  createApiClient,
  getPasscode,
  setPasscode,
  clearPasscode,
} from '../docs/js/api.js';

import {
  el,
  showConfirmModal,
  showMessageModal,
  renderMonthCalendar,
  copyToClipboard,
} from '../docs/js/ui.js';

/** テスト用のメモリ上 sessionStorage 実装 */
function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, val) {
      map.set(key, String(val));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

/** テスト用の fetch スタブ生成 */
function createStubFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    const result = await handler(url, init);
    const status = result.status ?? 200;
    const bodyText = result.body === undefined ? '' : JSON.stringify(result.body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get(name) {
          return name.toLowerCase() === 'content-type' ? 'application/json' : null;
        },
      },
      async text() {
        return bodyText;
      },
    };
  };
  return { fetchImpl, calls };
}

describe('api.js: 合言葉の sessionStorage 管理', () => {
  it('sessionStorage に合言葉を保存・取得・削除できる', () => {
    const storage = createMemoryStorage();
    assert.equal(getPasscode(storage), '');

    setPasscode('1234', storage);
    assert.equal(getPasscode(storage), '1234');

    clearPasscode(storage);
    assert.equal(getPasscode(storage), '');
  });

  it('空文字を設定すると合言葉が削除される', () => {
    const storage = createMemoryStorage();
    setPasscode('9876', storage);
    setPasscode('', storage);
    assert.equal(getPasscode(storage), '');
  });
});

describe('api.js: 認証ヘッダとエラーハンドリング', () => {
  it('認証が必要なAPIは Authorization: Bearer ヘッダを付与し、URLや本文には含めない', async () => {
    const storage = createMemoryStorage();
    setPasscode('4321', storage);
    const { fetchImpl, calls } = createStubFetch(() => ({
      status: 200,
      body: { id: 'abcdefghijklmnopqrstuv' },
    }));
    const client = createApiClient({
      baseUrl: 'https://api.example.com/',
      fetchImpl,
      storage,
    });

    const data = await client.createEvent({
      title: '春のハイキング',
      dates: [{ date: '2026-05-03', memo: '雨天順延' }],
    });

    assert.equal(data.id, 'abcdefghijklmnopqrstuv');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.com/api/events');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['Authorization'], 'Bearer 4321');
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
    assert.ok(!calls[0].url.includes('4321'));
    assert.ok(!calls[0].init.body.includes('4321'));
  });

  it('公開API（GET /events/:id）は認証ヘッダを付与しない', async () => {
    const storage = createMemoryStorage();
    setPasscode('4321', storage);
    const { fetchImpl, calls } = createStubFetch(() => ({
      status: 200,
      body: { id: 'ev1', title: '忘年会' },
    }));
    const client = createApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl,
      storage,
    });

    await client.getEvent('ev1');
    assert.equal(calls[0].init.headers['Authorization'], undefined);
  });

  it('409 NAME_EXISTS エラー時に ApiError として code と participantId を取得できる', async () => {
    const { fetchImpl } = createStubFetch(() => ({
      status: 409,
      body: {
        error: {
          code: 'NAME_EXISTS',
          message: '登録済みの氏名です。',
          participantId: 'p-123',
        },
      },
    }));
    const client = createApiClient({ baseUrl: 'https://api.example.com', fetchImpl });

    await assert.rejects(
      () => client.createParticipant('ev1', { name: '山田 太郎', answers: [] }),
      (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 409);
        assert.equal(err.code, 'NAME_EXISTS');
        assert.equal(err.participantId, 'p-123');
        assert.equal(err.message, '登録済みの氏名です。');
        return true;
      },
    );
  });

  it('429 試行過多・401 認証失敗・ネットワーク障害を ApiError として送出する', async () => {
    const { fetchImpl: fetch429 } = createStubFetch(() => ({
      status: 429,
      body: { error: { code: 'RATE_LIMITED', message: '試行回数が上限に達しました。' } },
    }));
    const client429 = createApiClient({ baseUrl: 'https://api.example.com', fetchImpl: fetch429 });
    await assert.rejects(
      () => client429.auth('0000'),
      (err) => err instanceof ApiError && err.status === 429 && err.code === 'RATE_LIMITED',
    );

    const clientNet = createApiClient({
      baseUrl: 'https://api.example.com',
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await assert.rejects(
      () => clientNet.getEvent('ev1'),
      (err) => err instanceof ApiError && err.status === 0 && err.code === 'NETWORK_ERROR',
    );
  });

  it('全管理・公開エンドポイントが設計書通りのメソッド・パス・認証有無で呼ばれる', async () => {
    const storage = createMemoryStorage();
    setPasscode('2468', storage);
    const { fetchImpl, calls } = createStubFetch(() => ({ status: 200, body: { ok: true } }));
    const client = createApiClient({ baseUrl: 'https://api.example.com', fetchImpl, storage });

    await client.listEvents();
    await client.updateEvent('ev1', { decidedDate: '2026-05-03', recordMemo: '集合9時' });
    await client.updateDates('ev1', { add: [], update: [], remove: [] });
    await client.updateParticipantAnswers('ev1', 'p1', [{ date: '2026-05-03', status: 1, comment: '' }]);
    await client.deleteParticipant('ev1', 'p1');
    await client.deleteEvent('ev1');
    await client.updateChoices('ev1', { title: 'お店', add: [], update: [], remove: [] });
    await client.updateParticipantChoices('ev1', 'p1', [{ choiceId: 'c1', status: 1, comment: '' }]);

    const actual = calls.map((c) => ({
      method: c.init.method,
      path: c.url.replace('https://api.example.com', ''),
      hasAuth: Boolean(c.init.headers['Authorization']),
    }));

    assert.deepEqual(actual, [
      { method: 'GET', path: '/api/events', hasAuth: true },
      { method: 'PATCH', path: '/api/events/ev1', hasAuth: true },
      { method: 'PUT', path: '/api/events/ev1/dates', hasAuth: true },
      { method: 'PUT', path: '/api/events/ev1/participants/p1', hasAuth: false },
      { method: 'DELETE', path: '/api/events/ev1/participants/p1', hasAuth: true },
      { method: 'DELETE', path: '/api/events/ev1', hasAuth: true },
      { method: 'PUT', path: '/api/events/ev1/choices', hasAuth: true },
      { method: 'PUT', path: '/api/events/ev1/participants/p1/choices', hasAuth: false },
    ]);
  });
});

/** innerHTML への代入を検知して失敗させる軽量テスト用 DOM */
function installFakeDom() {
  class FakeTextNode {
    constructor(text) {
      this.nodeType = 3;
      this.textContent = String(text);
      this.parentNode = null;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this.parentNode = null;
      this.disabled = false;
      this.readOnly = false;
      this.value = '';
      this.type = '';
      this.focused = false;
      this.selectedAll = false;
      this._classSet = new Set();
    }

    get className() {
      return Array.from(this._classSet).join(' ');
    }
    set className(val) {
      this._classSet = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }

    get classList() {
      const set = this._classSet;
      return {
        add: (...names) => names.forEach((n) => n && set.add(n)),
        remove: (...names) => names.forEach((n) => set.delete(n)),
        contains: (name) => set.has(name),
        toggle: (name, force) => {
          if (force === true) { set.add(name); return true; }
          if (force === false) { set.delete(name); return false; }
          if (set.has(name)) { set.delete(name); return false; }
          set.add(name);
          return true;
        },
      };
    }

    get id() {
      return this.attributes.get('id') || '';
    }
    set id(val) {
      this.attributes.set('id', String(val));
    }

    get textContent() {
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this.children = [];
      if (val !== '' && val != null) {
        const tn = new FakeTextNode(val);
        tn.parentNode = this;
        this.children.push(tn);
      }
    }

    set innerHTML(_val) {
      throw new Error('セキュリティ違反: innerHTML は使用禁止です');
    }

    set outerHTML(_val) {
      throw new Error('セキュリティ違反: outerHTML は使用禁止です');
    }

    setAttribute(name, val) {
      const str = String(val);
      this.attributes.set(name, str);
      if (name === 'class') this.className = str;
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[key] = str;
      }
    }
    getAttribute(name) {
      if (name === 'class') return this.className;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    append(...nodes) {
      for (const n of nodes) {
        if (n == null) continue;
        const node = typeof n === 'string' ? new FakeTextNode(n) : n;
        node.parentNode = this;
        this.children.push(node);
      }
    }
    replaceChildren(...nodes) {
      this.children.forEach((c) => { c.parentNode = null; });
      this.children = [];
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(evt) {
      const e = { target: this, currentTarget: this, preventDefault() {}, ...evt };
      for (const fn of [...(this.listeners.get(e.type) || [])]) {
        fn(e);
      }
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this });
    }
    focus() {
      this.focused = true;
    }
    select() {
      this.selectedAll = true;
    }

    findAll(predicate, acc = []) {
      if (predicate(this)) acc.push(this);
      for (const c of this.children) {
        if (c.nodeType === 1) c.findAll(predicate, acc);
      }
      return acc;
    }
  }

  const docListeners = new Map();
  const body = new FakeElement('body');
  const modalRoot = new FakeElement('div');
  modalRoot.id = 'modal-root';
  body.append(modalRoot);

  const fakeDocument = {
    body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
    getElementById: (id) => body.findAll((node) => node.id === id)[0] || null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      for (const fn of [...(docListeners.get(evt.type) || [])]) {
        fn(evt);
      }
    },
  };

  const prevDocument = globalThis.document;
  globalThis.document = fakeDocument;
  return {
    document: fakeDocument,
    modalRoot,
    restore() {
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    },
  };
}

describe('ui.js: el 安全DOM生成と画面内モーダル', () => {
  let dom;

  beforeEach(() => {
    dom = installFakeDom();
  });

  afterEach(() => {
    dom.restore();
  });

  it('el はユーザー入力を textContent / TextNode として挿入し innerHTML を使わない', () => {
    const xss = '<script>alert("xss")</script>';
    const box = el(
      'div',
      { className: 'section-card', innerHTML: '<b>NG</b>', dataset: { testId: 'safe' } },
      el('p', { text: xss }),
      xss,
    );

    assert.equal(box.className, 'section-card');
    assert.equal(box.dataset.testId, 'safe');
    assert.equal(box.children.length, 2);
    assert.equal(box.children[0].textContent, xss);
    assert.equal(box.children[1].textContent, xss);
  });

  it('showConfirmModal は確認ボタンで true、キャンセルや Escape で false を返し DOM を掃除する', async () => {
    const promiseTrue = showConfirmModal({
      title: 'ページの削除',
      message: 'このページと全員の回答を削除しますか？',
      detail: '<script>削除対象</script>',
      confirmText: '削除する',
      cancelText: 'やめる',
      danger: true,
    });

    assert.equal(dom.modalRoot.children.length, 1);
    const buttons = dom.modalRoot.findAll((n) => n.tagName === 'BUTTON');
    assert.equal(buttons.length, 2);
    const confirmBtn = buttons.find((b) => b.textContent === '削除する');
    assert.ok(confirmBtn.classList.contains('btn-danger'));
    assert.ok(dom.modalRoot.textContent.includes('<script>削除対象</script>'));

    confirmBtn.click();
    assert.equal(await promiseTrue, true);
    assert.equal(dom.modalRoot.children.length, 0);

    const promiseFalse = showConfirmModal({
      title: '未保存の変更',
      message: '保存せずに移動しますか？',
    });
    dom.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(await promiseFalse, false);
    assert.equal(dom.modalRoot.children.length, 0);
  });

  it('showMessageModal はメッセージを表示し閉じるボタンで解決して DOM を掃除する', async () => {
    const promise = showMessageModal({
      title: 'コメント',
      message: '19時から参加できます',
      closeText: '閉じる',
    });

    assert.equal(dom.modalRoot.children.length, 1);
    assert.ok(dom.modalRoot.textContent.includes('19時から参加できます'));
    const closeBtn = dom.modalRoot.findAll((n) => n.tagName === 'BUTTON')[0];
    closeBtn.click();

    await promise;
    assert.equal(dom.modalRoot.children.length, 0);
  });
});

describe('ui.js: renderMonthCalendar（日曜始まり・月移動・作成/回答2モード）', () => {
  let dom;

  beforeEach(() => {
    dom = installFakeDom();
  });

  afterEach(() => {
    dom.restore();
  });

  it('日曜始まりで正しい先頭オフセットと日数を描画し、年跨ぎの月移動ができる', () => {
    const moved = [];
    const cal = renderMonthCalendar({
      year: 2026,
      month: 5,
      mode: 'select',
      onMonthChange: (y, m) => moved.push([y, m]),
    });

    const dows = cal.findAll((n) => n.classList.contains('cal-dow'));
    assert.deepEqual(dows.map((n) => n.textContent), ['日', '月', '火', '水', '木', '金', '土']);
    assert.ok(dows[0].classList.contains('is-sun'));
    assert.ok(dows[6].classList.contains('is-sat'));

    // 2026-05-01 は金曜（日曜=0 から 5個空セル）、5月は31日
    const empties = cal.findAll((n) => n.classList.contains('is-empty'));
    assert.equal(empties.length, 5);
    const dateBtns = cal.findAll((n) => n.tagName === 'BUTTON' && Boolean(n.dataset.date));
    assert.equal(dateBtns.length, 31);
    assert.equal(dateBtns[0].dataset.date, '2026-05-01');
    assert.equal(dateBtns[30].dataset.date, '2026-05-31');

    // 2026年12月へ更新して次月ボタン→2027年1月、前月ボタン→2026年12月
    cal.update({ year: 2026, month: 12 });
    const navBtns = () => cal.findAll((n) => n.classList.contains('cal-nav-btn'));
    navBtns()[1].click(); // 次月
    assert.deepEqual(moved.at(-1), [2027, 1]);
    assert.ok(cal.textContent.includes('2027年1月'));

    navBtns()[0].click(); // 前月
    assert.deepEqual(moved.at(-1), [2026, 12]);
    assert.ok(cal.textContent.includes('2026年12月'));
  });

  it('select モードで候補日の選択トグルができる', () => {
    const selected = new Set(['2026-05-10']);
    const events = [];
    const cal = renderMonthCalendar({
      year: 2026,
      month: 5,
      mode: 'select',
      selectedDates: selected,
      onSelectDate: (ymd, nextSelected) => {
        events.push({ ymd, nextSelected });
        if (nextSelected) selected.add(ymd);
        else selected.delete(ymd);
      },
    });

    const getBtn = (ymd) =>
      cal.findAll((n) => n.tagName === 'BUTTON' && n.dataset.date === ymd)[0];

    assert.ok(getBtn('2026-05-10').classList.contains('is-selected'));
    assert.equal(getBtn('2026-05-10').getAttribute('aria-pressed'), 'true');
    assert.ok(!getBtn('2026-05-11').classList.contains('is-selected'));

    getBtn('2026-05-11').click();
    assert.deepEqual(events[0], { ymd: '2026-05-11', nextSelected: true });
    assert.ok(getBtn('2026-05-11').classList.contains('is-selected'));

    getBtn('2026-05-10').click();
    assert.deepEqual(events[1], { ymd: '2026-05-10', nextSelected: false });
    assert.ok(!getBtn('2026-05-10').classList.contains('is-selected'));
  });

  it('answer モードで候補日ハイライト・〇△×記号表示・非候補日無効・動的更新ができる', () => {
    const clicked = [];
    const cal = renderMonthCalendar({
      year: 2026,
      month: 5,
      mode: 'answer',
      candidateDates: ['2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06'],
      marks: {
        '2026-05-03': 1,
        '2026-05-04': 2,
        '2026-05-05': 3,
      },
      onSelectDate: (ymd) => clicked.push(ymd),
    });

    const getBtn = (ymd) =>
      cal.findAll((n) => n.tagName === 'BUTTON' && n.dataset.date === ymd)[0];

    // 非候補日は disabled でクリック無効
    assert.equal(getBtn('2026-05-01').disabled, true);
    getBtn('2026-05-01').click();
    assert.deepEqual(clicked, []);

    // 候補日は色クラス＋記号文字（色だけで区別しない）
    const b3 = getBtn('2026-05-03');
    const b4 = getBtn('2026-05-04');
    const b5 = getBtn('2026-05-05');
    const b6 = getBtn('2026-05-06');

    assert.ok(b3.classList.contains('is-candidate') && b3.classList.contains('is-mark-o'));
    assert.ok(b3.textContent.includes('〇'));
    assert.ok(b4.classList.contains('is-mark-t') && b4.textContent.includes('△'));
    assert.ok(b5.classList.contains('is-mark-x') && b5.textContent.includes('×'));
    assert.ok(b6.classList.contains('is-candidate'));
    assert.ok(!b6.classList.contains('is-mark-o'));

    b3.click();
    assert.deepEqual(clicked, ['2026-05-03']);

    // update() で記号変更を反映できる
    cal.update({ marks: { '2026-05-03': 3, '2026-05-06': 1 } });
    assert.ok(getBtn('2026-05-03').classList.contains('is-mark-x'));
    assert.ok(getBtn('2026-05-03').textContent.includes('×'));
    assert.ok(getBtn('2026-05-06').classList.contains('is-mark-o'));
    assert.ok(getBtn('2026-05-06').textContent.includes('〇'));
  });
});

describe('ui.js: copyToClipboard', () => {
  let dom;

  beforeEach(() => {
    dom = installFakeDom();
  });

  afterEach(() => {
    dom.restore();
  });

  it('クリップボードAPI成功時は ok: true を返す', async () => {
    let copied = '';
    const result = await copyToClipboard('https://example.com/?id=abc', {
      clipboard: {
        async writeText(text) {
          copied = text;
        },
      },
    });
    assert.deepEqual(result, { ok: true });
    assert.equal(copied, 'https://example.com/?id=abc');
  });

  it('クリップボード失敗時は ok: false を返し、フォールバック欄に選択可能なURLを表示する', async () => {
    const fallbackBox = el('div');
    const result = await copyToClipboard('https://example.com/?id=xyz', {
      clipboard: {
        async writeText() {
          throw new Error('denied');
        },
      },
      fallbackContainer: fallbackBox,
    });

    assert.deepEqual(result, { ok: false });
    const inputs = fallbackBox.findAll((n) => n.tagName === 'INPUT');
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].value, 'https://example.com/?id=xyz');
    assert.equal(inputs[0].readOnly, true);
    assert.equal(inputs[0].selectedAll, true);
  });
});
