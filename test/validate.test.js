import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS,
  normalizeNameKey,
  checkBodySize,
  readJsonBody,
  isValidYmd,
  isSafeHttpUrl,
  validateCreateEvent,
  validatePatchEvent,
  validateUpdateDates,
  validateCreateParticipant,
  validateUpdateAnswers,
  validateUpdateChoices,
  validateUpdateChoiceAnswers,
} from '../worker/src/validate.js';

describe('validate.js 公開Seam: 正規化・サイズ・日付・URL検証', () => {
  it('normalizeNameKey はNFKC正規化・空白除去・小文字化を行う', () => {
    assert.equal(normalizeNameKey('山田 太郎'), '山田太郎');
    assert.equal(normalizeNameKey('山田　太郎'), '山田太郎');
    assert.equal(normalizeNameKey('  ＡＢＣ\t123\n '), 'abc123');
    assert.equal(normalizeNameKey('ｶﾀｶﾅ ﾃｽﾄ'), 'カタカナテスト');
    assert.equal(normalizeNameKey('   '), '');
  });

  it('checkBodySize は128KB以内を許可し128KB超を拒否する', () => {
    const okText = 'a'.repeat(LIMITS.BODY_MAX_BYTES);
    const okRes = checkBodySize(okText);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.byteLength, 131072);

    const ngText = 'a'.repeat(LIMITS.BODY_MAX_BYTES + 1);
    const ngRes = checkBodySize(ngText);
    assert.equal(ngRes.ok, false);
    assert.equal(ngRes.error.code, 'BODY_TOO_LARGE');

    // マルチバイト文字（3バイト文字）でバイト数判定されること
    const jaNg = 'あ'.repeat(43691); // 131073 bytes
    assert.equal(checkBodySize(jaNg).ok, false);
  });

  it('readJsonBody は正常JSON・不正JSON・32KB超過を判定する', async () => {
    const okReq = new Request('https://example.com/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: '忘年会' }),
    });
    const okRes = await readJsonBody(okReq);
    assert.equal(okRes.ok, true);
    assert.deepEqual(okRes.data, { title: '忘年会' });

    const brokenReq = new Request('https://example.com/api/events', {
      method: 'POST',
      body: '{invalid json',
    });
    const brokenRes = await readJsonBody(brokenReq);
    assert.equal(brokenRes.ok, false);
    assert.equal(brokenRes.status, 400);
    assert.equal(brokenRes.error.code, 'INVALID_JSON');

    const hugeReq = new Request('https://example.com/api/events', {
      method: 'POST',
      body: JSON.stringify({ title: 'a'.repeat(LIMITS.BODY_MAX_BYTES) }),
    });
    const hugeRes = await readJsonBody(hugeReq);
    assert.equal(hugeRes.ok, false);
    assert.equal(hugeRes.status, 400);
    assert.equal(hugeRes.error.code, 'BODY_TOO_LARGE');
  });

  it('isValidYmd は実在する YYYY-MM-DD のみ許可する', () => {
    assert.equal(isValidYmd('2026-12-26'), true);
    assert.equal(isValidYmd('2024-02-29'), true);
    assert.equal(isValidYmd('2026-02-29'), false);
    assert.equal(isValidYmd('2026-02-30'), false);
    assert.equal(isValidYmd('2026-13-01'), false);
    assert.equal(isValidYmd('2026-1-5'), false);
    assert.equal(isValidYmd('not-a-date'), false);
  });

  it('isSafeHttpUrl は http:// と https:// のみ許可し javascript: 等を拒否する', () => {
    assert.equal(isSafeHttpUrl('https://example.com/map?q=1'), true);
    assert.equal(isSafeHttpUrl('http://example.com'), true);
    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('JAVASCRIPT:alert(1)'), false);
    assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeHttpUrl('ftp://example.com/file'), false);
    assert.equal(isSafeHttpUrl('/relative/path'), false);
    assert.equal(isSafeHttpUrl(''), false);
    assert.equal(isSafeHttpUrl('https://example.com/' + 'a'.repeat(500)), false);
  });
});

