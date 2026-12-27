/**
 * ITuDoco（日程調整掲示板）認証・総当たり対策モジュール
 * 設計書 §3 および SPEC-002, ADR-004 準拠
 */

export const AUTH_LIMITS = Object.freeze({
  IP_WINDOW_MS: 15 * 60 * 1000,
  IP_MAX_FAILURES: 5,
  GLOBAL_WINDOW_MS: 24 * 60 * 60 * 1000,
  GLOBAL_MAX_FAILURES: 20,
});

const textEncoder = new TextEncoder();

async function sha256Bytes(value) {
  const data = textEncoder.encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return new Uint8Array(digest);
}

async function sha256Hex(value) {
  const bytes = await sha256Bytes(value);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 2つのバイト列を定数時間で比較する
 * Cloudflare Workers では crypto.subtle.timingSafeEqual を使用し、
 * Node.js 等のテスト環境では全バイト走査の XOR 比較にフォールバックする
 */
function constantTimeEqual(a, b) {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  if (
    typeof crypto !== 'undefined' &&
    crypto.subtle &&
    typeof crypto.subtle.timingSafeEqual === 'function'
  ) {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function extractBearerPasscode(request) {
  const header = request?.headers?.get('Authorization');
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function extractClientIp(request) {
  const cfIp = request?.headers?.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) {
    return cfIp.trim();
  }
  const forwarded = request?.headers?.get('X-Forwarded-For');
  if (forwarded && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return 'unknown';
}

function isConfiguredSecret(value) {
  return typeof value === 'string' && value.length > 0;
}

async function deleteAttemptByRowId(db, rowId) {
  if (rowId === undefined || rowId === null) {
    return;
  }
  await db.batch([
    db.prepare('DELETE FROM auth_failures WHERE rowid = ?').bind(rowId),
  ]);
}

/**
 * Authorization: Bearer <数字4桁> を検証し、総当たり対策（IP別15分5回・全体24時間20回）を適用する
 *
 * @param {Request} request
 * @param {{ DB: any, ORGANIZER_PASS?: string, MASTER_PASS?: string }} env
 * @param {{ now?: number }} [options]
 * @returns {Promise<{ ok: true, status: 200, role: 'organizer'|'master' } | { ok: false, status: 401|429, error: { code: string, message: string } }>}
 */
export async function authenticateRequest(request, env, options = {}) {
  const passcode = extractBearerPasscode(request);
  if (!passcode) {
    return {
      ok: false,
      status: 401,
      error: { code: 'UNAUTHORIZED', message: '合言葉を入力してください' },
    };
  }

  const now = typeof options.now === 'number' ? options.now : Date.now();
  const ipHash = await sha256Hex(extractClientIp(request));
  const globalSince = now - AUTH_LIMITS.GLOBAL_WINDOW_MS;
  const ipSince = now - AUTH_LIMITS.IP_WINDOW_MS;

  // 並列送信によるすり抜け防止のため、照合前に試行を記録してから件数を数える（ADR-004）
  const [, insertRes, ipCountRes, globalCountRes] = await env.DB.batch([
    env.DB.prepare('DELETE FROM auth_failures WHERE at < ?').bind(globalSince),
    env.DB.prepare('INSERT INTO auth_failures (ip_hash, at) VALUES (?, ?)').bind(ipHash, now),
    env.DB.prepare('SELECT COUNT(*) AS count FROM auth_failures WHERE ip_hash = ? AND at >= ?').bind(ipHash, ipSince),
    env.DB.prepare('SELECT COUNT(*) AS count FROM auth_failures WHERE at >= ?').bind(globalSince),
  ]);

  const insertedRowId = insertRes?.meta?.last_row_id;
  const ipCount = Number(ipCountRes?.results?.[0]?.count ?? 0);
  const globalCount = Number(globalCountRes?.results?.[0]?.count ?? 0);

  // 今回の試行を含めて上限を超えている場合は 429 を返し、今回挿入した1件は戻す
  if (ipCount > AUTH_LIMITS.IP_MAX_FAILURES || globalCount > AUTH_LIMITS.GLOBAL_MAX_FAILURES) {
    await deleteAttemptByRowId(env.DB, insertedRowId);
    return {
      ok: false,
      status: 429,
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: '合言葉の入力失敗が続いたため一時的に制限しています。時間をおいてお試しください',
      },
    };
  }

  const candidateDigest = await sha256Bytes(passcode);
  const masterMatched = isConfiguredSecret(env?.MASTER_PASS)
    ? constantTimeEqual(candidateDigest, await sha256Bytes(env.MASTER_PASS))
    : false;
  const organizerMatched = isConfiguredSecret(env?.ORGANIZER_PASS)
    ? constantTimeEqual(candidateDigest, await sha256Bytes(env.ORGANIZER_PASS))
    : false;

  if (masterMatched || organizerMatched) {
    // 認証成功時は今回挿入した1件のみ rowid 指定で削除する（ADR-004）
    await deleteAttemptByRowId(env.DB, insertedRowId);
    return {
      ok: true,
      status: 200,
      role: masterMatched ? 'master' : 'organizer',
    };
  }

  return {
    ok: false,
    status: 401,
    error: { code: 'UNAUTHORIZED', message: '合言葉が正しくありません' },
  };
}

/**
 * 指定された権限（'organizer' または 'master'）を満たすかを検証する
 *
 * @param {Request} request
 * @param {{ DB: any, ORGANIZER_PASS?: string, MASTER_PASS?: string }} env
 * @param {'organizer'|'master'} requiredRole
 * @param {{ now?: number }} [options]
 */
export async function requireRole(request, env, requiredRole, options = {}) {
  const authResult = await authenticateRequest(request, env, options);
  if (!authResult.ok) {
    return authResult;
  }
  if (requiredRole === 'master' && authResult.role !== 'master') {
    return {
      ok: false,
      status: 403,
      error: { code: 'FORBIDDEN', message: 'マスター合言葉が必要です' },
    };
  }
  return authResult;
}
