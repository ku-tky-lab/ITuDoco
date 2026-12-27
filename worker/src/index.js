/**
 * ITuDoco（日程調整掲示板）Cloudflare Workers API エントリーポイント
 * 設計書 §3, §4, §7, §8, §10A および SPEC-002, SPEC-003, SPEC-004, SPEC-009, ADR-003, ADR-005 準拠
 */

import { authenticateRequest, requireRole } from './auth.js';
import {
  LIMITS,
  readJsonBody,
  validateCreateEvent,
  validatePatchEvent,
  validateUpdateDates,
  validateCreateParticipant,
  validateUpdateAnswers,
  validateUpdateChoices,
  validateUpdateChoiceAnswers,
  validateUpdateLineShare,
} from './validate.js';

const CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const CORS_ALLOW_HEADERS = 'Content-Type, Authorization';

/**
 * UUID v4（16バイト）を base64url 22文字に変換して一意IDを生成する（設計書 §4）
 */
function newId() {
  const hex = crypto.randomUUID().replaceAll('-', '');
  const bytes = hex.match(/../g).map((h) => parseInt(h, 16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/**
 * CORS 検証とヘッダ生成
 * env.ALLOWED_ORIGIN と完全一致する Origin のみ許可する
 */
function evaluateCors(request, env) {
  const origin = request.headers.get('Origin');
  const allowedOrigin = typeof env?.ALLOWED_ORIGIN === 'string' ? env.ALLOWED_ORIGIN.trim() : '';

  if (request.method === 'OPTIONS') {
    if (!origin || !allowedOrigin || origin !== allowedOrigin) {
      return {
        forbidden: true,
        headers: {},
      };
    }
    return {
      preflight: true,
      headers: {
        'Access-Control-Allow-Origin': allowedOrigin,
        'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
        'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      },
    };
  }

  if (origin) {
    if (!allowedOrigin || origin !== allowedOrigin) {
      return {
        forbidden: true,
        headers: {},
      };
    }
    return {
      forbidden: false,
      headers: {
        'Access-Control-Allow-Origin': allowedOrigin,
        Vary: 'Origin',
      },
    };
  }

  return {
    forbidden: false,
    headers: {
      Vary: 'Origin',
    },
  };
}

function jsonRes(payload, status, corsHeaders) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
    },
  });
}

function errorRes(status, code, message, corsHeaders, extra = {}) {
  return jsonRes(
    {
      error: {
        code,
        message,
        ...extra,
      },
    },
    status,
    corsHeaders,
  );
}

function safeDecodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * イベント詳細（候補日・参加者・日程回答・希望タブ・希望回答・前回イベント参照）を取得する
 */
