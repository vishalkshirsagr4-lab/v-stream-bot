PRAGMA foreign_keys = OFF;

CREATE TABLE videos_multi_course (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id TEXT NOT NULL,
  file_unique_id TEXT,
  caption TEXT,
  channel_message_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  course_id INTEGER NOT NULL REFERENCES courses(id),
  source_channel_id TEXT,
  UNIQUE(file_id, course_id)
);

INSERT INTO videos_multi_course(id,file_id,file_unique_id,caption,channel_message_id,created_at,course_id,source_channel_id)
SELECT id,file_id,file_unique_id,caption,channel_message_id,created_at,course_id,source_channel_id
FROM videos
WHERE course_id IS NOT NULL;

DROP TABLE videos;
ALTER TABLE videos_multi_course RENAME TO videos;

CREATE INDEX IF NOT EXISTS idx_videos_created ON videos(created_at);
CREATE INDEX IF NOT EXISTS idx_videos_course ON videos(course_id, created_at);

PRAGMA foreign_keys = ON;
