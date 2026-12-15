CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    scheduled_date TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL
);

-- The public question ID identifies this specific version. A revision gets a new ID.
CREATE TABLE question_versions (
    id TEXT PRIMARY KEY NOT NULL,
    question_key TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    source TEXT NOT NULL,
    stem TEXT NOT NULL,
    options_json TEXT NOT NULL,
    correct_option_id TEXT NOT NULL,
    UNIQUE (question_key, version)
);

CREATE TABLE task_questions (
    task_id TEXT NOT NULL REFERENCES tasks(id),
    question_id TEXT NOT NULL REFERENCES question_versions(id),
    position INTEGER NOT NULL,
    points INTEGER NOT NULL CHECK (points > 0),
    PRIMARY KEY (task_id, question_id),
    UNIQUE (task_id, position)
);

CREATE TABLE question_images (
    id TEXT PRIMARY KEY NOT NULL,
    question_id TEXT NOT NULL REFERENCES question_versions(id),
    position INTEGER NOT NULL,
    alt TEXT NOT NULL,
    media_type TEXT NOT NULL,
    image_bytes BLOB NOT NULL,
    UNIQUE (question_id, position)
);

CREATE TABLE attempts (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    answers_json TEXT NOT NULL,
    grading_snapshot_json TEXT NOT NULL,
    score INTEGER NOT NULL CHECK (score >= 0),
    max_score INTEGER NOT NULL CHECK (max_score >= score)
);
