PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  welcome_media_type TEXT,
  welcome_media_file_id TEXT,
  welcome_text TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS course_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id),
  channel_id TEXT NOT NULL,
  channel_title TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(course_id, channel_id)
);

ALTER TABLE videos ADD COLUMN course_id INTEGER REFERENCES courses(id);
ALTER TABLE videos ADD COLUMN source_channel_id TEXT;
ALTER TABLE plans ADD COLUMN course_id INTEGER REFERENCES courses(id);
ALTER TABLE payments ADD COLUMN course_id INTEGER REFERENCES courses(id);
ALTER TABLE subscriptions ADD COLUMN course_id INTEGER REFERENCES courses(id);

CREATE TABLE IF NOT EXISTS course_trials (
  telegram_id TEXT NOT NULL REFERENCES users(telegram_id),
  course_id INTEGER NOT NULL REFERENCES courses(id),
  remaining INTEGER NOT NULL DEFAULT 5 CHECK (remaining >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (telegram_id, course_id)
);

CREATE TABLE IF NOT EXISTS admin_course_sessions (
  admin_id TEXT PRIMARY KEY,
  stage TEXT NOT NULL,
  course_id INTEGER,
  draft_name TEXT,
  draft_description TEXT,
  draft_welcome_media_type TEXT,
  draft_welcome_media_file_id TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO courses(name, description)
SELECT 'General', 'Existing V-Stream videos and subscriptions'
WHERE NOT EXISTS (SELECT 1 FROM courses);

UPDATE videos SET course_id=(SELECT id FROM courses WHERE name='General') WHERE course_id IS NULL;
UPDATE plans SET course_id=(SELECT id FROM courses WHERE name='General') WHERE course_id IS NULL;
UPDATE payments SET course_id=(SELECT course_id FROM plans WHERE plans.id=payments.plan_id)
WHERE course_id IS NULL AND plan_id IS NOT NULL;
UPDATE subscriptions SET course_id=(
  SELECT COALESCE(payments.course_id, (SELECT id FROM courses WHERE name='General'))
  FROM payments WHERE payments.id=subscriptions.payment_id
) WHERE course_id IS NULL;

INSERT OR IGNORE INTO course_trials(telegram_id, course_id, remaining)
SELECT users.telegram_id, courses.id, users.trial_remaining
FROM users CROSS JOIN courses
WHERE courses.name='General';

CREATE INDEX IF NOT EXISTS idx_videos_course ON videos(course_id, created_at);
CREATE INDEX IF NOT EXISTS idx_plans_course ON plans(course_id, active);
CREATE INDEX IF NOT EXISTS idx_subscriptions_course ON subscriptions(telegram_id, course_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_course_channels_channel ON course_channels(channel_id, active);
