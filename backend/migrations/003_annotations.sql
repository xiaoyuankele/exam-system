CREATE TABLE annotations (
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    target TEXT NOT NULL CHECK (target IN ('stem', 'option')),
    option_id TEXT,
    start_offset INTEGER,
    end_offset INTEGER,
    quote TEXT NOT NULL,
    note TEXT NOT NULL,
    PRIMARY KEY (task_id, id),
    FOREIGN KEY (task_id, question_id) REFERENCES task_questions(task_id, question_id),
    CHECK ((target = 'stem' AND option_id IS NULL)
        OR (target = 'option' AND option_id IS NOT NULL)),
    CHECK ((start_offset IS NULL AND end_offset IS NULL AND quote = '')
        OR (start_offset IS NOT NULL AND end_offset IS NOT NULL
            AND start_offset >= 0 AND start_offset < end_offset AND quote != ''))
);
