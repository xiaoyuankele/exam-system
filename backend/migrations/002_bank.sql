-- A date is reserved only for a scheduled task. Unscheduled practice tasks use NULL.
CREATE TABLE tasks_new (
    id TEXT PRIMARY KEY NOT NULL,
    scheduled_date TEXT UNIQUE,
    title TEXT NOT NULL
);
INSERT INTO tasks_new SELECT id, scheduled_date, title FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;

CREATE TABLE bank_assets (
    id TEXT PRIMARY KEY NOT NULL,
    media_type TEXT NOT NULL,
    image_bytes BLOB NOT NULL
);
CREATE TABLE bank_imports (
    id TEXT PRIMARY KEY NOT NULL,
    paper TEXT NOT NULL,
    staged_json TEXT NOT NULL,
    issues_json TEXT NOT NULL,
    result_json TEXT
);
CREATE TABLE bank_import_assets (
    import_id TEXT NOT NULL REFERENCES bank_imports(id),
    asset_id TEXT NOT NULL REFERENCES bank_assets(id),
    PRIMARY KEY (import_id, asset_id)
);
CREATE TABLE bank_materials (
    version_id TEXT PRIMARY KEY NOT NULL,
    document_json TEXT NOT NULL
);
CREATE TABLE bank_versions (
    question_id TEXT PRIMARY KEY NOT NULL REFERENCES question_versions(id),
    paper TEXT NOT NULL,
    qid TEXT NOT NULL,
    number INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    material_version_id TEXT REFERENCES bank_materials(version_id),
    images_json TEXT NOT NULL,
    explanation TEXT NOT NULL,
    explanation_images_json TEXT NOT NULL,
    UNIQUE (paper, qid, fingerprint)
);
-- Images allowed on the practice route include the stem, options and material.
CREATE TABLE bank_practice_images (
    question_id TEXT NOT NULL REFERENCES bank_versions(question_id),
    asset_id TEXT NOT NULL REFERENCES bank_assets(id),
    PRIMARY KEY (question_id, asset_id)
);
CREATE VIEW bank_current AS
    SELECT b.*, q.stem, q.version
    FROM bank_versions b JOIN question_versions q ON q.id = b.question_id
    WHERE NOT EXISTS (
        SELECT 1 FROM question_versions later
        WHERE later.question_key = q.question_key AND later.version > q.version
    );
