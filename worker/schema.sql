-- ITuDoco（日程調整掲示板）D1 データベーススキーマ
-- 設計書 §7 および §10A（希望タブ）準拠

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  decided_date TEXT,
  record_memo TEXT NOT NULL DEFAULT '',
  prev_event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  choice_title TEXT NOT NULL DEFAULT '希望',
  line_share_text TEXT,
  wish_line_share_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS candidate_dates (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (event_id, date)
);

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  position INTEGER NOT NULL,
  date_comment TEXT NOT NULL DEFAULT '',
  wish_comment TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE (event_id, name_key)
);

CREATE TABLE IF NOT EXISTS answers (
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  date TEXT NOT NULL,
  status INTEGER CHECK (status IN (1, 2, 3)),
  comment TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (participant_id, date),
  FOREIGN KEY (event_id, date)
    REFERENCES candidate_dates(event_id, date) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_answers_event ON answers(event_id);
CREATE INDEX IF NOT EXISTS idx_answers_date ON answers(event_id, date);

CREATE TABLE IF NOT EXISTS choices (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_choices_event ON choices(event_id);

CREATE TABLE IF NOT EXISTS choice_answers (
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  choice_id TEXT NOT NULL REFERENCES choices(id) ON DELETE CASCADE,
  status INTEGER CHECK (status IN (1, 2, 3)),
  comment TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (participant_id, choice_id)
);

CREATE TABLE IF NOT EXISTS auth_failures (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_failures ON auth_failures(ip_hash, at);