async function fetchEventDetail(db, eventId) {
  const eventRow = await db
    .prepare(
      `SELECT id, title, decided_date, record_memo, prev_event_id, choice_title,
              line_share_text, wish_line_share_text, created_at, updated_at
       FROM events
       WHERE id = ?`,
    )
    .bind(eventId)
    .first();

  if (!eventRow) {
    return null;
  }

  const queries = [
    db
      .prepare('SELECT date, memo FROM candidate_dates WHERE event_id = ? ORDER BY date ASC')
      .bind(eventId),
    db
      .prepare(
        'SELECT id, name, position, date_comment, wish_comment, updated_at FROM participants WHERE event_id = ? ORDER BY position ASC, rowid ASC',
      )
      .bind(eventId),
    db
      .prepare('SELECT participant_id, date, status, comment FROM answers WHERE event_id = ? ORDER BY date ASC')
      .bind(eventId),
    db
      .prepare(
        'SELECT id, label, memo, url, position FROM choices WHERE event_id = ? ORDER BY position ASC, rowid ASC',
      )
      .bind(eventId),
    db
      .prepare(
        `SELECT ca.participant_id, ca.choice_id, ca.status, ca.comment
         FROM choice_answers ca
         INNER JOIN choices c ON c.id = ca.choice_id
         WHERE c.event_id = ?
         ORDER BY c.position ASC, c.rowid ASC`,
      )
      .bind(eventId),
  ];

  if (eventRow.prev_event_id) {
    queries.push(
      db.prepare('SELECT id, title FROM events WHERE id = ?').bind(eventRow.prev_event_id),
    );
  }

  const results = await db.batch(queries);
  const datesRows = results[0]?.results ?? [];
  const participantRows = results[1]?.results ?? [];
  const answerRows = results[2]?.results ?? [];
  const choiceRows = results[3]?.results ?? [];
  const choiceAnswerRows = results[4]?.results ?? [];
  const prevRow = eventRow.prev_event_id ? (results[5]?.results?.[0] ?? null) : null;

  const answersByParticipant = new Map();
  for (const row of answerRows) {
    let list = answersByParticipant.get(row.participant_id);
    if (!list) {
      list = [];
      answersByParticipant.set(row.participant_id, list);
    }
    list.push({
      date: row.date,
      status: row.status === null ? null : Number(row.status),
      comment: row.comment,
    });
  }

  const choiceAnswersByParticipant = new Map();
  for (const row of choiceAnswerRows) {
    let list = choiceAnswersByParticipant.get(row.participant_id);
    if (!list) {
      list = [];
      choiceAnswersByParticipant.set(row.participant_id, list);
    }
    list.push({
      choiceId: row.choice_id,
      status: row.status === null ? null : Number(row.status),
      comment: row.comment,
    });
  }

  return {
    id: eventRow.id,
    title: eventRow.title,
    decidedDate: eventRow.decided_date ?? null,
    recordMemo: eventRow.record_memo ?? '',
    prevEvent: prevRow ? { id: prevRow.id, title: prevRow.title } : null,
    choiceTitle: eventRow.choice_title ?? '希望',
    lineShareText: eventRow.line_share_text ?? null,
    wishLineShareText: eventRow.wish_line_share_text ?? null,
    createdAt: eventRow.created_at,
    updatedAt: eventRow.updated_at,
    dates: datesRows.map((d) => ({
      date: d.date,
      memo: d.memo ?? '',
    })),
    participants: participantRows.map((p) => ({
      id: p.id,
      name: p.name,
      position: Number(p.position),
      dateComment: p.date_comment ?? '',
      wishComment: p.wish_comment ?? '',
      updatedAt: p.updated_at,
      answers: answersByParticipant.get(p.id) ?? [],
      choiceAnswers: choiceAnswersByParticipant.get(p.id) ?? [],
    })),
    choices: choiceRows.map((c) => ({
      id: c.id,
      label: c.label,
      memo: c.memo ?? '',
      url: c.url ?? '',
      position: Number(c.position),
    })),
  };
}

/**
 * 1. POST /api/auth
 */
async function handleAuth(request, env, corsHeaders) {
  const authResult = await authenticateRequest(request, env);
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }
  return jsonRes({ role: authResult.role }, 200, corsHeaders);
}

/**
 * 2. GET /api/events（マスター権限）
 */
