CREATE TABLE IF NOT EXISTS user_course_selection (
  telegram_id TEXT PRIMARY KEY REFERENCES users(telegram_id),
  course_id INTEGER NOT NULL REFERENCES courses(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_course_channel_unique ON course_channels(channel_id);

UPDATE subscriptions
SET course_id=COALESCE(
  (SELECT p.course_id FROM payments p WHERE p.id=subscriptions.payment_id),
  (SELECT id FROM courses WHERE name='General')
)
WHERE course_id IS NULL;
