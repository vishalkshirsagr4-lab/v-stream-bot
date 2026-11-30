DROP INDEX IF EXISTS idx_course_channel_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_course_channel_unique
ON course_channels(channel_id)
WHERE active=1;