async function handleListEvents(request, env, corsHeaders) {
  const authResult = await requireRole(request, env, 'master');
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }

  const queryRes = await env.DB.prepare(
    `SELECT
       e.id,
       e.title,
       e.decided_date,
       e.record_memo,
       e.prev_event_id,
       e.choice_title,
       e.created_at,
       e.updated_at,
       (SELECT MIN(cd.date) FROM candidate_dates cd WHERE cd.event_id = e.id) AS min_date,
       (SELECT MAX(cd.date) FROM candidate_dates cd WHERE cd.event_id = e.id) AS max_date,
       (SELECT COUNT(*) FROM candidate_dates cd WHERE cd.event_id = e.id) AS date_count,
       (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id) AS participant_count
     FROM events e
     ORDER BY e.created_at DESC, e.rowid DESC`,
  ).all();

  const events = (queryRes.results ?? []).map((row) => ({
    id: row.id,
    title: row.title,
    decidedDate: row.decided_date ?? null,
    recordMemo: row.record_memo ?? '',
    prevEventId: row.prev_event_id ?? null,
    choiceTitle: row.choice_title ?? '希望',
    minDate: row.min_date ?? null,
    maxDate: row.max_date ?? null,
    dateCount: Number(row.date_count ?? 0),
    participantCount: Number(row.participant_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  return jsonRes({ events }, 200, corsHeaders);
}

/**
 * 3. POST /api/events（幹事/マスター権限）
 */
async function handleCreateEvent(request, env, corsHeaders) {
  const authResult = await requireRole(request, env, 'organizer');
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }

  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validateCreateEvent(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const { title, dates, prevEventId } = validated.value;
  let prevParticipants = [];

  if (prevEventId) {
    const prevEvent = await env.DB.prepare('SELECT id FROM events WHERE id = ?')
      .bind(prevEventId)
      .first();
    if (!prevEvent) {
      return errorRes(404, 'EVENT_NOT_FOUND', '前回のイベントが見つかりませんでした', corsHeaders);
    }
    const prevPartRes = await env.DB.prepare(
      'SELECT name, name_key, position FROM participants WHERE event_id = ? ORDER BY position ASC, rowid ASC',
    )
      .bind(prevEventId)
      .all();
    prevParticipants = (prevPartRes.results ?? []).slice(0, LIMITS.PARTICIPANTS_MAX);
  }

  const eventId = newId();
  const nowIso = new Date().toISOString();
  const statements = [
    env.DB.prepare(
      `INSERT INTO events (id, title, decided_date, record_memo, prev_event_id, choice_title, created_at, updated_at)
       VALUES (?, ?, NULL, '', ?, '希望', ?, ?)`,
    ).bind(eventId, title, prevEventId, nowIso, nowIso),
  ];

  for (const item of dates) {
    statements.push(
      env.DB.prepare('INSERT INTO candidate_dates (event_id, date, memo) VALUES (?, ?, ?)').bind(
        eventId,
        item.date,
        item.memo,
      ),
    );
  }

  // 次回作成時は前回の参加者氏名を position 順でコピーする（回答・希望はコピーしない）
  for (let i = 0; i < prevParticipants.length; i++) {
    const p = prevParticipants[i];
    statements.push(
      env.DB.prepare(
        `INSERT INTO participants (id, event_id, name, name_key, position, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(newId(), eventId, p.name, p.name_key, i, nowIso),
    );
  }

  await env.DB.batch(statements);
  return jsonRes({ id: eventId }, 201, corsHeaders);
}

/**
 * 4. GET /api/events/:id（公開）
 */
async function handleGetEvent(env, eventId, corsHeaders) {
  const detail = await fetchEventDetail(env.DB, eventId);
  if (!detail) {
    return errorRes(404, 'EVENT_NOT_FOUND', 'イベントが見つかりませんでした', corsHeaders);
  }
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * 5. PATCH /api/events/:id（幹事/マスター権限）
 */
async function handlePatchEvent(request, env, eventId, corsHeaders) {
  const authResult = await requireRole(request, env, 'organizer');
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }

  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validatePatchEvent(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const existing = await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(eventId).first();
  if (!existing) {
    return errorRes(404, 'EVENT_NOT_FOUND', 'イベントが見つかりませんでした', corsHeaders);
  }

  const patch = validated.value;
  if (Object.hasOwn(patch, 'decidedDate') && patch.decidedDate !== null) {
    const candidate = await env.DB.prepare(
      'SELECT date FROM candidate_dates WHERE event_id = ? AND date = ?',
    )
      .bind(eventId, patch.decidedDate)
      .first();
    if (!candidate) {
      return errorRes(
        400,
        'INVALID_DECIDED_DATE',
        '決定日は候補日の中から選択してください',
        corsHeaders,
      );
    }
  }

  const setClauses = [];
  const params = [];
  if (Object.hasOwn(patch, 'title')) {
    setClauses.push('title = ?');
    params.push(patch.title);
  }
  if (Object.hasOwn(patch, 'decidedDate')) {
    setClauses.push('decided_date = ?');
    params.push(patch.decidedDate);
  }
  if (Object.hasOwn(patch, 'recordMemo')) {
    setClauses.push('record_memo = ?');
    params.push(patch.recordMemo);
  }
  const nowIso = new Date().toISOString();
  setClauses.push('updated_at = ?');
  params.push(nowIso, eventId);

  await env.DB.batch([
    env.DB.prepare(`UPDATE events SET ${setClauses.join(', ')} WHERE id = ?`).bind(...params),
  ]);

  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * 6. PUT /api/events/:id/dates（幹事/マスター権限）
 */
async function handleUpdateDates(request, env, eventId, corsHeaders) {
  const authResult = await requireRole(request, env, 'organizer');
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }

  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validateUpdateDates(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const eventRow = await env.DB.prepare('SELECT id, decided_date FROM events WHERE id = ?')
    .bind(eventId)
    .first();
  if (!eventRow) {
    return errorRes(404, 'EVENT_NOT_FOUND', 'イベントが見つかりませんでした', corsHeaders);
  }

  const existingDatesRes = await env.DB.prepare(
    'SELECT date FROM candidate_dates WHERE event_id = ?',
  )
    .bind(eventId)
    .all();

  const existingSet = new Set((existingDatesRes.results ?? []).map((r) => r.date));
  const { add, update, remove } = validated.value;
  const removeSet = new Set(remove);

  // DB既存件数と合算して最終的な候補日集合を算出する
  const finalSet = new Set();
  for (const d of existingSet) {
    if (!removeSet.has(d)) {
      finalSet.add(d);
    }
  }
  for (const item of add) {
    finalSet.add(item.date);
  }

  if (finalSet.size < 1) {
    return errorRes(400, 'MIN_DATES_REQUIRED', '候補日は最低1日残してください', corsHeaders);
  }
  if (finalSet.size > LIMITS.CANDIDATE_DATES_MAX) {
    return errorRes(
      400,
      'MAX_DATES_EXCEEDED',
      `候補日は${LIMITS.CANDIDATE_DATES_MAX}日以内にしてください`,
      corsHeaders,
    );
  }

  const shouldClearDecidedDate =
    eventRow.decided_date !== null && !finalSet.has(eventRow.decided_date);
  const nowIso = new Date().toISOString();
  const statements = [];

  for (const date of removeSet) {
    statements.push(
      env.DB.prepare('DELETE FROM candidate_dates WHERE event_id = ? AND date = ?').bind(
        eventId,
        date,
      ),
    );
  }

  for (const item of add) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO candidate_dates (event_id, date, memo)
         VALUES (?, ?, ?)
         ON CONFLICT(event_id, date) DO UPDATE SET memo = excluded.memo`,
      ).bind(eventId, item.date, item.memo),
    );
  }

  for (const item of update) {
    statements.push(
      env.DB.prepare('UPDATE candidate_dates SET memo = ? WHERE event_id = ? AND date = ?').bind(
        item.memo,
        eventId,
        item.date,
      ),
    );
  }

  if (shouldClearDecidedDate) {
    statements.push(
      env.DB.prepare('UPDATE events SET decided_date = NULL, updated_at = ? WHERE id = ?').bind(
        nowIso,
        eventId,
      ),
    );
  } else {
    statements.push(
      env.DB.prepare('UPDATE events SET updated_at = ? WHERE id = ?').bind(nowIso, eventId),
    );
  }

  await env.DB.batch(statements);
  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * 7. POST /api/events/:id/participants（公開）
 */
async function handleCreateParticipant(request, env, eventId, corsHeaders) {
  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validateCreateParticipant(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const eventRow = await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(eventId).first();
  if (!eventRow) {
    return errorRes(404, 'EVENT_NOT_FOUND', 'イベントが見つかりませんでした', corsHeaders);
  }

  const { name, nameKey, answers, choiceAnswers, dateComment, wishComment } = validated.value;

  // 既存参加者・重複・候補日・選択肢を一括取得する
  const [dupRes, statsRes, datesRes, choicesRes] = await env.DB.batch([
    env.DB.prepare('SELECT id FROM participants WHERE event_id = ? AND name_key = ?').bind(
      eventId,
      nameKey,
    ),
    env.DB.prepare(
      'SELECT COUNT(*) AS count, COALESCE(MAX(position), -1) AS max_pos FROM participants WHERE event_id = ?',
    ).bind(eventId),
    env.DB.prepare('SELECT date FROM candidate_dates WHERE event_id = ?').bind(eventId),
    env.DB.prepare('SELECT id FROM choices WHERE event_id = ?').bind(eventId),
  ]);

  const existingParticipant = dupRes?.results?.[0] ?? null;
  if (existingParticipant) {
    return errorRes(
      409,
      'NAME_EXISTS',
      '同じ氏名が既に登録されています',
      corsHeaders,
      { participantId: existingParticipant.id },
    );
  }

  const currentCount = Number(statsRes?.results?.[0]?.count ?? 0);
  if (currentCount >= LIMITS.PARTICIPANTS_MAX) {
    return errorRes(
      400,
      'MAX_PARTICIPANTS_EXCEEDED',
      `参加者は${LIMITS.PARTICIPANTS_MAX}人まで登録できます`,
      corsHeaders,
    );
  }

  const nextPosition = Number(statsRes?.results?.[0]?.max_pos ?? -1) + 1;
  const validDates = new Set((datesRes?.results ?? []).map((r) => r.date));
  const validChoiceIds = new Set((choicesRes?.results ?? []).map((r) => r.id));
  const participantId = newId();
  const nowIso = new Date().toISOString();

  const statements = [
    env.DB.prepare(
      `INSERT INTO participants (id, event_id, name, name_key, position, date_comment, wish_comment, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(participantId, eventId, name, nameKey, nextPosition, dateComment, wishComment, nowIso),
  ];

  // 削除済み候補日は無視し、記号未選択(null)＋コメントのみも許容して保存する
  for (const ans of answers) {
    if (!validDates.has(ans.date)) {
      continue;
    }
    if (ans.status === null && ans.comment === '') {
      continue;
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO answers (participant_id, event_id, date, status, comment)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(participantId, eventId, ans.date, ans.status, ans.comment),
    );
  }

  // 希望タブからの新規登録時に choiceAnswers が渡された場合も同時に保存する
  for (const ans of choiceAnswers) {
    if (!validChoiceIds.has(ans.choiceId)) {
      continue;
    }
    if (ans.status === null && ans.comment === '') {
      continue;
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO choice_answers (participant_id, choice_id, status, comment)
         VALUES (?, ?, ?, ?)`,
      ).bind(participantId, ans.choiceId, ans.status, ans.comment),
    );
  }

  statements.push(
    env.DB.prepare('UPDATE events SET updated_at = ? WHERE id = ?').bind(nowIso, eventId),
  );

  try {
    await env.DB.batch(statements);
  } catch (err) {
    // 同時登録による UNIQUE (event_id, name_key) 競合時は 409 を返す
    const raced = await env.DB.prepare(
      'SELECT id FROM participants WHERE event_id = ? AND name_key = ?',
    )
      .bind(eventId, nameKey)
      .first();
    if (raced) {
      return errorRes(
        409,
        'NAME_EXISTS',
        '同じ氏名が既に登録されています',
        corsHeaders,
        { participantId: raced.id },
      );
    }
    throw err;
  }

  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes({ participantId, event: detail }, 201, corsHeaders);
}

/**
 * 8. PUT /api/events/:id/participants/:pid（公開）
 */
async function handleUpdateParticipantAnswers(request, env, eventId, participantId, corsHeaders) {
  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validateUpdateAnswers(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const participantRow = await env.DB.prepare(
    'SELECT id FROM participants WHERE id = ? AND event_id = ?',
  )
    .bind(participantId, eventId)
    .first();
  if (!participantRow) {
    return errorRes(404, 'PARTICIPANT_NOT_FOUND', '参加者が見つかりませんでした', corsHeaders);
  }

  const datesRes = await env.DB.prepare('SELECT date FROM candidate_dates WHERE event_id = ?')
    .bind(eventId)
    .all();
  const validDates = new Set((datesRes.results ?? []).map((r) => r.date));

  const nowIso = new Date().toISOString();
  const statements = [
    env.DB.prepare('DELETE FROM answers WHERE participant_id = ? AND event_id = ?').bind(
      participantId,
      eventId,
    ),
  ];

  // 削除済み候補日は無視し、記号未選択(null)＋コメントのみも許容して全置換する
  for (const ans of validated.value.answers) {
    if (!validDates.has(ans.date)) {
      continue;
    }
    if (ans.status === null && ans.comment === '') {
      continue;
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO answers (participant_id, event_id, date, status, comment)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(participantId, eventId, ans.date, ans.status, ans.comment),
    );
  }

  if (Object.hasOwn(validated.value, 'dateComment')) {
    statements.push(
      env.DB.prepare(
        'UPDATE participants SET date_comment = ?, updated_at = ? WHERE id = ? AND event_id = ?',
      ).bind(validated.value.dateComment, nowIso, participantId, eventId),
    );
  } else {
    statements.push(
      env.DB.prepare('UPDATE participants SET updated_at = ? WHERE id = ? AND event_id = ?').bind(
        nowIso,
        participantId,
        eventId,
      ),
    );
  }
  statements.push(
    env.DB.prepare('UPDATE events SET updated_at = ? WHERE id = ?').bind(nowIso, eventId),
  );

  await env.DB.batch(statements);
  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * 9. DELETE /api/events/:id/participants/:pid（幹事/マスター権限）
 */
async function handleDeleteParticipant(request, env, eventId, participantId, corsHeaders) {
  const authResult = await requireRole(request, env, 'organizer');
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }

  const participantRow = await env.DB.prepare(
    'SELECT id FROM participants WHERE id = ? AND event_id = ?',
  )
    .bind(participantId, eventId)
    .first();
  if (!participantRow) {
    return errorRes(404, 'PARTICIPANT_NOT_FOUND', '参加者が見つかりませんでした', corsHeaders);
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM participants WHERE id = ? AND event_id = ?').bind(
      participantId,
      eventId,
    ),
    env.DB.prepare('UPDATE events SET updated_at = ? WHERE id = ?').bind(nowIso, eventId),
  ]);

  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * 10. DELETE /api/events/:id（幹事/マスター権限）
 */
async function handleDeleteEvent(request, env, eventId, corsHeaders) {
  const authResult = await requireRole(request, env, 'organizer');
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }

  const existing = await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(eventId).first();
  if (!existing) {
    return errorRes(404, 'EVENT_NOT_FOUND', 'イベントが見つかりませんでした', corsHeaders);
  }

  await env.DB.batch([env.DB.prepare('DELETE FROM events WHERE id = ?').bind(eventId)]);
  return jsonRes({ deleted: true, id: eventId }, 200, corsHeaders);
}

/**
 * 11. PUT /api/events/:id/choices（幹事/マスター権限）
 */
async function handleUpdateChoices(request, env, eventId, corsHeaders) {
  const authResult = await requireRole(request, env, 'organizer');
  if (!authResult.ok) {
    return errorRes(authResult.status, authResult.error.code, authResult.error.message, corsHeaders);
  }

  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validateUpdateChoices(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const existing = await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(eventId).first();
  if (!existing) {
    return errorRes(404, 'EVENT_NOT_FOUND', 'イベントが見つかりませんでした', corsHeaders);
  }

  const choicesRes = await env.DB.prepare(
    'SELECT id, position FROM choices WHERE event_id = ? ORDER BY position ASC, rowid ASC',
  )
    .bind(eventId)
    .all();

  const existingRows = choicesRes.results ?? [];
  const existingIds = new Set(existingRows.map((r) => r.id));
  let maxPos = existingRows.length > 0 ? Math.max(...existingRows.map((r) => Number(r.position))) : -1;

  const { title, add, update, remove } = validated.value;
  const removeSet = new Set(remove);

  // 別イベントまたは存在しない選択肢IDへの更新・削除は拒否する（設計書 §10A）
  for (const id of removeSet) {
    if (!existingIds.has(id)) {
      return errorRes(404, 'CHOICE_NOT_FOUND', '指定された選択肢が見つかりませんでした', corsHeaders);
    }
  }
  for (const item of update) {
    if (!existingIds.has(item.id)) {
      return errorRes(404, 'CHOICE_NOT_FOUND', '指定された選択肢が見つかりませんでした', corsHeaders);
    }
  }

  // DB既存件数と合算して上限20件以内かを検証する
  const finalCount = existingIds.size - removeSet.size + add.length;
  if (finalCount > LIMITS.CHOICES_MAX) {
    return errorRes(
      400,
      'MAX_CHOICES_EXCEEDED',
      `選択肢は${LIMITS.CHOICES_MAX}件以内にしてください`,
      corsHeaders,
    );
  }

  const nowIso = new Date().toISOString();
  const statements = [];

  if (title !== undefined) {
    statements.push(
      env.DB.prepare('UPDATE events SET choice_title = ?, updated_at = ? WHERE id = ?').bind(
        title,
        nowIso,
        eventId,
      ),
    );
  } else {
    statements.push(
      env.DB.prepare('UPDATE events SET updated_at = ? WHERE id = ?').bind(nowIso, eventId),
    );
  }

  for (const id of removeSet) {
    statements.push(
      env.DB.prepare('DELETE FROM choices WHERE id = ? AND event_id = ?').bind(id, eventId),
    );
  }

  for (const item of update) {
    if (removeSet.has(item.id)) {
      continue;
    }
    statements.push(
      env.DB.prepare(
        'UPDATE choices SET label = ?, memo = ?, url = ? WHERE id = ? AND event_id = ?',
      ).bind(item.label, item.memo, item.url, item.id, eventId),
    );
  }

  // position は追加順固定（ADR-005）
  for (const item of add) {
    maxPos += 1;
    statements.push(
      env.DB.prepare(
        `INSERT INTO choices (id, event_id, label, memo, url, position)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(newId(), eventId, item.label, item.memo, item.url, maxPos),
    );
  }

  await env.DB.batch(statements);
  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * 12. PUT /api/events/:id/participants/:pid/choices（公開）
 */
async function handleUpdateChoiceAnswers(request, env, eventId, participantId, corsHeaders) {
  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validateUpdateChoiceAnswers(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const participantRow = await env.DB.prepare(
    'SELECT id FROM participants WHERE id = ? AND event_id = ?',
  )
    .bind(participantId, eventId)
    .first();
  if (!participantRow) {
    return errorRes(404, 'PARTICIPANT_NOT_FOUND', '参加者が見つかりませんでした', corsHeaders);
  }

  const answers = validated.value.answers;
  const validChoiceIds = new Set();

  if (answers.length > 0) {
    const requestedIds = answers.map((a) => a.choiceId);
    const placeholders = requestedIds.map(() => '?').join(', ');
    const foundRes = await env.DB.prepare(
      `SELECT id, event_id FROM choices WHERE id IN (${placeholders})`,
    )
      .bind(...requestedIds)
      .all();

    for (const row of foundRes.results ?? []) {
      // 別イベントに属する選択肢IDは拒否する（設計書 §10A）
      if (row.event_id !== eventId) {
        return errorRes(404, 'CHOICE_NOT_FOUND', '指定された選択肢が見つかりませんでした', corsHeaders);
      }
      validChoiceIds.add(row.id);
    }
  }

  const nowIso = new Date().toISOString();
  const statements = [
    env.DB.prepare('DELETE FROM choice_answers WHERE participant_id = ?').bind(participantId),
  ];

  // 削除済みの選択肢は無視し、記号未選択(null)＋コメントのみも許容して全置換する
  for (const ans of answers) {
    if (!validChoiceIds.has(ans.choiceId)) {
      continue;
    }
    if (ans.status === null && ans.comment === '') {
      continue;
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO choice_answers (participant_id, choice_id, status, comment)
         VALUES (?, ?, ?, ?)`,
      ).bind(participantId, ans.choiceId, ans.status, ans.comment),
    );
  }

  if (Object.hasOwn(validated.value, 'wishComment')) {
    statements.push(
      env.DB.prepare(
        'UPDATE participants SET wish_comment = ?, updated_at = ? WHERE id = ? AND event_id = ?',
      ).bind(validated.value.wishComment, nowIso, participantId, eventId),
    );
  } else {
    statements.push(
      env.DB.prepare('UPDATE participants SET updated_at = ? WHERE id = ? AND event_id = ?').bind(
        nowIso,
        participantId,
        eventId,
      ),
    );
  }
  statements.push(
    env.DB.prepare('UPDATE events SET updated_at = ? WHERE id = ?').bind(nowIso, eventId),
  );

  await env.DB.batch(statements);
  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * 13. PUT /api/events/:id/line-share（公開・合言葉不要）
 */
async function handleUpdateLineShare(request, env, eventId, corsHeaders) {
  const bodyRes = await readJsonBody(request);
  if (!bodyRes.ok) {
    return errorRes(bodyRes.status, bodyRes.error.code, bodyRes.error.message, corsHeaders);
  }

  const validated = validateUpdateLineShare(bodyRes.data);
  if (!validated.ok) {
    return errorRes(400, validated.error.code, validated.error.message, corsHeaders);
  }

  const existing = await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(eventId).first();
  if (!existing) {
    return errorRes(404, 'EVENT_NOT_FOUND', 'イベントが見つかりませんでした', corsHeaders);
  }

  const col = validated.value.tab === 'wish' ? 'wish_line_share_text' : 'line_share_text';
  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`UPDATE events SET ${col} = ?, updated_at = ? WHERE id = ?`).bind(
      validated.value.text,
      nowIso,
      eventId,
    ),
  ]);

  const detail = await fetchEventDetail(env.DB, eventId);
  return jsonRes(detail, 200, corsHeaders);
}

/**
 * ルーティング実行
 */
async function routeRequest(request, env, corsHeaders) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const segments = url.pathname.split('/').filter(Boolean);

  // すべてのAPIパスは /api 配下
  if (segments[0] !== 'api') {
    return errorRes(404, 'NOT_FOUND', '指定されたAPIが見つかりませんでした', corsHeaders);
  }

  // /api/auth
  if (segments.length === 2 && segments[1] === 'auth') {
    if (method !== 'POST') {
      return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
    }
    return handleAuth(request, env, corsHeaders);
  }

  // /api/events
  if (segments.length === 2 && segments[1] === 'events') {
    if (method === 'GET') {
      return handleListEvents(request, env, corsHeaders);
    }
    if (method === 'POST') {
      return handleCreateEvent(request, env, corsHeaders);
    }
    return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
  }

  // /api/events/:id
  if (segments.length === 3 && segments[1] === 'events') {
    const eventId = safeDecodeSegment(segments[2]);
    if (!eventId) {
      return errorRes(400, 'INVALID_PATH', 'イベントIDが不正です', corsHeaders);
    }
    if (method === 'GET') {
      return handleGetEvent(env, eventId, corsHeaders);
    }
    if (method === 'PATCH') {
      return handlePatchEvent(request, env, eventId, corsHeaders);
    }
    if (method === 'DELETE') {
      return handleDeleteEvent(request, env, eventId, corsHeaders);
    }
    return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
  }

  // /api/events/:id/dates
  if (segments.length === 4 && segments[1] === 'events' && segments[3] === 'dates') {
    const eventId = safeDecodeSegment(segments[2]);
    if (!eventId) {
      return errorRes(400, 'INVALID_PATH', 'イベントIDが不正です', corsHeaders);
    }
    if (method !== 'PUT') {
      return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
    }
    return handleUpdateDates(request, env, eventId, corsHeaders);
  }

  // /api/events/:id/participants
  if (segments.length === 4 && segments[1] === 'events' && segments[3] === 'participants') {
    const eventId = safeDecodeSegment(segments[2]);
    if (!eventId) {
      return errorRes(400, 'INVALID_PATH', 'イベントIDが不正です', corsHeaders);
    }
    if (method !== 'POST') {
      return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
    }
    return handleCreateParticipant(request, env, eventId, corsHeaders);
  }

  // /api/events/:id/choices
  if (segments.length === 4 && segments[1] === 'events' && segments[3] === 'choices') {
    const eventId = safeDecodeSegment(segments[2]);
    if (!eventId) {
      return errorRes(400, 'INVALID_PATH', 'イベントIDが不正です', corsHeaders);
    }
    if (method !== 'PUT') {
      return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
    }
    return handleUpdateChoices(request, env, eventId, corsHeaders);
  }

  // /api/events/:id/line-share
  if (segments.length === 4 && segments[1] === 'events' && segments[3] === 'line-share') {
    const eventId = safeDecodeSegment(segments[2]);
    if (!eventId) {
      return errorRes(400, 'INVALID_PATH', 'イベントIDが不正です', corsHeaders);
    }
    if (method !== 'PUT') {
      return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
    }
    return handleUpdateLineShare(request, env, eventId, corsHeaders);
  }

  // /api/events/:id/participants/:pid
  if (segments.length === 5 && segments[1] === 'events' && segments[3] === 'participants') {
    const eventId = safeDecodeSegment(segments[2]);
    const participantId = safeDecodeSegment(segments[4]);
    if (!eventId || !participantId) {
      return errorRes(400, 'INVALID_PATH', 'パスパラメータが不正です', corsHeaders);
    }
    if (method === 'PUT') {
      return handleUpdateParticipantAnswers(request, env, eventId, participantId, corsHeaders);
    }
    if (method === 'DELETE') {
      return handleDeleteParticipant(request, env, eventId, participantId, corsHeaders);
    }
    return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
  }

  // /api/events/:id/participants/:pid/choices
  if (
    segments.length === 6 &&
    segments[1] === 'events' &&
    segments[3] === 'participants' &&
    segments[5] === 'choices'
  ) {
    const eventId = safeDecodeSegment(segments[2]);
    const participantId = safeDecodeSegment(segments[4]);
    if (!eventId || !participantId) {
      return errorRes(400, 'INVALID_PATH', 'パスパラメータが不正です', corsHeaders);
    }
    if (method !== 'PUT') {
      return errorRes(405, 'METHOD_NOT_ALLOWED', '許可されていないメソッドです', corsHeaders);
    }
    return handleUpdateChoiceAnswers(request, env, eventId, participantId, corsHeaders);
  }

  return errorRes(404, 'NOT_FOUND', '指定されたAPIが見つかりませんでした', corsHeaders);
}

export default {
  async fetch(request, env) {
    const cors = evaluateCors(request, env);
    if (cors.forbidden) {
      return errorRes(
        403,
        'FORBIDDEN_ORIGIN',
        '許可されていないオリジンからのアクセスです',
        {},
      );
    }
    if (cors.preflight) {
      return new Response(null, {
        status: 204,
        headers: cors.headers,
      });
    }

    try {
      return await routeRequest(request, env, cors.headers);
    } catch {
      return errorRes(
        500,
        'INTERNAL_ERROR',
        'サーバー内部でエラーが発生しました',
        cors.headers,
      );
    }
  },
};
