/**
 * ITuDoco（日程調整掲示板）入力検証モジュール
 * 設計書 §7, §8, §10A および SPEC-002, ADR-003, ADR-005 準拠
 */

export const LIMITS = Object.freeze({
  TITLE_MAX: 60,
  DATE_MEMO_MAX: 30,
  NAME_MAX: 20,
  COMMENT_MAX: 100,
  RECORD_MEMO_MAX: 2000,
  CANDIDATE_DATES_MAX: 60,
  PARTICIPANTS_MAX: 50,
  BODY_MAX_BYTES: 128 * 1024,
  CHOICE_TITLE_MAX: 10,
  CHOICES_MAX: 20,
  CHOICE_LABEL_MAX: 30,
  CHOICE_MEMO_MAX: 50,
  CHOICE_URL_MAX: 500,
});

const textEncoder = new TextEncoder();

function charLength(str) {
  return [...str].length;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message, code = 'INVALID_INPUT') {
  return { ok: false, error: { code, message } };
}

function ok(value) {
  return { ok: true, value };
}

/**
 * 氏名を NFKC 正規化・全空白除去・小文字化して一意判定キーを生成する
 */
export function normalizeNameKey(name) {
  if (typeof name !== 'string') {
    return '';
  }
  return name.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

/**
 * リクエスト本文の UTF-8 バイト長が上限（32KB）以内かを検証する
 */
export function checkBodySize(rawText, maxBytes = LIMITS.BODY_MAX_BYTES) {
  if (typeof rawText !== 'string') {
    return fail('リクエスト本文が不正です');
  }
  const byteLength = textEncoder.encode(rawText).byteLength;
  if (byteLength > maxBytes) {
    return fail('リクエスト本文が大きすぎます', 'BODY_TOO_LARGE');
  }
  return { ok: true, byteLength };
}

/**
 * Request から本文を読み取り、32KB上限と JSON 構文を検証して返す
 */
export async function readJsonBody(request, maxBytes = LIMITS.BODY_MAX_BYTES) {
  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      status: 400,
      error: { code: 'INVALID_BODY', message: 'リクエスト本文の読み取りに失敗しました' },
    };
  }
  const sizeCheck = checkBodySize(rawText, maxBytes);
  if (!sizeCheck.ok) {
    return { ok: false, status: 400, error: sizeCheck.error };
  }
  try {
    const data = JSON.parse(rawText);
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      status: 400,
      error: { code: 'INVALID_JSON', message: 'JSONの形式が正しくありません' },
    };
  }
}

/**
 * YYYY-MM-DD 形式かつ実在する日付かを UTC 基準で検証する
 */
