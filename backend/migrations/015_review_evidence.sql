ALTER TABLE review_items ADD COLUMN rule_mode TEXT;
ALTER TABLE task_decisions ADD COLUMN hint_used INTEGER NOT NULL DEFAULT 0;
UPDATE task_decisions SET hint_used = 1 WHERE payload ->> 'confidence' = 'assisted';
ALTER TABLE question_contacts ADD COLUMN exposed_elsewhere INTEGER NOT NULL DEFAULT 0;

-- For existing records, only use another submission known to have preceded
-- the owner's submission. An undated hint is evidence only while still open.
UPDATE question_contacts AS first SET exposed_elsewhere = 1
WHERE EXISTS (
    SELECT 1 FROM question_versions q
    JOIN task_questions tq ON tq.question_id = q.id
    LEFT JOIN attempts other ON other.task_id = tq.task_id
    LEFT JOIN attempts own ON own.task_id = first.task_id
    LEFT JOIN task_decisions d ON d.task_id = tq.task_id AND d.question_id = q.id
    WHERE q.question_key = first.question_key AND tq.task_id <> first.task_id
      AND (other.rowid < own.rowid OR (own.id IS NULL AND (other.id IS NOT NULL OR d.hint_used = 1)))
);

-- Another window has just revealed the answer. Never change a finalized first attempt.
CREATE TRIGGER protect_open_first_contact AFTER INSERT ON attempts
BEGIN
    UPDATE question_contacts SET exposed_elsewhere = 1
    WHERE task_id <> NEW.task_id
      AND NOT EXISTS (SELECT 1 FROM attempts WHERE task_id = question_contacts.task_id)
      AND question_key IN (
          SELECT q.question_key FROM task_questions tq JOIN question_versions q ON q.id = tq.question_id
          WHERE tq.task_id = NEW.task_id
      );
END;
