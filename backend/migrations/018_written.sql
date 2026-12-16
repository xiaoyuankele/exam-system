ALTER TABLE question_versions ADD COLUMN word_limit INTEGER CHECK (word_limit > 0);
ALTER TABLE question_versions ADD COLUMN self_max_score INTEGER CHECK (self_max_score > 0);
ALTER TABLE question_versions ADD COLUMN reference_answer TEXT;

CREATE TABLE written_assessments (
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    question_id TEXT NOT NULL REFERENCES question_versions(id),
    score REAL CHECK (score >= 0),
    reflection TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version >= 1),
    assessed_at TEXT NOT NULL,
    PRIMARY KEY (attempt_id, question_id)
);
