// ITuDoco フロントエンド API クライアント
// 合言葉は sessionStorage にのみ保持し、Authorization: Bearer ヘッダで送信する。

import { API_BASE } from '../config.js';

export const PASSCODE_STORAGE_KEY = 'itudoco_passcode';

/**
 * sessionStorage を安全に取得する（利用不可環境では null を返す）
 * @param {Storage|null|undefined} storage
 * @returns {Storage|null}
 */
function resolveSessionStorage(storage) {
  if (storage !== undefined) {
    return storage || null;
  }
  try {
    return typeof globalThis !== 'undefined' && globalThis.sessionStorage
      ? globalThis.sessionStorage
      : null;
  } catch {
    return null;
  }
}

/**
 * 保存済みの合言葉を sessionStorage から取得する
 * @param {Storage|null} [storage]
 * @returns {string}
 */
export function getPasscode(storage) {
  const store = resolveSessionStorage(storage);
  if (!store) return '';
  try {
    return store.getItem(PASSCODE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * 合言葉を sessionStorage に保存する（空値の場合は削除）
 * @param {string} passcode
 * @param {Storage|null} [storage]
 */
export function setPasscode(passcode, storage) {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  const normalized = passcode == null ? '' : String(passcode).trim();
  try {
    if (!normalized) {
      store.removeItem(PASSCODE_STORAGE_KEY);
    } else {
      store.setItem(PASSCODE_STORAGE_KEY, normalized);
    }
  } catch {
    // プライベートブラウズ等でストレージ書込不可の場合は無視
  }
}

/**
 * sessionStorage から合言葉を削除する
 * @param {Storage|null} [storage]
 */
export function clearPasscode(storage) {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  try {
    store.removeItem(PASSCODE_STORAGE_KEY);
  } catch {
    // 無視
  }
}

/**
 * HTTPステータスに対応するフォールバック日本語メッセージ
 * @param {number} status
 * @returns {string}
 */
function fallbackErrorMessage(status) {
  switch (status) {
    case 400:
      return '入力内容を確認してください。';
    case 401:
      return '合言葉が正しくありません。';
    case 403:
      return 'この操作を行う権限がありません。';
    case 404:
      return '対象のデータが見つかりませんでした。';
    case 409:
      return 'データが競合しました。';
    case 429:
      return '試行回数が上限に達しました。しばらく時間をおいてお試しください。';
    default:
      return '通信エラーが発生しました。時間をおいて再度お試しください。';
  }
}

/**
 * API エラーオブジェクト
 */
export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, data?: unknown }} [options]
   */
  constructor(message, { status = 0, code = 'HTTP_ERROR', data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
    this.participantId =
      data && typeof data === 'object'
        ? (data.error?.participantId ?? data.participantId ?? null)
        : null;
  }
}

/**
 * API クライアントを生成する（テスト時に fetch や storage を差し替え可能）
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, storage?: Storage|null }} [options]
 */
export function createApiClient({
  baseUrl = API_BASE,
  fetchImpl,
  storage,
} = {}) {
  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '');

  async function request(method, path, { body, auth = false, passcode } = {}) {
    const headers = {
      Accept: 'application/json',
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    if (auth || passcode !== undefined) {
      const code =
        passcode !== undefined ? String(passcode).trim() : getPasscode(storage);
      if (code) {
        headers['Authorization'] = `Bearer ${code}`;
      }
    }

    const fetcher =
      fetchImpl ||
      ((...args) => globalThis.fetch(...args));

    const init = {
      method,
      headers,
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    let res;
    try {
      res = await fetcher(`${normalizedBase}/api${path}`, init);
    } catch {
      throw new ApiError(
        '通信に失敗しました。ネットワーク環境を確認してください。',
        { status: 0, code: 'NETWORK_ERROR' },
      );
    }

    let data = null;
    try {
      const rawText = await res.text();
      if (rawText) {
        data = JSON.parse(rawText);
      }
    } catch {
      data = null;
    }

    if (!res.ok) {
      const errObj = data && typeof data === 'object' ? data.error || {} : {};
      const message =
        typeof errObj.message === 'string' && errObj.message
          ? errObj.message
          : fallbackErrorMessage(res.status);
      const code =
        typeof errObj.code === 'string' && errObj.code
          ? errObj.code
          : 'HTTP_ERROR';
      throw new ApiError(message, { status: res.status, code, data });
    }

    return data;
  }

  return {
    /** POST /api/auth : 合言葉の役割確認（organizer / master） */
    auth(passcode) {
      return request('POST', '/auth', { auth: true, passcode });
    },

    /** GET /api/events : 全ページ一覧（マスター） */
    listEvents(passcode) {
      return request('GET', '/events', { auth: true, passcode });
    },

    /** POST /api/events : イベント新規作成・次回作成（幹事） */
    createEvent(payload, passcode) {
      return request('POST', '/events', { body: payload, auth: true, passcode });
    },

    /** GET /api/events/:id : イベント・候補日・参加者・回答・希望取得（公開） */
    getEvent(eventId) {
      return request('GET', `/events/${encodeURIComponent(eventId)}`);
    },

    /** PATCH /api/events/:id : イベント名・決定日・開催メモ更新（幹事） */
    updateEvent(eventId, payload, passcode) {
      return request('PATCH', `/events/${encodeURIComponent(eventId)}`, {
        body: payload,
        auth: true,
        passcode,
      });
    },

    /** PUT /api/events/:id/dates : 候補日の追加・メモ更新・削除（幹事） */
    updateDates(eventId, payload, passcode) {
      return request('PUT', `/events/${encodeURIComponent(eventId)}/dates`, {
        body: payload,
        auth: true,
        passcode,
      });
    },

    /** POST /api/events/:id/participants : 参加者新規登録と日程回答（公開） */
    createParticipant(eventId, payload) {
      return request(
        'POST',
        `/events/${encodeURIComponent(eventId)}/participants`,
        { body: payload },
      );
    },

    /** PUT /api/events/:id/participants/:pid : 参加者の日程回答全置換（公開） */
    updateParticipantAnswers(eventId, participantId, answers, dateComment) {
      const body = { answers };
      if (dateComment !== undefined) {
        body.dateComment = dateComment;
      }
      return request(
        'PUT',
        `/events/${encodeURIComponent(eventId)}/participants/${encodeURIComponent(participantId)}`,
        { body },
      );
    },

    /** DELETE /api/events/:id/participants/:pid : 参加者氏名と回答を削除（幹事） */
    deleteParticipant(eventId, participantId, passcode) {
      return request(
        'DELETE',
        `/events/${encodeURIComponent(eventId)}/participants/${encodeURIComponent(participantId)}`,
        { auth: true, passcode },
      );
    },

    /** DELETE /api/events/:id : イベントを削除（幹事） */
    deleteEvent(eventId, passcode) {
      return request('DELETE', `/events/${encodeURIComponent(eventId)}`, {
        auth: true,
        passcode,
      });
    },

    /** PUT /api/events/:id/choices : 希望タブ名と選択肢の更新（幹事） */
    updateChoices(eventId, payload, passcode) {
      return request('PUT', `/events/${encodeURIComponent(eventId)}/choices`, {
        body: payload,
        auth: true,
        passcode,
      });
    },

    /** PUT /api/events/:id/participants/:pid/choices : 参加者の希望回答全置換（公開） */
    updateParticipantChoices(eventId, participantId, answers, wishComment) {
      const body = { answers };
      if (wishComment !== undefined) {
        body.wishComment = wishComment;
      }
      return request(
        'PUT',
        `/events/${encodeURIComponent(eventId)}/participants/${encodeURIComponent(participantId)}/choices`,
        { body },
      );
    },

    /** PUT /api/events/:id/line-share : LINE送信文言をイベントへ保存（公開） */
    updateLineShareText(eventId, { tab, text }) {
      return request(
        'PUT',
        `/events/${encodeURIComponent(eventId)}/line-share`,
        { body: { tab, text } },
      );
    },
  };
}

export const api = createApiClient();
