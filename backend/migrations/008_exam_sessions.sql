ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'practice'
    CHECK (kind IN ('practice', 'mock', 'paper'));
ALTER TABLE tasks ADD COLUMN started_at TEXT;
ALTER TABLE tasks ADD COLUMN deadline TEXT;
CREATE INDEX mock_deadlines ON tasks(deadline) WHERE kind = 'mock';

CREATE TABLE mock_time_records (
    attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES attempts(id),
    entry_id TEXT NOT NULL UNIQUE REFERENCES study_entries(id)
);

-- Keep the actual running intervals, excluding pauses, for the overlap notice.
CREATE TABLE timer_intervals (
    entry_id TEXT NOT NULL REFERENCES study_entries(id),
    started_ns INTEGER NOT NULL,
    ended_ns INTEGER
);
CREATE UNIQUE INDEX open_timer_interval ON timer_intervals(entry_id) WHERE ended_ns IS NULL;
INSERT INTO timer_intervals(entry_id, started_ns)
SELECT id, running_since_ns FROM study_entries WHERE running_since_ns IS NOT NULL;

CREATE TABLE paper_pages (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    filename TEXT NOT NULL,
    media_type TEXT NOT NULL,
    original BLOB NOT NULL,
    regions_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX paper_pages_by_task ON paper_pages(task_id);
