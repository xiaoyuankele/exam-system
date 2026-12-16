CREATE TABLE IF NOT EXISTS question_classifications (
    question_key TEXT PRIMARY KEY NOT NULL,
    module TEXT NOT NULL,
    category TEXT NOT NULL,
    topic TEXT NOT NULL,
    manual INTEGER NOT NULL CHECK (manual IN (0, 1))
);

-- The verified numbering belongs to the complete current paper. Older module
-- extracts can have the same title and overlapping question numbers.
WITH paper AS (
    SELECT q.question_key, b.qid, b.number
    FROM bank_current b JOIN question_versions q ON q.id = b.question_id
    WHERE b.paper = '2026年国家公务员录用考试《行测》题（地市级网友回忆版）'
)
INSERT INTO question_classifications(question_key, module, category, topic, manual)
SELECT question_key,
       CASE WHEN number <= 20 THEN '政治理论'
            WHEN number <= 35 THEN '常识判断'
            WHEN number <= 65 THEN '言语理解与表达'
            WHEN number <= 75 THEN '数量关系'
            WHEN number <= 110 THEN '判断推理'
            ELSE '资料分析' END,
       '未分类', '未分类', 0
FROM paper
WHERE (SELECT count(*) = 130 AND count(DISTINCT qid) = 130 AND count(DISTINCT number) = 130
              AND min(number) = 1 AND max(number) = 130 AND min(typeof(number) = 'integer') = 1
       FROM paper)
ON CONFLICT(question_key) DO NOTHING;

CREATE TABLE task_decisions (
    task_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    PRIMARY KEY (task_id, question_id),
    FOREIGN KEY (task_id, question_id) REFERENCES task_questions(task_id, question_id)
);

CREATE TABLE task_retries (
    task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id),
    attempt_id TEXT NOT NULL REFERENCES attempts(id)
);

-- A learning archive specifies the day, but not the time. Capture references
-- already seen at submission so a later review on the same day stays distinct.
CREATE TABLE attempt_exposures (
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    question_id TEXT NOT NULL REFERENCES question_versions(id),
    PRIMARY KEY (attempt_id, question_id)
);
CREATE TRIGGER capture_same_day_exposure AFTER INSERT ON attempts
BEGIN
    INSERT INTO attempt_exposures(attempt_id, question_id)
    SELECT DISTINCT NEW.id, b.question_id
    FROM learning_current l, json_each(l.entry_json, '$.question_refs') ref
    JOIN bank_versions b ON b.paper = ref.value ->> 'paper' AND b.qid = ref.value ->> 'qid'
    JOIN task_questions tq ON tq.question_id = b.question_id AND tq.task_id = NEW.task_id
    WHERE l.day = date(NEW.submitted_at, 'localtime') AND ref.value ->> 'seen' = 1;
END;
