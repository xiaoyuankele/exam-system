-- Keep the generation after a restore so a preview cannot survive an ABA cycle.
CREATE TABLE trash_state (
    kind TEXT NOT NULL CHECK (kind IN ('material','note','example','capture','scratch','record')),
    object_id TEXT NOT NULL,
    day TEXT NOT NULL DEFAULT '',
    source_id TEXT NOT NULL DEFAULT '',
    generation TEXT NOT NULL,
    deleted_at TEXT,
    PRIMARY KEY (kind, object_id, day, source_id)
);
CREATE INDEX trash_listing ON trash_state(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE TABLE trash_key (secret BLOB NOT NULL);
INSERT INTO trash_key VALUES (randomblob(32));
-- Non-reversible request IDs prevent stale clients recreating purged uploads.
CREATE TABLE retired_requests (
    digest TEXT PRIMARY KEY NOT NULL,
    generation TEXT NOT NULL DEFAULT (lower(hex(randomblob(16))))
);
CREATE TABLE pending_unlinks (filename TEXT PRIMARY KEY NOT NULL);

CREATE VIEW recycled AS SELECT * FROM trash_state WHERE deleted_at IS NOT NULL;
CREATE VIEW visible_materials AS
    SELECT m.*,m.rowid AS rowid FROM materials m
    WHERE NOT EXISTS (SELECT 1 FROM recycled WHERE kind='material' AND object_id=m.id);
CREATE VIEW visible_examples AS
    SELECT e.*,e.rowid AS rowid FROM material_questions e JOIN visible_materials m ON m.id=e.material_id
    WHERE NOT EXISTS (SELECT 1 FROM recycled WHERE kind='example' AND object_id=e.id);
CREATE VIEW visible_notes AS
    SELECT n.* FROM course_notes_current n JOIN visible_materials m ON m.id=n.material_id
    WHERE NOT EXISTS (SELECT 1 FROM recycled WHERE kind='note' AND object_id=n.note_id);
CREATE VIEW visible_sheets AS
    SELECT s.*,s.rowid AS rowid FROM scratch_sheets s
    WHERE NOT EXISTS (SELECT 1 FROM recycled WHERE kind='scratch' AND object_id=s.id);
CREATE VIEW visible_captures AS
    SELECT c.*,c.rowid AS rowid FROM learning_captures c
    WHERE NOT EXISTS (SELECT 1 FROM recycled WHERE kind='capture' AND object_id=c.id);
CREATE VIEW visible_records AS
    SELECT l.* FROM learning_current l
    WHERE NOT EXISTS (SELECT 1 FROM recycled r WHERE r.kind='record' AND r.object_id=l.entry_id
                      AND r.day=l.day AND r.source_id=l.source_id);
CREATE INDEX learning_by_concept ON learning_records(concept_id);

-- Retain progress, plans, practices and explicit relationships independently
-- of whether any archived entry about the same concept remains visible.
CREATE VIEW independent_concepts AS
    SELECT concept_id AS id FROM knowledge_checks
    UNION SELECT concept_id FROM outline_bindings
    UNION SELECT concept_id FROM learning_links
    UNION SELECT concept_id FROM learning_practices
    UNION SELECT b.concept_id FROM material_bookmarks b JOIN visible_materials m ON m.id=b.material_id
          WHERE b.concept_id IS NOT NULL
    UNION SELECT from_id FROM concept_links UNION SELECT to_id FROM concept_links
    UNION SELECT concept_id FROM review_items WHERE concept_id IS NOT NULL
    UNION SELECT concept_id FROM plan_items WHERE concept_id IS NOT NULL
    UNION SELECT review_concept_id FROM plan_items WHERE review_concept_id IS NOT NULL
    UNION SELECT concept_id FROM visible_sheets WHERE concept_id IS NOT NULL
    UNION SELECT id FROM learning_concepts WHERE trim(reflection)<>'' OR resolved OR defer_until IS NOT NULL;
CREATE VIEW visible_concepts AS
    SELECT c.*,c.rowid AS rowid FROM learning_concepts c
    WHERE EXISTS (SELECT 1 FROM visible_records v WHERE v.concept_id=c.id)
       OR c.id IN (SELECT id FROM independent_concepts);

-- Bare facts of prior exposure survive removal of the original text.
CREATE TABLE prior_exposure (
    paper TEXT NOT NULL, qid TEXT NOT NULL, day TEXT NOT NULL,
    PRIMARY KEY (paper,qid)
);

-- Usage and replay protection outlive the source PDF. The ledger stores no
-- texts or images. Keep every request and charge while removing the owner FK.
ALTER TABLE extraction_calls RENAME TO previous_calls;
CREATE TABLE extraction_calls (
    request_id TEXT PRIMARY KEY,
    material_id TEXT NOT NULL,
    page INTEGER NOT NULL,
    mode TEXT NOT NULL,
    task TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    elapsed_ms INTEGER,
    dispatched INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_micros INTEGER NOT NULL DEFAULT 0,
    reserved_micros INTEGER NOT NULL DEFAULT 0
);
INSERT INTO extraction_calls SELECT * FROM previous_calls;
DROP TABLE previous_calls;

CREATE VIEW all_seen_examples AS
    SELECT paper,qid,min(day) AS first_day FROM (
        SELECT r.value ->> 'paper' AS paper,r.value ->> 'qid' AS qid,l.day
        FROM learning_current l,json_each(l.entry_json,'$.question_refs') r
        WHERE r.value ->> 'seen'=1
        UNION ALL SELECT paper,qid,day FROM prior_exposure
    ) GROUP BY paper,qid;

DROP TRIGGER capture_same_day_exposure;
CREATE TRIGGER capture_same_day_exposure AFTER INSERT ON attempts BEGIN
    INSERT INTO attempt_exposures(attempt_id,question_id)
    SELECT DISTINCT NEW.id,b.question_id FROM (
        SELECT r.value ->> 'paper' AS paper,r.value ->> 'qid' AS qid
        FROM learning_current l,json_each(l.entry_json,'$.question_refs') r
        WHERE l.day=date(NEW.submitted_at,'localtime') AND r.value ->> 'seen'=1
        UNION SELECT paper,qid FROM prior_exposure WHERE day=date(NEW.submitted_at,'localtime')
    ) seen JOIN bank_versions b USING(paper,qid)
    JOIN task_questions tq ON tq.question_id=b.question_id AND tq.task_id=NEW.task_id;
END;
