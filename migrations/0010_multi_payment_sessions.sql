CREATE TABLE IF NOT EXISTS payment_utr_sessions_multi (
  telegram_id TEXT NOT NULL REFERENCES users(telegram_id),
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (telegram_id, payment_id)
);

INSERT OR IGNORE INTO payment_utr_sessions_multi(telegram_id,payment_id,updated_at)
SELECT telegram_id,payment_id,updated_at FROM payment_utr_sessions;
