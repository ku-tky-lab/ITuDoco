import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AUTH_LIMITS,
  authenticateRequest,
  requireRole,
} from '../worker/src/auth.js';

const SCHEMA_SQL = readFileSync(resolve(process.cwd(), 'worker', 'schema.sql'), 'utf-8');

/**
 * Node.js 標準 SQLite（インメモリ）を用いた D1 互換テスト用アダプタ
 * 実際の schema.sql と SQLite 暗黙 rowid を使って auth_failures の振る舞いを検証する
 */
function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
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

function makeAuthRequest(passcode, ip = '203.0.113.10') {
  const headers = new Headers();
  if (passcode !== undefined) {
    headers.set('Authorization', passcode === null ? '' : `Bearer ${passcode}`);
  }
  if (ip) {
    headers.set('CF-Connecting-IP', ip);
  }
  return new Request('https://example.com/api/auth', {
    method: 'POST',
    headers,
  });
}

describe('auth.js 公開Seam: 認証・権限判定', () => {
  it('正しい幹事合言葉・マスター合言葉でそれぞれの役割を返す', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '1234', MASTER_PASS: '9876' };
    const now = 1_700_000_000_000;

    const orgRes = await authenticateRequest(makeAuthRequest('1234'), env, { now });
    assert.equal(orgRes.ok, true);
    assert.equal(orgRes.status, 200);
    assert.equal(orgRes.role, 'organizer');

    const masterRes = await authenticateRequest(makeAuthRequest('9876'), env, { now });
    assert.equal(masterRes.ok, true);
    assert.equal(masterRes.status, 200);
    assert.equal(masterRes.role, 'master');
  });

  it('Authorization ヘッダなし・不正形式・誤った合言葉で 401 を返す', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '1234', MASTER_PASS: '9876' };
    const now = 1_700_000_000_000;

    const noHeader = await authenticateRequest(makeAuthRequest(undefined), env, { now });
    assert.equal(noHeader.ok, false);
    assert.equal(noHeader.status, 401);

    const wrongPass = await authenticateRequest(makeAuthRequest('0000', '198.51.100.7'), env, { now });
    assert.equal(wrongPass.ok, false);
    assert.equal(wrongPass.status, 401);

    // 生IPではなくハッシュ化されて記録されていること
    const rows = db.sqlite.prepare('SELECT ip_hash, at FROM auth_failures').all();
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].ip_hash, '198.51.100.7');
    assert.match(rows[0].ip_hash, /^[0-9a-f]{64}$/);
  });

  it('シークレット未設定時に誤って認証成功しない', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '', MASTER_PASS: undefined };
    const res = await authenticateRequest(makeAuthRequest('1234'), env, { now: 1_700_000_000_000 });
    assert.equal(res.ok, false);
    assert.equal(res.status, 401);
  });

  it('requireRole は幹事・マスター権限を正しく振り分ける', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '1234', MASTER_PASS: '9876' };
    const now = 1_700_000_000_000;

    // organizer 権限要求: 幹事OK・マスターOK
    assert.equal((await requireRole(makeAuthRequest('1234'), env, 'organizer', { now })).ok, true);
    assert.equal((await requireRole(makeAuthRequest('9876'), env, 'organizer', { now })).ok, true);

    // master 権限要求: 幹事403・マスターOK
    const denied = await requireRole(makeAuthRequest('1234'), env, 'master', { now });
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 403);
    assert.equal(denied.error.code, 'FORBIDDEN');

    const allowed = await requireRole(makeAuthRequest('9876'), env, 'master', { now });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.role, 'master');
  });
});