export function isValidYmd(ymd) {
  if (typeof ymd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return false;
  }
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * http:// または https:// で始まる安全な URL（500字以内）かを検証する
 */
export function isSafeHttpUrl(url) {
  if (typeof url !== 'string' || url.length === 0) {
    return false;
  }
  if (charLength(url) > LIMITS.CHOICE_URL_MAX) {
    return false;
  }
  if (url !== url.trim()) {
    return false;
  }
  if (!/^https?:\/\//i.test(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 回答ステータス（1=〇, 2=△, 3=×, null=未選択）を検証する
 */
export function isValidStatus(status) {
  return status === null || status === 1 || status === 2 || status === 3;
}

function validateCandidateDateItem(item) {
  if (!isPlainObject(item)) {
    return fail('候補日の形式が不正です');
  }
  if (!isValidYmd(item.date)) {
    return fail('候補日は実在する YYYY-MM-DD 形式で指定してください');
  }
  const memo = item.memo === undefined || item.memo === null ? '' : item.memo;
  if (typeof memo !== 'string') {
    return fail('日付メモは文字列で指定してください');
  }
  if (charLength(memo) > LIMITS.DATE_MEMO_MAX) {
    return fail(`日付メモは${LIMITS.DATE_MEMO_MAX}文字以内で入力してください`);
  }
  return ok({ date: item.date, memo });
}

function validateAnswerList(rawAnswers) {
  if (!Array.isArray(rawAnswers)) {
    return fail('回答一覧は配列で指定してください');
  }
  if (rawAnswers.length > LIMITS.CANDIDATE_DATES_MAX) {
    return fail(`回答件数は${LIMITS.CANDIDATE_DATES_MAX}件以内で指定してください`);
  }
  const seen = new Set();
  const normalized = [];
  for (const item of rawAnswers) {
    if (!isPlainObject(item)) {
      return fail('回答の形式が不正です');
    }
    if (!isValidYmd(item.date)) {
      return fail('回答の日付が不正です');
    }
    if (seen.has(item.date)) {
      return fail('同じ日付の回答が重複しています');
    }
    seen.add(item.date);

    const status = item.status === undefined ? null : item.status;
    if (!isValidStatus(status)) {
      return fail('回答の記号は 1, 2, 3 または null で指定してください');
    }
    const comment = item.comment === undefined || item.comment === null ? '' : item.comment;
    if (typeof comment !== 'string') {
      return fail('コメントは文字列で指定してください');
    }
    if (charLength(comment) > LIMITS.COMMENT_MAX) {
      return fail(`コメントは${LIMITS.COMMENT_MAX}文字以内で入力してください`);
    }
    normalized.push({ date: item.date, status, comment });
  }
  return ok(normalized);
}

function validateChoiceFields(item, requireId) {
  if (!isPlainObject(item)) {
    return fail('選択肢の形式が不正です');
  }
  let id;
  if (requireId) {
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      return fail('選択肢IDを指定してください');
    }
    id = item.id.trim();
  }
  if (typeof item.label !== 'string') {
    return fail('選択肢の名称を入力してください');
  }
  const label = item.label.trim();
  if (label.length === 0 || charLength(label) > LIMITS.CHOICE_LABEL_MAX) {
    return fail(`選択肢の名称は1〜${LIMITS.CHOICE_LABEL_MAX}文字で入力してください`);
  }
  const memo = item.memo === undefined || item.memo === null ? '' : item.memo;
  if (typeof memo !== 'string' || charLength(memo) > LIMITS.CHOICE_MEMO_MAX) {
    return fail(`選択肢のメモは${LIMITS.CHOICE_MEMO_MAX}文字以内で入力してください`);
  }
  const rawUrl = item.url === undefined || item.url === null ? '' : item.url;
  if (typeof rawUrl !== 'string') {
    return fail('URLは文字列で指定してください');
  }
  const url = rawUrl.trim();
  if (url.length > 0 && !isSafeHttpUrl(url)) {
    return fail(`URLは http:// または https:// で始まる${LIMITS.CHOICE_URL_MAX}文字以内の形式で入力してください`);
  }
  return ok(requireId ? { id, label, memo, url } : { label, memo, url });
}

/**
 * POST /api/events 入力検証
 */
export function validateCreateEvent(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }
  if (typeof body.title !== 'string') {
    return fail('イベント名を入力してください');
  }
  const title = body.title.trim();
  if (title.length === 0 || charLength(title) > LIMITS.TITLE_MAX) {
    return fail(`イベント名は1〜${LIMITS.TITLE_MAX}文字で入力してください`);
  }
  if (!Array.isArray(body.dates) || body.dates.length === 0) {
    return fail('候補日を1日以上選択してください');
  }
  if (body.dates.length > LIMITS.CANDIDATE_DATES_MAX) {
    return fail(`候補日は${LIMITS.CANDIDATE_DATES_MAX}日以内で選択してください`);
  }
  const seenDates = new Set();
  const dates = [];
  for (const raw of body.dates) {
    const res = validateCandidateDateItem(raw);
    if (!res.ok) {
      return res;
    }
    if (seenDates.has(res.value.date)) {
      return fail('同じ候補日が重複しています');
    }
    seenDates.add(res.value.date);
    dates.push(res.value);
  }

  let prevEventId = null;
  if (body.prevEventId !== undefined && body.prevEventId !== null && body.prevEventId !== '') {
    if (typeof body.prevEventId !== 'string' || body.prevEventId.length > 64) {
      return fail('前回イベントIDの形式が不正です');
    }
    prevEventId = body.prevEventId;
  }

  return ok({ title, dates, prevEventId });
}

/**
 * PATCH /api/events/:id 入力検証
 */
export function validatePatchEvent(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }
  const result = {};
  let hasField = false;

  if (Object.hasOwn(body, 'title')) {
    hasField = true;
    if (typeof body.title !== 'string') {
      return fail('イベント名は文字列で入力してください');
    }
    const title = body.title.trim();
    if (title.length === 0 || charLength(title) > LIMITS.TITLE_MAX) {
      return fail(`イベント名は1〜${LIMITS.TITLE_MAX}文字で入力してください`);
    }
    result.title = title;
  }

  if (Object.hasOwn(body, 'decidedDate')) {
    hasField = true;
    if (body.decidedDate === null || body.decidedDate === '') {
      result.decidedDate = null;
    } else if (isValidYmd(body.decidedDate)) {
      result.decidedDate = body.decidedDate;
    } else {
      return fail('決定日は YYYY-MM-DD 形式または空で指定してください');
    }
  }

  if (Object.hasOwn(body, 'recordMemo')) {
    hasField = true;
    const recordMemo = body.recordMemo === null ? '' : body.recordMemo;
    if (typeof recordMemo !== 'string' || charLength(recordMemo) > LIMITS.RECORD_MEMO_MAX) {
      return fail(`開催メモは${LIMITS.RECORD_MEMO_MAX}文字以内で入力してください`);
    }
    result.recordMemo = recordMemo;
  }

  if (!hasField) {
    return fail('更新項目を1つ以上指定してください');
  }
  return ok(result);
}

