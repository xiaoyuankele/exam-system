CREATE TABLE learning_imports (
    id TEXT PRIMARY KEY NOT NULL,
    archive_json TEXT NOT NULL,
    base_json TEXT NOT NULL,
    issues_json TEXT NOT NULL,
    result_json TEXT
);

CREATE TABLE learning_concepts (
    id TEXT PRIMARY KEY NOT NULL,
    module TEXT NOT NULL,
    concept TEXT NOT NULL,
    reflection TEXT NOT NULL DEFAULT '',
    resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0, 1)),
    defer_until TEXT
);

-- Canonical names and aliases share the same namespace within a module.
CREATE TABLE learning_names (
    module_key TEXT NOT NULL,
    name_key TEXT NOT NULL,
    name TEXT NOT NULL,
    concept_id TEXT NOT NULL REFERENCES learning_concepts(id),
    PRIMARY KEY (module_key, name_key)
);

CREATE TABLE learning_records (
    day TEXT NOT NULL,
    source_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    source TEXT NOT NULL,
    concept_id TEXT NOT NULL REFERENCES learning_concepts(id),
    entry_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    PRIMARY KEY (day, source_id, entry_id, revision),
    UNIQUE (day, source_id, entry_id, fingerprint)
);

CREATE VIEW learning_current AS
    SELECT r.*, r.rowid AS sequence
    FROM learning_records r
    WHERE NOT EXISTS (
        SELECT 1 FROM learning_records newer
        WHERE (newer.day, newer.source_id, newer.entry_id) = (r.day, r.source_id, r.entry_id)
          AND newer.revision > r.revision
    );

CREATE TABLE learning_links (
    concept_id TEXT NOT NULL REFERENCES learning_concepts(id),
    paper TEXT NOT NULL,
    qid TEXT NOT NULL,
    PRIMARY KEY (concept_id, paper, qid)
);

CREATE TABLE learning_practices (
    task_id TEXT PRIMARY KEY NOT NULL,
    question_id TEXT NOT NULL,
    concept_id TEXT NOT NULL REFERENCES learning_concepts(id),
    mode TEXT NOT NULL DEFAULT 'unknown' CHECK (mode IN ('unknown','independent','assisted','guess','repeat')),
    FOREIGN KEY (task_id, question_id) REFERENCES task_questions(task_id, question_id)
);
