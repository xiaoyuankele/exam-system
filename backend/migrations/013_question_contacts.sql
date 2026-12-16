-- The first observed work on any version owns first-answer eligibility.
-- A prepared task alone is not evidence of work.
CREATE TABLE question_contacts (
    question_key TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    assisted INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (task_id, question_id) REFERENCES task_questions(task_id, question_id)
);

-- Older drafts have no edit time. Prefer dated submissions where available.
INSERT OR IGNORE INTO question_contacts(question_key, task_id, question_id, assisted)
SELECT q.question_key, a.task_id, q.id, coalesce(d.payload ->> 'confidence' = 'assisted', 0)
FROM attempts a JOIN task_questions tq ON tq.task_id = a.task_id
JOIN question_versions q ON q.id = tq.question_id
LEFT JOIN task_decisions d ON d.task_id = a.task_id AND d.question_id = q.id
ORDER BY julianday(a.submitted_at), a.rowid;

INSERT OR IGNORE INTO question_contacts(question_key, task_id, question_id, assisted)
SELECT q.question_key, d.task_id, q.id, d.payload ->> 'confidence' = 'assisted'
FROM task_decisions d JOIN question_versions q ON q.id = d.question_id
WHERE d.payload ->> 'selected' IS NOT NULL OR d.payload ->> 'confidence' <> 'unknown'
   OR trim(d.payload ->> 'note') <> '' OR json_array_length(d.payload, '$.choices') > 0
   OR json_array_length(d.payload, '$.excluded') > 0 OR json_array_length(d.payload, '$.uncertain') > 0
ORDER BY d.rowid;

INSERT OR IGNORE INTO question_contacts(question_key, task_id, question_id)
SELECT q.question_key, n.task_id, q.id FROM annotations n JOIN question_versions q ON q.id = n.question_id
ORDER BY n.rowid;

INSERT OR IGNORE INTO question_contacts(question_key, task_id, question_id)
SELECT q.question_key, p.task_id, q.id FROM paper_pages p, json_each(p.regions_json) r
JOIN question_versions q ON q.id = r.value ->> 'question_id';

CREATE TRIGGER first_contact_on_submission AFTER INSERT ON attempts
BEGIN
    INSERT OR IGNORE INTO question_contacts(question_key, task_id, question_id)
    SELECT q.question_key, NEW.task_id, q.id FROM task_questions tq
    JOIN question_versions q ON q.id = tq.question_id WHERE tq.task_id = NEW.task_id;
END;
