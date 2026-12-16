CREATE TABLE attempt_reviews (
    attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES attempts(id),
    status TEXT NOT NULL CHECK (status IN ('ready','running','failed')),
    source TEXT NOT NULL DEFAULT 'rules' CHECK (source IN ('rules','local')),
    summary TEXT NOT NULL,
    error TEXT,
    worker_pid INTEGER,
    job_id TEXT UNIQUE
);

CREATE TABLE review_items (
    attempt_id TEXT NOT NULL REFERENCES attempt_reviews(attempt_id),
    question_id TEXT NOT NULL REFERENCES question_versions(id),
    priority INTEGER NOT NULL,
    signals_json TEXT NOT NULL,
    evidence_json TEXT NOT NULL,
    prompt TEXT NOT NULL,
    suggestion TEXT NOT NULL,
    ai_prompt TEXT,
    cause TEXT NOT NULL DEFAULT '',
    reflection TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 0,
    plan_item_id TEXT UNIQUE REFERENCES plan_items(id),
    concept_id TEXT REFERENCES learning_concepts(id),
    adoption_json TEXT,
    PRIMARY KEY (attempt_id, question_id)
);
CREATE INDEX review_priority ON review_items(attempt_id, priority);