describe('validate.js 公開Seam: イベント・候補日バリデーション', () => {
  it('validateCreateEvent は正常なイベント作成入力を受け入れる', () => {
    const res = validateCreateEvent({
      title: '  秋のハイキング  ',
      dates: [
        { date: '2026-11-01', memo: '雨天順延' },
        { date: '2026-11-08' },
      ],
      prevEventId: 'abcdefghijklmnopqrstuv',
    });
    assert.equal(res.ok, true);
    assert.equal(res.value.title, '秋のハイキング');
    assert.deepEqual(res.value.dates, [
      { date: '2026-11-01', memo: '雨天順延' },
      { date: '2026-11-08', memo: '' },
    ]);
    assert.equal(res.value.prevEventId, 'abcdefghijklmnopqrstuv');
  });

  it('validateCreateEvent はタイトル60字超・候補日0件・61件・重複・メモ30字超を拒否する', () => {
    assert.equal(validateCreateEvent({ title: '', dates: [{ date: '2026-11-01' }] }).ok, false);
    assert.equal(validateCreateEvent({ title: 'あ'.repeat(61), dates: [{ date: '2026-11-01' }] }).ok, false);
    assert.equal(validateCreateEvent({ title: 'OK', dates: [] }).ok, false);
    assert.equal(
      validateCreateEvent({
        title: 'OK',
        dates: [{ date: '2026-11-01', memo: 'あ'.repeat(31) }],
      }).ok,
      false,
    );
    assert.equal(
      validateCreateEvent({
        title: 'OK',
        dates: [{ date: '2026-11-01' }, { date: '2026-11-01' }],
      }).ok,
      false,
    );

    const tooManyDates = Array.from({ length: 61 }, (_, i) => {
      const dt = new Date(Date.UTC(2026, 0, 1 + i));
      return { date: dt.toISOString().slice(0, 10) };
    });
    assert.equal(validateCreateEvent({ title: 'OK', dates: tooManyDates }).ok, false);
  });

  it('validatePatchEvent は決定日解除(null/空文字)と開催メモ2000字上限を検証する', () => {
    const clearByNull = validatePatchEvent({ decidedDate: null });
    assert.equal(clearByNull.ok, true);
    assert.equal(clearByNull.value.decidedDate, null);

    const clearByEmpty = validatePatchEvent({ decidedDate: '' });
    assert.equal(clearByEmpty.ok, true);
    assert.equal(clearByEmpty.value.decidedDate, null);

    const okMemo = validatePatchEvent({ recordMemo: 'あ'.repeat(2000) });
    assert.equal(okMemo.ok, true);

    const ngMemo = validatePatchEvent({ recordMemo: 'あ'.repeat(2001) });
    assert.equal(ngMemo.ok, false);

    assert.equal(validatePatchEvent({}).ok, false);
    assert.equal(validatePatchEvent({ decidedDate: '2026-99-99' }).ok, false);
  });

  it('validateUpdateDates は add / update / remove を検証する', () => {
    const res = validateUpdateDates({
      add: [{ date: '2026-12-01', memo: '夜' }],
      update: [{ date: '2026-12-02', memo: '変更後' }],
      remove: ['2026-12-03'],
    });
    assert.equal(res.ok, true);
    assert.equal(res.value.add.length, 1);
    assert.equal(res.value.update.length, 1);
    assert.deepEqual(res.value.remove, ['2026-12-03']);

    assert.equal(validateUpdateDates({ add: [{ date: 'invalid' }] }).ok, false);
    assert.equal(validateUpdateDates({ remove: ['2026-02-30'] }).ok, false);
  });
});

