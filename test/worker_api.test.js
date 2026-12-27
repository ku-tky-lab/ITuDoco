import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/src/index.js';

const SCHEMA_SQL = readFileSync(resolve(process.cwd(), 'worker', 'schema.sql'), 'utf-8');

const ALLOWED_ORIGIN = 'https://example.github.io';
const ORGANIZER_PASS = '1234';
const MASTER_PASS = '9876';

/**
 * Node.js 標準 SQLite（インメモリ・外部キー制約有効）を用いた D1 互換アダプタ
 * 本番 D1 と同じ worker/schema.sql を使って全エンドポイントの永続化を検証する
 */
function createD1Adapter() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(SCHEMA_SQL);

  function executeStatement(sql, params) {
    const stmt = sqlite.prepare(sql);
    const trimmed = sql.trim().toUpperCase();
    if (trimmed.startsWith('SELECT')) {
      const results = stmt.all(...params);
      return { success: true, results, meta: {} };
    }
    const info = stmt.run(...params);
    return {
      success: true,
      results: [],
      meta: {
        last_row_id: Number(info.lastInsertRowid),
        changes: Number(info.changes),
      },
    };
  }

  return {
    sqlite,
    prepare(sql) {
      let boundParams = [];
      const statement = {
        bind(...params) {
          boundParams = params;
          return statement;
        },
        async run() {
          return executeStatement(sql, boundParams);
        },
        async all() {
          return executeStatement(sql, boundParams);
        },
        async first(colName) {
          const res = executeStatement(sql, boundParams);
          const row = res.results[0] ?? null;
          if (!row) return null;
          return colName ? row[colName] : row;
        },
        _exec() {
          return executeStatement(sql, boundParams);
        },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((st) => st._exec());
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

function createTestEnv(overrides = {}) {
  return {
    DB: createD1Adapter(),
    ORGANIZER_PASS,
    MASTER_PASS,
    ALLOWED_ORIGIN,
    ...overrides,
  };
}

async function callApi(
  env,
  method,
  path,
  { body, passcode, origin = ALLOWED_ORIGIN, ip = '203.0.113.10' } = {},
) {
  const headers = new Headers();
  if (origin !== null) {
    headers.set('Origin', origin);
  }
  if (passcode !== undefined) {
    headers.set('Authorization', `Bearer ${passcode}`);
  }
  if (ip) {
    headers.set('CF-Connecting-IP', ip);
  }
  let rawBody;
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    rawBody = typeof body === 'string' ? body : JSON.stringify(body);
  }

  const req = new Request(`https://api.example.com${path}`, {
    method,
    headers,
    body: rawBody,
  });

  const res = await worker.fetch(req, env);
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: res.status, headers: res.headers, json, text };
}

function makeYmd(offset) {
  const base = Date.UTC(2026, 4, 1 + offset);
  const dt = new Date(base);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function createSampleEvent(env, overrides = {}) {
  const payload = {
    title: '春のハイキング',
    dates: [
      { date: '2026-05-02', memo: '朝集合' },
      { date: '2026-05-09', memo: '雨天順延' },
      { date: '2026-05-16', memo: '' },
    ],
    ...overrides,
  };
  const res = await callApi(env, 'POST', '/api/events', {
    body: payload,
    passcode: ORGANIZER_PASS,
  });
  assert.equal(res.status, 201);
  return res.json.id;
}

describe('Workers API: CORS・認証・レート制限 (POST /api/auth)', () => {
  it('許可された Origin の OPTIONS プリフライトに 204 と CORS ヘッダを返す', async () => {
    const env = createTestEnv();
    const res = await callApi(env, 'OPTIONS', '/api/events', { origin: ALLOWED_ORIGIN });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
    assert.match(res.headers.get('Access-Control-Allow-Methods') ?? '', /PATCH/);
    assert.match(res.headers.get('Access-Control-Allow-Headers') ?? '', /Authorization/);
  });

  it('許可外 Origin は OPTIONS でも通常APIでも 403 で拒否し CORS ヘッダを付けない', async () => {
    const env = createTestEnv();
    const optRes = await callApi(env, 'OPTIONS', '/api/events', {
      origin: 'https://evil.example.com',
    });
    assert.equal(optRes.status, 403);
    assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), null);

    const authRes = await callApi(env, 'POST', '/api/auth', {
      passcode: ORGANIZER_PASS,
      origin: 'https://evil.example.com',
    });
    assert.equal(authRes.status, 403);
    assert.equal(authRes.headers.get('Access-Control-Allow-Origin'), null);
  });

  it('POST /api/auth は幹事・マスター合言葉で役割を返し、不正時は 401 を返す', async () => {
    const env = createTestEnv();

    const org = await callApi(env, 'POST', '/api/auth', { passcode: ORGANIZER_PASS });
    assert.equal(org.status, 200);
    assert.deepEqual(org.json, { role: 'organizer' });
    assert.equal(org.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);

    const master = await callApi(env, 'POST', '/api/auth', { passcode: MASTER_PASS });
    assert.equal(master.status, 200);
    assert.deepEqual(master.json, { role: 'master' });

    const invalid = await callApi(env, 'POST', '/api/auth', { passcode: '0000' });
    assert.equal(invalid.status, 401);
    assert.equal(invalid.json.error.code, 'UNAUTHORIZED');
  });

  it('認証が 429 でロックされても参加者の閲覧・回答APIは引き続き利用できる', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    // 同一IPで5回認証失敗させてロック状態にする
    for (let i = 0; i < 5; i++) {
      const fail = await callApi(env, 'POST', '/api/auth', {
        passcode: '0000',
        ip: '198.51.100.50',
      });
      assert.equal(fail.status, 401);
    }
    const locked = await callApi(env, 'POST', '/api/auth', {
      passcode: ORGANIZER_PASS,
      ip: '198.51.100.50',
    });
    assert.equal(locked.status, 429);

    // 同一IPからの公開API（閲覧・回答登録・回答更新）は遮断されない
    const getRes = await callApi(env, 'GET', `/api/events/${eventId}`, { ip: '198.51.100.50' });
    assert.equal(getRes.status, 200);

    const postPart = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      ip: '198.51.100.50',
      body: { name: '佐藤花子', answers: [{ date: '2026-05-02', status: 1, comment: '' }] },
    });
    assert.equal(postPart.status, 201);
  });
});