/**
 * PUT /api/events/:id/dates 入力検証
 */
export function validateUpdateDates(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }
  const rawAdd = body.add === undefined ? [] : body.add;
  const rawUpdate = body.update === undefined ? [] : body.update;
  const rawRemove = body.remove === undefined ? [] : body.remove;

  if (!Array.isArray(rawAdd) || !Array.isArray(rawUpdate) || !Array.isArray(rawRemove)) {
    return fail('add, update, remove は配列で指定してください');
  }
  if (rawAdd.length > LIMITS.CANDIDATE_DATES_MAX) {
    return fail(`追加する候補日は${LIMITS.CANDIDATE_DATES_MAX}日以内で指定してください`);
  }

  const addSeen = new Set();
  const add = [];
  for (const item of rawAdd) {
    const res = validateCandidateDateItem(item);
    if (!res.ok) {
      return res;
    }
    if (addSeen.has(res.value.date)) {
      return fail('追加する候補日が重複しています');
    }
    addSeen.add(res.value.date);
    add.push(res.value);
  }

  const update = [];
  for (const item of rawUpdate) {
    const res = validateCandidateDateItem(item);
    if (!res.ok) {
      return res;
    }
    update.push(res.value);
  }

  const remove = [];
  for (const date of rawRemove) {
    if (!isValidYmd(date)) {
      return fail('削除する候補日の形式が不正です');
    }
    remove.push(date);
  }

  return ok({ add, update, remove });
}

function validateChoiceAnswerList(rawAnswers) {
  if (!Array.isArray(rawAnswers)) {
    return fail('回答一覧は配列で指定してください');
  }
  if (rawAnswers.length > LIMITS.CHOICES_MAX) {
    return fail(`回答件数は${LIMITS.CHOICES_MAX}件以内で指定してください`);
  }

  const seen = new Set();
  const answers = [];
  for (const item of rawAnswers) {
    if (!isPlainObject(item)) {
      return fail('回答の形式が不正です');
    }
    if (typeof item.choiceId !== 'string' || item.choiceId.trim().length === 0) {
      return fail('選択肢IDが不正です');
    }
    const choiceId = item.choiceId.trim();
    if (seen.has(choiceId)) {
      return fail('同じ選択肢の回答が重複しています');
    }
    seen.add(choiceId);

    const status = item.status === undefined ? null : item.status;
    if (!isValidStatus(status)) {
      return fail('回答の記号は 1, 2, 3 または null で指定してください');
    }
    const comment = item.comment === undefined || item.comment === null ? '' : item.comment;
    if (typeof comment !== 'string' || charLength(comment) > LIMITS.COMMENT_MAX) {
      return fail(`コメントは${LIMITS.COMMENT_MAX}文字以内で入力してください`);
    }
    answers.push({ choiceId, status, comment });
  }
  return ok(answers);
}

/**
 * POST /api/events/:id/participants 入力検証
 */