describe('validate.js 公開Seam: 参加者・回答・希望タブバリデーション', () => {
  it('validateCreateParticipant は氏名20字上限・NULL記号+コメントのみ・コメント100字上限を検証する', () => {
    const ok = validateCreateParticipant({
      name: '  山田 太郎  ',
      answers: [
        { date: '2026-11-01', status: 1, comment: '参加します' },
        { date: '2026-11-02', status: null, comment: '調整中です' },
      ],
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.value.name, '山田 太郎');
    assert.equal(ok.value.nameKey, '山田太郎');
    assert.equal(ok.value.answers[1].status, null);

    assert.equal(validateCreateParticipant({ name: '   ' }).ok, false);
    assert.equal(validateCreateParticipant({ name: 'あ'.repeat(21) }).ok, false);
    assert.equal(
      validateCreateParticipant({
        name: '佐藤',
        answers: [{ date: '2026-11-01', status: 4, comment: '' }],
      }).ok,
      false,
    );
    assert.equal(
      validateCreateParticipant({
        name: '佐藤',
        answers: [{ date: '2026-11-01', status: 1, comment: 'あ'.repeat(101) }],
      }).ok,
      false,
    );
  });

  it('validateUpdateAnswers は重複日付や不正ステータスを拒否する', () => {
    assert.equal(
      validateUpdateAnswers({
        answers: [
          { date: '2026-11-01', status: 2, comment: '遅れるかも' },
          { date: '2026-11-02', status: 3, comment: '' },
        ],
      }).ok,
      true,
    );
    assert.equal(
      validateUpdateAnswers({
        answers: [
          { date: '2026-11-01', status: 1 },
          { date: '2026-11-01', status: 2 },
        ],
      }).ok,
      false,
    );
  });

  it('validateUpdateChoices はタブ名10字・選択肢20件・名称30字・メモ50字・URL500字とスキームを検証する', () => {
    const ok = validateUpdateChoices({
      title: 'お店',
      add: [{ label: '鳥貴族', memo: '駅近', url: 'https://example.com/a' }],
      update: [{ id: 'c1', label: '居酒屋B', memo: '', url: '' }],
      remove: ['c2'],
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.value.title, 'お店');

    // タブ名10字超
    assert.equal(validateUpdateChoices({ title: 'あ'.repeat(11) }).ok, false);
    // javascript: URL
    assert.equal(
      validateUpdateChoices({
        add: [{ label: '危険なリンク', url: 'javascript:alert(1)' }],
      }).ok,
      false,
    );
    // 名称30字超
    assert.equal(
      validateUpdateChoices({
        add: [{ label: 'あ'.repeat(31) }],
      }).ok,
      false,
    );
    // メモ50字超
    assert.equal(
      validateUpdateChoices({
        add: [{ label: 'OK', memo: 'あ'.repeat(51) }],
      }).ok,
      false,
    );
    // 21件追加
    const tooMany = Array.from({ length: 21 }, (_, i) => ({ label: `候補${i + 1}` }));
    assert.equal(validateUpdateChoices({ add: tooMany }).ok, false);
  });

  it('validateUpdateChoiceAnswers は希望回答の重複・ステータス・コメント100字を検証する', () => {
    const ok = validateUpdateChoiceAnswers({
      answers: [
        { choiceId: 'c1', status: 1, comment: 'ここがいい' },
        { choiceId: 'c2', status: null, comment: '検討中' },
      ],
    });
    assert.equal(ok.ok, true);

    assert.equal(
      validateUpdateChoiceAnswers({
        answers: [{ choiceId: '', status: 1 }],
      }).ok,
      false,
    );
    assert.equal(
      validateUpdateChoiceAnswers({
        answers: [
          { choiceId: 'c1', status: 1 },
          { choiceId: 'c1', status: 2 },
        ],
      }).ok,
      false,
    );
    assert.equal(
      validateUpdateChoiceAnswers({
        answers: [{ choiceId: 'c1', status: 1, comment: 'あ'.repeat(101) }],
      }).ok,
      false,
    );
  });
});
