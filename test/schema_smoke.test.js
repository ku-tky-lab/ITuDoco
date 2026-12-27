import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Phase 2 共通基盤スキーマスモーク検証', () => {
  const schemaPath = resolve(process.cwd(), 'worker', 'schema.sql');
  const sql = readFileSync(schemaPath, 'utf-8');

  it('設計書 §7 および §10A の必須テーブルがすべて定義されている', () => {
    const requiredTables = [
      'events',
      'candidate_dates',
      'participants',
      'answers',
      'choices',
      'choice_answers',
      'auth_failures',
    ];
    for (const table of requiredTables) {
      assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`), `${table} テーブルが未定義`);
    }
  });

  it('カスケード削除および必須カラムが含まれている', () => {
    assert.match(sql, /choice_title TEXT NOT NULL DEFAULT '希望'/);
    assert.match(sql, /ON DELETE CASCADE/);
    assert.match(sql, /ON DELETE SET NULL/);
    assert.match(sql, /UNIQUE \(event_id, name_key\)/);
    assert.match(sql, /CHECK \(status IN \(1, 2, 3\)\)/);
  });
});