describe('auth.js 公開Seam: 総当たり対策・rowid単一削除・24時間掃除', () => {
  it('認証成功時は今回挿入した1件(rowid)のみ削除し、同一ミリ秒の他失敗記録は残す', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '1234', MASTER_PASS: '9876' };
    const sameMs = 1_700_000_000_000;

    // 同一IP・同一ミリ秒でまず1回失敗させる
    const failRes = await authenticateRequest(makeAuthRequest('0000', '203.0.113.5'), env, { now: sameMs });
    assert.equal(failRes.status, 401);

    // 同じミリ秒で認証成功させる
    const okRes = await authenticateRequest(makeAuthRequest('1234', '203.0.113.5'), env, { now: sameMs });
    assert.equal(okRes.status, 200);

    // 最初の失敗1件だけが残っていること
    const count = db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM auth_failures').get().cnt;
    assert.equal(count, 1);
  });

  it('認証チェック時に24時間超の古い失敗記録が自動削除される', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '1234', MASTER_PASS: '9876' };
    const t0 = 1_700_000_000_000;

    // 24時間以上前の失敗を1件作る
    await authenticateRequest(makeAuthRequest('0000', '203.0.113.9'), env, { now: t0 });
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM auth_failures').get().cnt, 1);

    // 24時間 + 1ms 後に認証成功すると古い記録が掃除される
    const tAfter = t0 + AUTH_LIMITS.GLOBAL_WINDOW_MS + 1;
    const okRes = await authenticateRequest(makeAuthRequest('1234', '203.0.113.9'), env, { now: tAfter });
    assert.equal(okRes.status, 200);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM auth_failures').get().cnt, 0);
  });

  it('同一IPで15分間に5回失敗すると6回目は正しい合言葉でも429になり、15分経過で復帰する', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '1234', MASTER_PASS: '9876' };
    const t0 = 1_700_000_000_000;

    for (let i = 0; i < 5; i++) {
      const res = await authenticateRequest(makeAuthRequest('9999', '203.0.113.20'), env, { now: t0 + i * 1000 });
      assert.equal(res.status, 401);
    }

    // 6回目: 正しい合言葉でも 429
    const blocked = await authenticateRequest(makeAuthRequest('1234', '203.0.113.20'), env, { now: t0 + 10_000 });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.error.code, 'TOO_MANY_REQUESTS');

    // 別IPならまだ認証できる
    const otherIp = await authenticateRequest(makeAuthRequest('1234', '203.0.113.21'), env, { now: t0 + 10_000 });
    assert.equal(otherIp.ok, true);
    assert.equal(otherIp.status, 200);

    // 15分経過後は元のIPでも再び認証成功する
    const after15m = t0 + AUTH_LIMITS.IP_WINDOW_MS + 10_000;
    const recovered = await authenticateRequest(makeAuthRequest('1234', '203.0.113.20'), env, { now: after15m });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.status, 200);
  });

  it('全IP合計で24時間に20回失敗すると別IP・正しい合言葉でも429になり、24時間経過で復帰する', async () => {
    const db = createTestDb();
    const env = { DB: db, ORGANIZER_PASS: '1234', MASTER_PASS: '9876' };
    const t0 = 1_700_000_000_000;

    // 5つの異なるIPから各4回（合計20回）失敗させる
    for (let ipIdx = 0; ipIdx < 5; ipIdx++) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const res = await authenticateRequest(
          makeAuthRequest('0000', `198.51.100.${ipIdx + 1}`),
          env,
          { now: t0 + (ipIdx * 4 + attempt) * 1000 },
        );
        assert.equal(res.status, 401);
      }
    }

    // 21回目: 全く別のIP + 正しいマスター合言葉でも 429
    const blocked = await authenticateRequest(
      makeAuthRequest('9876', '198.51.100.99'),
      env,
      { now: t0 + 60_000 },
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.error.code, 'TOO_MANY_REQUESTS');

    // 24時間経過後は認証成功する
    const after24h = t0 + AUTH_LIMITS.GLOBAL_WINDOW_MS + 60_000;
    const recovered = await authenticateRequest(
      makeAuthRequest('9876', '198.51.100.99'),
      env,
      { now: after24h },
    );
    assert.equal(recovered.ok, true);
    assert.equal(recovered.role, 'master');
  });
});
