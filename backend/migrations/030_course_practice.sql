-- A correctable per-example label is distinct from evidence of contact.
CREATE TABLE course_labels (
    example_id TEXT PRIMARY KEY REFERENCES material_questions(id) ON DELETE CASCADE,
    label TEXT NOT NULL CHECK (label IN ('unknown','unseen','taught')),
    contacted INTEGER NOT NULL CHECK (contacted IN (0,1))
);
-- Only opaque identifiers survive a source purge. Never update a past attempt.
CREATE TABLE course_contacts (
    question_key TEXT NOT NULL,
    witness TEXT NOT NULL,
    taught INTEGER NOT NULL CHECK (taught IN (0,1)),
    PRIMARY KEY (question_key, witness)
);
CREATE VIEW course_known AS
    SELECT question_key, CASE max(taught) WHEN 1 THEN 'taught' ELSE 'known' END AS exposure
    FROM course_contacts GROUP BY question_key;

CREATE VIEW course_examples AS
    SELECT e.*, e.rowid AS sequence, m.title AS material_title, m.course,m.teacher,m.chapter,
           m.rowid AS material_order,b.question_id,b.number,q.question_type,
           coalesce(c.module,m.module) AS module,coalesce(c.category,'未分类') AS category,
           coalesce(c.topic,'未分类') AS topic,coalesce(l.label,'unknown') AS exposure_label,
           CASE WHEN l.label='taught' OR k.exposure='taught' THEN 'taught'
                WHEN l.contacted OR k.exposure='known' OR a.task_id IS NOT NULL OR x.first_day IS NOT NULL
                    THEN 'known'
                ELSE coalesce(l.label,'unknown') END AS exposure
    FROM visible_examples e JOIN visible_materials m ON m.id=e.material_id
    LEFT JOIN course_labels l ON l.example_id=e.id
    LEFT JOIN question_versions q ON q.id=(
        SELECT v.id FROM question_versions v WHERE v.question_key=e.question_key ORDER BY v.version DESC LIMIT 1)
    LEFT JOIN bank_versions b ON b.question_id=q.id
    LEFT JOIN question_classifications c ON c.question_key=e.question_key
    LEFT JOIN course_known k ON k.question_key=e.question_key
    LEFT JOIN question_contacts a ON a.question_key=e.question_key
    LEFT JOIN all_seen_examples x ON x.paper=b.paper AND x.qid=b.qid;

CREATE TABLE course_publications (
    example_id TEXT PRIMARY KEY,
    base_revision INTEGER NOT NULL,
    request_hash TEXT NOT NULL,
    question_id TEXT UNIQUE NOT NULL REFERENCES bank_versions(question_id),
    source_json TEXT NOT NULL
);

CREATE TABLE course_sets (
    request_id TEXT PRIMARY KEY,
    request_hash TEXT NOT NULL,
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
    count INTEGER NOT NULL,
    duplicates INTEGER NOT NULL
);
CREATE TABLE course_set_items (
    task_id TEXT NOT NULL REFERENCES course_sets(task_id),
    question_id TEXT NOT NULL,
    exposure TEXT NOT NULL CHECK (exposure IN ('unknown','unseen','taught','known')),
    sources_json TEXT NOT NULL,
    PRIMARY KEY(task_id,question_id),
    FOREIGN KEY(task_id,question_id) REFERENCES task_questions(task_id,question_id)
);

-- A lesson confirmed after selection but before submission is evidence too.
-- An already completed first answer must never be reclassified on later edits.
CREATE TABLE course_attempts (
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    question_id TEXT NOT NULL REFERENCES question_versions(id),
    exposure TEXT NOT NULL,
    PRIMARY KEY(attempt_id,question_id)
);
CREATE TRIGGER course_at_submission AFTER INSERT ON attempts BEGIN
    INSERT INTO course_attempts(attempt_id,question_id,exposure)
    SELECT NEW.id,t.question_id,
           CASE WHEN k.exposure='taught' OR s.exposure='taught' THEN 'taught'
                WHEN k.exposure='known' OR s.exposure='known' THEN 'known'
                ELSE s.exposure END
    FROM task_questions t JOIN question_versions q ON q.id=t.question_id
    LEFT JOIN course_set_items s ON s.task_id=t.task_id AND s.question_id=t.question_id
    LEFT JOIN course_known k ON k.question_key=q.question_key
    WHERE t.task_id=NEW.task_id AND (s.exposure IS NOT NULL OR k.exposure IS NOT NULL);
END;
