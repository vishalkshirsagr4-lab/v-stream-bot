import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[1]
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")

for migration in sorted((root / "migrations").glob("*.sql")):
    db.executescript(migration.read_text(encoding="utf-8"))

# Baseline schema and migrated legacy course.
general = db.execute("SELECT id FROM courses WHERE name='General'").fetchone()
assert general, "General course was not created"
general_id = general[0]

db.execute("INSERT INTO users(telegram_id, username, first_name) VALUES ('10001','member','Member')")
course_id = db.execute(
    "INSERT INTO courses(name, description) VALUES ('Python Course','Python lessons')"
).lastrowid
db.execute(
    "INSERT INTO course_channels(course_id, channel_id, channel_title) VALUES (?, ?, ?)",
    (course_id, "-1001111111111", "Python Channel"),
)
plan_id = db.execute(
    "INSERT INTO plans(course_id,name,amount_paise,duration_days) VALUES (?,?,?,?)",
    (course_id, "Monthly", 9900, 30),
).lastrowid
video_id = db.execute(
    "INSERT INTO videos(file_id,course_id,source_channel_id) VALUES (?,?,?)",
    ("telegram-file-1", course_id, "-1001111111111"),
).lastrowid
payment_id = db.execute(
    """INSERT INTO payments
       (telegram_id,plan_id,course_id,plan_name,duration_days,payment_link_id,amount_paise,status)
       VALUES (?,?,?,?,?,?,?,'awaiting_payment')""",
    ("10001", plan_id, course_id, "Monthly", 30, "manual-test-1", 9900),
).lastrowid

db.execute(
    "INSERT INTO user_course_selection(telegram_id,course_id) VALUES (?,?)",
    ("10001", course_id),
)
db.execute(
    "INSERT INTO course_trials(telegram_id,course_id,remaining) VALUES (?,?,5)",
    ("10001", course_id),
)
db.execute(
    "INSERT INTO payment_utr_sessions_multi(telegram_id,payment_id) VALUES (?,?)",
    ("10001", payment_id),
)

# One user can hold subscriptions for multiple courses and multiple payment requests.
db.execute(
    """INSERT INTO subscriptions(payment_id,telegram_id,course_id,plan_name,starts_at,expires_at,status)
       VALUES (?,?,?,'Monthly',datetime('now'),datetime('now','+30 days'),'active')""",
    (payment_id, "10001", course_id),
)
db.execute(
    """INSERT INTO subscriptions(payment_id,telegram_id,course_id,plan_name,starts_at,expires_at,status)
       VALUES (NULL,?,?, 'General Access',datetime('now'),datetime('now','+7 days'),'active')""",
    ("10001", general_id),
)

# A channel can be reassigned only after its previous active mapping is disabled.
db.execute("UPDATE course_channels SET active=0 WHERE channel_id='-1001111111111'")
db.execute(
    "INSERT INTO course_channels(course_id,channel_id,channel_title) VALUES (?,?,?)",
    (general_id, "-1001111111111", "Reassigned Channel"),
)

assert db.execute("SELECT COUNT(*) FROM subscriptions WHERE telegram_id='10001'").fetchone()[0] == 2
assert db.execute("SELECT COUNT(*) FROM videos WHERE course_id=?", (course_id,)).fetchone()[0] == 1
assert db.execute("SELECT COUNT(*) FROM payment_utr_sessions_multi WHERE telegram_id='10001'").fetchone()[0] == 1

print("All D1 migrations and multi-course schema checks passed.")