describe('Workers API: イベント作成・取得・一覧・次回作成・削除', () => {
  it('POST /api/events で22文字base64url IDが生成され、GET /api/events/:id で取得できる', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    assert.match(eventId, /^[A-Za-z0-9_-]{22}$/);

    const getRes = await callApi(env, 'GET', `/api/events/${eventId}`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.json.id, eventId);
    assert.equal(getRes.json.title, '春のハイキング');
    assert.equal(getRes.json.decidedDate, null);
    assert.equal(getRes.json.recordMemo, '');
    assert.equal(getRes.json.prevEvent, null);
    assert.equal(getRes.json.choiceTitle, '希望');
    assert.deepEqual(getRes.json.dates, [
      { date: '2026-05-02', memo: '朝集合' },
      { date: '2026-05-09', memo: '雨天順延' },
      { date: '2026-05-16', memo: '' },
    ]);
    assert.deepEqual(getRes.json.participants, []);
    assert.deepEqual(getRes.json.choices, []);

    const notFound = await callApi(env, 'GET', '/api/events/nonexistent_event_id_01');
    assert.equal(notFound.status, 404);
  });

  it('権限チェック: 合言葉なしでは作成/削除/一覧が 401、幹事合言葉では一覧が 403 で拒否される', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    const noAuthCreate = await callApi(env, 'POST', '/api/events', {
      body: { title: '無権限', dates: [{ date: '2026-05-01', memo: '' }] },
    });
    assert.equal(noAuthCreate.status, 401);

    const noAuthDelete = await callApi(env, 'DELETE', `/api/events/${eventId}`);
    assert.equal(noAuthDelete.status, 401);

    const noAuthList = await callApi(env, 'GET', '/api/events');
    assert.equal(noAuthList.status, 401);

    const orgList = await callApi(env, 'GET', '/api/events', { passcode: ORGANIZER_PASS });
    assert.equal(orgList.status, 403);
    assert.equal(orgList.json.error.code, 'FORBIDDEN');
  });

  it('GET /api/events（マスター権限）は候補日範囲・決定日・回答人数を新しい順で返す', async () => {
    const env = createTestEnv();
    const id1 = await createSampleEvent(env, {
      title: '第1回宴会',
      dates: [
        { date: '2026-06-10', memo: '' },
        { date: '2026-06-01', memo: '' },
      ],
    });
    await callApi(env, 'POST', `/api/events/${id1}/participants`, {
      body: { name: '田中', answers: [{ date: '2026-06-01', status: 1, comment: '' }] },
    });
    await callApi(env, 'PATCH', `/api/events/${id1}`, {
      passcode: ORGANIZER_PASS,
      body: { decidedDate: '2026-06-10' },
    });

    const id2 = await createSampleEvent(env, {
      title: '第2回宴会',
      dates: [{ date: '2026-07-05', memo: '' }],
    });

    const listRes = await callApi(env, 'GET', '/api/events', { passcode: MASTER_PASS });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.events.length, 2);

    // 新しい順（id2 → id1）
    assert.equal(listRes.json.events[0].id, id2);
    assert.equal(listRes.json.events[0].minDate, '2026-07-05');
    assert.equal(listRes.json.events[0].maxDate, '2026-07-05');
    assert.equal(listRes.json.events[0].decidedDate, null);
    assert.equal(listRes.json.events[0].participantCount, 0);

    assert.equal(listRes.json.events[1].id, id1);
    assert.equal(listRes.json.events[1].minDate, '2026-06-01');
    assert.equal(listRes.json.events[1].maxDate, '2026-06-10');
    assert.equal(listRes.json.events[1].decidedDate, '2026-06-10');
    assert.equal(listRes.json.events[1].participantCount, 1);
  });

  it('次回作成（prevEventId）は前回参加者を position 順で氏名コピーし、回答と希望はコピーしない', async () => {
    const env = createTestEnv();
    const prevId = await createSampleEvent(env, { title: '前回ハイキング' });

    // 前回イベントに参加者2名・回答・希望タブを登録する
    const p1 = await callApi(env, 'POST', `/api/events/${prevId}/participants`, {
      body: {
        name: '山田太郎',
        answers: [{ date: '2026-05-02', status: 1, comment: '参加します' }],
      },
    });
    await callApi(env, 'POST', `/api/events/${prevId}/participants`, {
      body: {
        name: '鈴木花子',
        answers: [{ date: '2026-05-02', status: 2, comment: '' }],
      },
    });
    const choicesRes = await callApi(env, 'PUT', `/api/events/${prevId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: { title: 'お店', add: [{ label: '居酒屋A', memo: '', url: '' }] },
    });
    const choiceId = choicesRes.json.choices[0].id;
    await callApi(env, 'PUT', `/api/events/${prevId}/participants/${p1.json.participantId}/choices`, {
      body: { answers: [{ choiceId, status: 1, comment: '好き' }] },
    });

    // 次回イベントを作成
    const nextId = await createSampleEvent(env, {
      title: '次回ハイキング',
      dates: [{ date: '2026-06-06', memo: '' }],
      prevEventId: prevId,
    });

    const nextDetail = await callApi(env, 'GET', `/api/events/${nextId}`);
    assert.equal(nextDetail.status, 200);
    assert.deepEqual(nextDetail.json.prevEvent, { id: prevId, title: '前回ハイキング' });
    assert.equal(nextDetail.json.choiceTitle, '希望');
    assert.deepEqual(nextDetail.json.choices, []);
    assert.equal(nextDetail.json.participants.length, 2);
    assert.deepEqual(
      nextDetail.json.participants.map((p) => ({ name: p.name, position: p.position })),
      [
        { name: '山田太郎', position: 0 },
        { name: '鈴木花子', position: 1 },
      ],
    );
    // 回答・希望回答はコピーされない
    assert.deepEqual(nextDetail.json.participants[0].answers, []);
    assert.deepEqual(nextDetail.json.participants[0].choiceAnswers, []);

    // 前回イベントを削除すると、次回イベントの prevEvent は null になる（ON DELETE SET NULL）
    const delPrev = await callApi(env, 'DELETE', `/api/events/${prevId}`, {
      passcode: ORGANIZER_PASS,
    });
    assert.equal(delPrev.status, 200);
    assert.deepEqual(delPrev.json, { deleted: true, id: prevId });

    const afterDelPrev = await callApi(env, 'GET', `/api/events/${prevId}`);
    assert.equal(afterDelPrev.status, 404);

    const nextAfterDel = await callApi(env, 'GET', `/api/events/${nextId}`);
    assert.equal(nextAfterDel.status, 200);
    assert.equal(nextAfterDel.json.prevEvent, null);
  });

  it('存在しない prevEventId を指定して POST /api/events すると 404 を返す', async () => {
    const env = createTestEnv();
    const res = await callApi(env, 'POST', '/api/events', {
      passcode: ORGANIZER_PASS,
      body: {
        title: '不正参照イベント',
        dates: [{ date: '2026-05-01', memo: '' }],
        prevEventId: 'missing_prev_event_001',
      },
    });
    assert.equal(res.status, 404);
  });
});

describe('Workers API: イベント更新 (PATCH) と候補日編集 (PUT /dates)', () => {
  it('PATCH /api/events/:id は決定日の設定・解除(null/空文字)・開催メモ更新を検証する', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    // 候補日に存在しない決定日は 400
    const invalidDate = await callApi(env, 'PATCH', `/api/events/${eventId}`, {
      passcode: ORGANIZER_PASS,
      body: { decidedDate: '2026-12-31' },
    });
    assert.equal(invalidDate.status, 400);
    assert.equal(invalidDate.json.error.code, 'INVALID_DECIDED_DATE');

    // 候補日に存在する決定日と開催メモを設定
    const updated = await callApi(env, 'PATCH', `/api/events/${eventId}`, {
      passcode: ORGANIZER_PASS,
      body: {
        title: '春のハイキング（確定）',
        decidedDate: '2026-05-09',
        recordMemo: '10時改札集合です',
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.title, '春のハイキング（確定）');
    assert.equal(updated.json.decidedDate, '2026-05-09');
    assert.equal(updated.json.recordMemo, '10時改札集合です');

    // null で決定日を解除
    const clearedNull = await callApi(env, 'PATCH', `/api/events/${eventId}`, {
      passcode: ORGANIZER_PASS,
      body: { decidedDate: null },
    });
    assert.equal(clearedNull.status, 200);
    assert.equal(clearedNull.json.decidedDate, null);

    // 再設定してから空文字 "" で決定日を解除
    await callApi(env, 'PATCH', `/api/events/${eventId}`, {
      passcode: ORGANIZER_PASS,
      body: { decidedDate: '2026-05-02' },
    });
    const clearedEmpty = await callApi(env, 'PATCH', `/api/events/${eventId}`, {
      passcode: ORGANIZER_PASS,
      body: { decidedDate: '' },
    });
    assert.equal(clearedEmpty.status, 200);
    assert.equal(clearedEmpty.json.decidedDate, null);
  });

  it('PUT /api/events/:id/dates は追加・メモ更新・削除・決定日自動クリア・最低1日残しを保証する', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    // 決定日を設定し、参加者の回答も登録しておく
    await callApi(env, 'PATCH', `/api/events/${eventId}`, {
      passcode: ORGANIZER_PASS,
      body: { decidedDate: '2026-05-09' },
    });
    await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      body: {
        name: '高橋',
        answers: [
          { date: '2026-05-02', status: 1, comment: 'OK' },
          { date: '2026-05-09', status: 1, comment: '決定日回答' },
        ],
      },
    });

    // 決定日（2026-05-09）を削除＋2026-05-02のメモ更新＋2026-05-23追加
    const res = await callApi(env, 'PUT', `/api/events/${eventId}/dates`, {
      passcode: ORGANIZER_PASS,
      body: {
        add: [{ date: '2026-05-23', memo: '予備日' }],
        update: [{ date: '2026-05-02', memo: '午後集合に変更' }],
        remove: ['2026-05-09'],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.decidedDate, null); // 決定日が自動クリアされる
    assert.deepEqual(res.json.dates, [
      { date: '2026-05-02', memo: '午後集合に変更' },
      { date: '2026-05-16', memo: '' },
      { date: '2026-05-23', memo: '予備日' },
    ]);
    // 削除された日の回答だけがカスケード削除され、残る日の回答は保持される
    assert.deepEqual(res.json.participants[0].answers, [
      { date: '2026-05-02', status: 1, comment: 'OK' },
    ]);

    // 全候補日を削除しようとすると 400 MIN_DATES_REQUIRED
    const removeAll = await callApi(env, 'PUT', `/api/events/${eventId}/dates`, {
      passcode: ORGANIZER_PASS,
      body: { remove: ['2026-05-02', '2026-05-16', '2026-05-23'] },
    });
    assert.equal(removeAll.status, 400);
    assert.equal(removeAll.json.error.code, 'MIN_DATES_REQUIRED');
  });

  it('PUT /api/events/:id/dates はDB既存件数と合算して上限60日境界を厳密に検証する', async () => {
    const env = createTestEnv();
    const initialDates = Array.from({ length: 58 }, (_, i) => ({ date: makeYmd(i), memo: '' }));
    const eventId = await createSampleEvent(env, { dates: initialDates });

    // 58 + 3 = 61日 → 400 MAX_DATES_EXCEEDED
    const over = await callApi(env, 'PUT', `/api/events/${eventId}/dates`, {
      passcode: ORGANIZER_PASS,
      body: {
        add: [
          { date: makeYmd(58), memo: '' },
          { date: makeYmd(59), memo: '' },
          { date: makeYmd(60), memo: '' },
        ],
      },
    });
    assert.equal(over.status, 400);
    assert.equal(over.json.error.code, 'MAX_DATES_EXCEEDED');

    // 58 + 2 = 60日ちょうど → 200
    const exact = await callApi(env, 'PUT', `/api/events/${eventId}/dates`, {
      passcode: ORGANIZER_PASS,
      body: {
        add: [
          { date: makeYmd(58), memo: '' },
          { date: makeYmd(59), memo: '' },
        ],
      },
    });
    assert.equal(exact.status, 200);
    assert.equal(exact.json.dates.length, 60);
  });
});

describe('Workers API: 参加者と日程回答 (POST / PUT / DELETE)', () => {
  it('氏名重複時は 409 NAME_EXISTS と既存 participantId を返し、削除済み候補日は無視して保存する', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    // 1回目登録（削除済み候補日 2026-05-30 と、記号未選択＋コメントのみを含む）
    const first = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      body: {
        name: '山田 太郎',
        answers: [
          { date: '2026-05-02', status: 1, comment: '参加' },
          { date: '2026-05-09', status: null, comment: '調整中です' },
          { date: '2026-05-16', status: null, comment: '' },
          { date: '2026-05-30', status: 1, comment: '削除済み候補日' },
        ],
      },
    });
    assert.equal(first.status, 201);
    const pid = first.json.participantId;
    assert.match(pid, /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(first.json.event.participants[0].answers, [
      { date: '2026-05-02', status: 1, comment: '参加' },
      { date: '2026-05-09', status: null, comment: '調整中です' },
    ]);

    // 空白違いの重複氏名（「山田太郎」）→ 409 NAME_EXISTS + 既存 participantId
    const dup = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      body: { name: '山田太郎', answers: [] },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'NAME_EXISTS');
    assert.equal(dup.json.error.participantId, pid);
  });

  it('PUT /participants/:pid は回答を全置換し、削除済み候補日を無視、別イベント pid を 404 拒否する', async () => {
    const env = createTestEnv();
    const eventId1 = await createSampleEvent(env, { title: 'イベント1' });
    const eventId2 = await createSampleEvent(env, { title: 'イベント2' });

    const created = await callApi(env, 'POST', `/api/events/${eventId1}/participants`, {
      body: {
        name: '伊藤',
        answers: [{ date: '2026-05-02', status: 1, comment: '初回' }],
      },
    });
    const pid = created.json.participantId;

    // 回答全置換（2026-05-02を外し、2026-05-09にstatus=null+コメントのみ、削除済み日2026-05-25は無視）
    const putRes = await callApi(env, 'PUT', `/api/events/${eventId1}/participants/${pid}`, {
      body: {
        answers: [
          { date: '2026-05-09', status: null, comment: '遅れて参加かも' },
          { date: '2026-05-25', status: 3, comment: '存在しない日' },
        ],
      },
    });
    assert.equal(putRes.status, 200);
    assert.deepEqual(putRes.json.participants[0].answers, [
      { date: '2026-05-09', status: null, comment: '遅れて参加かも' },
    ]);

    // 別イベントの pid 指定は 404
    const crossEvent = await callApi(env, 'PUT', `/api/events/${eventId2}/participants/${pid}`, {
      body: { answers: [{ date: '2026-05-02', status: 1, comment: '' }] },
    });
    assert.equal(crossEvent.status, 404);
  });

  it('POST /participants はDB既存件数と合算して上限50人境界を検証する', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    for (let i = 1; i <= 50; i++) {
      const res = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
        body: { name: `参加者${i}`, answers: [] },
      });
      assert.equal(res.status, 201);
    }

    const over = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      body: { name: '参加者51', answers: [] },
    });
    assert.equal(over.status, 400);
    assert.equal(over.json.error.code, 'MAX_PARTICIPANTS_EXCEEDED');
  });

  it('DELETE /participants/:pid は幹事権限でのみ削除でき、回答もカスケード削除する', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);
    const created = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      body: { name: '削除対象', answers: [{ date: '2026-05-02', status: 1, comment: '' }] },
    });
    const pid = created.json.participantId;

    const noAuth = await callApi(env, 'DELETE', `/api/events/${eventId}/participants/${pid}`);
    assert.equal(noAuth.status, 401);

    const delRes = await callApi(env, 'DELETE', `/api/events/${eventId}/participants/${pid}`, {
      passcode: ORGANIZER_PASS,
    });
    assert.equal(delRes.status, 200);
    assert.deepEqual(delRes.json.participants, []);
  });
});

describe('Workers API: 希望タブ (PUT /choices と PUT /participants/:pid/choices)', () => {
  it('PUT /choices はタブ名更新・選択肢追加/更新/削除を行い、position を追加順固定で維持する', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    // 初期追加
    const added = await callApi(env, 'PUT', `/api/events/${eventId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: {
        title: 'お店',
        add: [
          { label: '居酒屋A', memo: '駅前', url: 'https://example.com/a' },
          { label: 'イタリアンB', memo: '個室あり', url: 'http://example.com/b' },
        ],
      },
    });
    assert.equal(added.status, 200);
    assert.equal(added.json.choiceTitle, 'お店');
    assert.equal(added.json.choices.length, 2);
    const [c1, c2] = added.json.choices;
    assert.equal(c1.position, 0);
    assert.equal(c2.position, 1);

    // c1 を編集・c3 を追加しても position は維持・連番追加される
    const edited = await callApi(env, 'PUT', `/api/events/${eventId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: {
        update: [{ id: c1.id, label: '居酒屋A（改装）', memo: '新メニュー', url: 'https://example.com/a2' }],
        add: [{ label: '和食C', memo: '', url: '' }],
      },
    });
    assert.equal(edited.status, 200);
    assert.deepEqual(
      edited.json.choices.map((c) => ({ label: c.label, position: c.position })),
      [
        { label: '居酒屋A（改装）', position: 0 },
        { label: 'イタリアンB', position: 1 },
        { label: '和食C', position: 2 },
      ],
    );

    // javascript: URL は 400 で拒否される
    const badUrl = await callApi(env, 'PUT', `/api/events/${eventId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: { add: [{ label: '危険URL', memo: '', url: 'javascript:alert(1)' }] },
    });
    assert.equal(badUrl.status, 400);
  });

  it('PUT /choices はDB既存件数と合算して上限20件境界を検証する', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    const initial18 = Array.from({ length: 18 }, (_, i) => ({
      label: `候補${i + 1}`,
      memo: '',
      url: '',
    }));
    const first = await callApi(env, 'PUT', `/api/events/${eventId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: { add: initial18 },
    });
    assert.equal(first.status, 200);

    // 18 + 3 = 21件 → 400 MAX_CHOICES_EXCEEDED
    const over = await callApi(env, 'PUT', `/api/events/${eventId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: {
        add: [
          { label: '候補19', memo: '', url: '' },
          { label: '候補20', memo: '', url: '' },
          { label: '候補21', memo: '', url: '' },
        ],
      },
    });
    assert.equal(over.status, 400);
    assert.equal(over.json.error.code, 'MAX_CHOICES_EXCEEDED');

    // 18 + 2 = 20件ちょうど → 200
    const exact = await callApi(env, 'PUT', `/api/events/${eventId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: {
        add: [
          { label: '候補19', memo: '', url: '' },
          { label: '候補20', memo: '', url: '' },
        ],
      },
    });
    assert.equal(exact.status, 200);
    assert.equal(exact.json.choices.length, 20);
  });

  it('PUT /participants/:pid/choices は削除済み選択肢を無視し、別イベントの選択肢IDは 404 で拒否する', async () => {
    const env = createTestEnv();
    const eventId1 = await createSampleEvent(env, { title: 'イベント1' });
    const eventId2 = await createSampleEvent(env, { title: 'イベント2' });

    const c1Res = await callApi(env, 'PUT', `/api/events/${eventId1}/choices`, {
      passcode: ORGANIZER_PASS,
      body: {
        title: 'ルート',
        add: [
          { label: '高尾山', memo: '', url: '' },
          { label: '鎌倉', memo: '', url: '' },
        ],
      },
    });
    const [choiceA, choiceB] = c1Res.json.choices;

    const c2Res = await callApi(env, 'PUT', `/api/events/${eventId2}/choices`, {
      passcode: ORGANIZER_PASS,
      body: { add: [{ label: '別イベント選択肢', memo: '', url: '' }] },
    });
    const otherEventChoiceId = c2Res.json.choices[0].id;

    const part = await callApi(env, 'POST', `/api/events/${eventId1}/participants`, {
      body: { name: '木村', answers: [] },
    });
    const pid = part.json.participantId;

    // 削除済み選択肢IDは無視され、status=null+コメントのみも保存される
    const saved = await callApi(env, 'PUT', `/api/events/${eventId1}/participants/${pid}/choices`, {
      body: {
        answers: [
          { choiceId: choiceA.id, status: 1, comment: '登りたい' },
          { choiceId: choiceB.id, status: null, comment: '天気次第' },
          { choiceId: 'deleted_choice_id_0001', status: 2, comment: '削除済み' },
        ],
      },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.participants[0].choiceAnswers, [
      { choiceId: choiceA.id, status: 1, comment: '登りたい' },
      { choiceId: choiceB.id, status: null, comment: '天気次第' },
    ]);

    // 別イベントの選択肢IDを含めると 404 で拒否される
    const crossChoice = await callApi(
      env,
      'PUT',
      `/api/events/${eventId1}/participants/${pid}/choices`,
      {
        body: {
          answers: [{ choiceId: otherEventChoiceId, status: 1, comment: '' }],
        },
      },
    );
    assert.equal(crossChoice.status, 404);

    // 幹事APIでも別イベントの選択肢IDの削除・更新は 404 で拒否される
    const crossUpdate = await callApi(env, 'PUT', `/api/events/${eventId1}/choices`, {
      passcode: ORGANIZER_PASS,
      body: { remove: [otherEventChoiceId] },
    });
    assert.equal(crossUpdate.status, 404);

    // choiceA を削除すると対応する choice_answers もカスケード削除される
    const afterRemoveChoice = await callApi(env, 'PUT', `/api/events/${eventId1}/choices`, {
      passcode: ORGANIZER_PASS,
      body: { remove: [choiceA.id] },
    });
    assert.equal(afterRemoveChoice.status, 200);
    assert.deepEqual(afterRemoveChoice.json.participants[0].choiceAnswers, [
      { choiceId: choiceB.id, status: null, comment: '天気次第' },
    ]);
  });
});

describe('Workers API: UI v2 自由コメント・LINE文言保存・希望タブ新規登録', () => {
  it('LINE送信文言を合言葉なしで保存・復元でき、日程/希望それぞれの長文自由コメントと希望タブ新規登録が永続化される', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    // 希望選択肢を追加
    const choicesRes = await callApi(env, 'PUT', `/api/events/${eventId}/choices`, {
      passcode: ORGANIZER_PASS,
      body: {
        title: 'お店の希望',
        add: [{ label: 'さくら亭', memo: '個室あり', url: 'https://example.com/sakura' }],
      },
    });
    assert.equal(choicesRes.status, 200);
    const choiceId = choicesRes.json.choices[0].id;

    // LINE文言を日程・希望タブそれぞれ保存（合言葉不要）
    const saveLineEvent = await callApi(env, 'PUT', `/api/events/${eventId}/line-share`, {
      body: { tab: 'event', text: '編集済みの日程案内文' },
    });
    assert.equal(saveLineEvent.status, 200);
    assert.equal(saveLineEvent.json.lineShareText, '編集済みの日程案内文');

    const saveLineWish = await callApi(env, 'PUT', `/api/events/${eventId}/line-share`, {
      body: { tab: 'wish', text: '編集済みのお店案内文' },
    });
    assert.equal(saveLineWish.status, 200);
    assert.equal(saveLineWish.json.wishLineShareText, '編集済みのお店案内文');

    // 希望タブから新規お名前で登録＋長文の自由コメント（100字超）を保存
    const longWishComment = 'あ'.repeat(500);
    const createFromWish = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      body: {
        name: '新規 花子',
        answers: [],
        choiceAnswers: [{ choiceId, status: 1, comment: '' }],
        wishComment: longWishComment,
      },
    });
    assert.equal(createFromWish.status, 201);
    const pid = createFromWish.json.participantId;
    assert.equal(createFromWish.json.event.participants[0].wishComment, longWishComment);
    assert.equal(createFromWish.json.event.participants[0].choiceAnswers[0].status, 1);

    // 日程回答と長文の日程自由コメント（100字超）を保存
    const longDateComment = 'い'.repeat(600);
    const updateDate = await callApi(env, 'PUT', `/api/events/${eventId}/participants/${pid}`, {
      body: {
        answers: [{ date: '2026-05-02', status: 1, comment: '' }],
        dateComment: longDateComment,
      },
    });
    assert.equal(updateDate.status, 200);
    assert.equal(updateDate.json.participants[0].dateComment, longDateComment);
    assert.equal(updateDate.json.participants[0].wishComment, longWishComment);
  });
});

describe('Workers API: 異常系ルーティング・本文サイズ制限', () => {
  it('未定義パスは 404、許可外メソッドは 405、128KB超本文は 400 を返す', async () => {
    const env = createTestEnv();
    const eventId = await createSampleEvent(env);

    const notFound = await callApi(env, 'GET', '/api/unknown');
    assert.equal(notFound.status, 404);

    const wrongMethod = await callApi(env, 'GET', '/api/auth');
    assert.equal(wrongMethod.status, 405);

    const hugeBody = JSON.stringify({
      name: 'テスト',
      answers: [{ date: '2026-05-02', status: 1, comment: '' }],
      dateComment: 'あ'.repeat(45000),
    });
    const tooLarge = await callApi(env, 'POST', `/api/events/${eventId}/participants`, {
      body: hugeBody,
    });
    assert.equal(tooLarge.status, 400);
    assert.equal(tooLarge.json.error.code, 'BODY_TOO_LARGE');
  });
});