export function validateCreateParticipant(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }
  if (typeof body.name !== 'string') {
    return fail('氏名を入力してください');
  }
  const name = body.name.trim();
  const nameKey = normalizeNameKey(name);
  if (name.length === 0 || nameKey.length === 0 || charLength(name) > LIMITS.NAME_MAX) {
    return fail(`氏名は1〜${LIMITS.NAME_MAX}文字で入力してください`);
  }

  const rawAnswers = body.answers === undefined ? [] : body.answers;
  const answersRes = validateAnswerList(rawAnswers);
  if (!answersRes.ok) {
    return answersRes;
  }

  const rawChoiceAnswers = body.choiceAnswers === undefined ? [] : body.choiceAnswers;
  const choiceAnswersRes = validateChoiceAnswerList(rawChoiceAnswers);
  if (!choiceAnswersRes.ok) {
    return choiceAnswersRes;
  }

  const dateComment =
    body.dateComment === undefined || body.dateComment === null ? '' : body.dateComment;
  if (typeof dateComment !== 'string') {
    return fail('コメントは文字列で指定してください');
  }

  const wishComment =
    body.wishComment === undefined || body.wishComment === null ? '' : body.wishComment;
  if (typeof wishComment !== 'string') {
    return fail('コメントは文字列で指定してください');
  }

  return ok({
    name,
    nameKey,
    answers: answersRes.value,
    choiceAnswers: choiceAnswersRes.value,
    dateComment,
    wishComment,
  });
}

/**
 * PUT /api/events/:id/participants/:pid 入力検証
 */
export function validateUpdateAnswers(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }
  const answersRes = validateAnswerList(body.answers);
  if (!answersRes.ok) {
    return answersRes;
  }
  const result = { answers: answersRes.value };
  if (Object.hasOwn(body, 'dateComment')) {
    const dateComment = body.dateComment === null ? '' : body.dateComment;
    if (typeof dateComment !== 'string') {
      return fail('コメントは文字列で指定してください');
    }
    result.dateComment = dateComment;
  }
  return ok(result);
}

/**
 * PUT /api/events/:id/choices 入力検証
 */
export function validateUpdateChoices(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }

  let title;
  if (Object.hasOwn(body, 'title') && body.title !== undefined) {
    if (typeof body.title !== 'string') {
      return fail('希望タブ名は文字列で入力してください');
    }
    const trimmed = body.title.trim();
    if (trimmed.length === 0 || charLength(trimmed) > LIMITS.CHOICE_TITLE_MAX) {
      return fail(`希望タブ名は1〜${LIMITS.CHOICE_TITLE_MAX}文字で入力してください`);
    }
    title = trimmed;
  }

  const rawAdd = body.add === undefined ? [] : body.add;
  const rawUpdate = body.update === undefined ? [] : body.update;
  const rawRemove = body.remove === undefined ? [] : body.remove;

  if (!Array.isArray(rawAdd) || !Array.isArray(rawUpdate) || !Array.isArray(rawRemove)) {
    return fail('add, update, remove は配列で指定してください');
  }
  if (rawAdd.length > LIMITS.CHOICES_MAX) {
    return fail(`選択肢は${LIMITS.CHOICES_MAX}件以内で指定してください`);
  }

  const add = [];
  for (const item of rawAdd) {
    const res = validateChoiceFields(item, false);
    if (!res.ok) {
      return res;
    }
    add.push(res.value);
  }

  const update = [];
  for (const item of rawUpdate) {
    const res = validateChoiceFields(item, true);
    if (!res.ok) {
      return res;
    }
    update.push(res.value);
  }

  const remove = [];
  for (const id of rawRemove) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      return fail('削除する選択肢IDが不正です');
    }
    remove.push(id.trim());
  }

  return ok({ title, add, update, remove });
}

/**
 * PUT /api/events/:id/participants/:pid/choices 入力検証
 */
export function validateUpdateChoiceAnswers(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }
  const answersRes = validateChoiceAnswerList(body.answers);
  if (!answersRes.ok) {
    return answersRes;
  }
  const result = { answers: answersRes.value };
  if (Object.hasOwn(body, 'wishComment')) {
    const wishComment = body.wishComment === null ? '' : body.wishComment;
    if (typeof wishComment !== 'string') {
      return fail('コメントは文字列で指定してください');
    }
    result.wishComment = wishComment;
  }
  return ok(result);
}

/**
 * PUT /api/events/:id/line-share 入力検証
 */
export function validateUpdateLineShare(body) {
  if (!isPlainObject(body)) {
    return fail('リクエスト形式が不正です');
  }
  const tab = body.tab === 'wish' ? 'wish' : body.tab === 'event' ? 'event' : null;
  if (!tab) {
    return fail('タブ指定は event または wish で指定してください');
  }
  if (body.text !== null && typeof body.text !== 'string') {
    return fail('LINE送信文言は文字列または null で指定してください');
  }
  return ok({ tab, text: body.text });
}
