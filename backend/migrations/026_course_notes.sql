-- Every save appends a full version. Nothing is written into materials or the
-- learning, grading, planning, and time ledgers.
CREATE TABLE course_note_versions (
    note_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    material_id TEXT NOT NULL REFERENCES materials(id),
    material_title TEXT NOT NULL,
    fields_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (note_id, revision)
);
CREATE INDEX course_notes_by_material ON course_note_versions(material_id, updated_at DESC);
CREATE INDEX course_notes_by_time ON course_note_versions(updated_at DESC);
CREATE VIEW course_notes_current AS
    SELECT v.*, v.rowid AS sequence FROM course_note_versions v
    WHERE NOT EXISTS (
        SELECT 1 FROM course_note_versions newer
        WHERE newer.note_id=v.note_id AND newer.revision>v.revision
    );

CREATE TABLE course_note_refs (
    note_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('capture','bookmark','example','scratch','knowledge')),
    ref_id TEXT NOT NULL,
    module TEXT NOT NULL,
    topic TEXT NOT NULL,
    origin TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    detached INTEGER NOT NULL DEFAULT 0 CHECK (detached IN (0,1)),
    PRIMARY KEY (note_id, revision, ordinal),
    UNIQUE (note_id, revision, kind, ref_id, module, topic),
    FOREIGN KEY (note_id, revision) REFERENCES course_note_versions(note_id, revision)
);
CREATE INDEX course_reference_target ON course_note_refs(kind, ref_id, module, topic, note_id, revision);
CREATE INDEX course_note_prior_source ON course_note_refs(note_id, kind, ref_id, module, topic, revision DESC);

-- A reusable UUID must never redirect an old note. Keep snapshots immutable,
-- and mark only the lifetime of the old source as ended.
CREATE TRIGGER note_bookmark_removed AFTER DELETE ON material_bookmarks BEGIN
    UPDATE course_note_refs SET detached=1 WHERE kind='bookmark' AND ref_id=OLD.id;
END;
CREATE TRIGGER note_capture_removed AFTER DELETE ON learning_captures BEGIN
    UPDATE course_note_refs SET detached=1 WHERE kind='capture' AND ref_id=OLD.id;
END;
CREATE TRIGGER note_example_removed AFTER DELETE ON material_questions BEGIN
    UPDATE course_note_refs SET detached=1 WHERE kind='example' AND ref_id=OLD.id;
END;
CREATE TRIGGER note_scratch_removed AFTER DELETE ON scratch_sheets BEGIN
    UPDATE course_note_refs SET detached=1 WHERE kind='scratch' AND ref_id=OLD.id;
END;

-- A topic may first exist only in the question bank (origin '[]'). Pin its
-- first personal concept in the creating transaction. Never replace that ID.
CREATE TRIGGER note_topic_first_concept AFTER INSERT ON learning_concepts BEGIN
    UPDATE course_note_refs SET origin=json_array(NEW.id)
    WHERE kind='knowledge' AND ref_id='' AND module=NEW.module AND topic=NEW.concept
      AND origin='[]' AND detached=0
      AND EXISTS (SELECT 1 FROM question_classifications
                  WHERE module=NEW.module AND topic=NEW.concept);
END;

-- A bank-only name stops identifying this topic once the final classified
-- question is moved away. Reusing the name later starts a separate lifetime.
CREATE TRIGGER note_topic_reclassified AFTER UPDATE OF module, topic ON question_classifications
WHEN OLD.module <> NEW.module OR OLD.topic <> NEW.topic BEGIN
    UPDATE course_note_refs SET detached=1
    WHERE kind='knowledge' AND ref_id='' AND module=OLD.module AND topic=OLD.topic
      AND origin='[]' AND detached=0
      AND NOT EXISTS (SELECT 1 FROM question_classifications
                      WHERE module=OLD.module AND topic=OLD.topic);
END;
