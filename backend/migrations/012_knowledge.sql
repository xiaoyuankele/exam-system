CREATE TABLE knowledge_checks (
    id TEXT PRIMARY KEY NOT NULL,
    concept_id TEXT NOT NULL REFERENCES learning_concepts(id),
    module TEXT NOT NULL,
    topic TEXT NOT NULL,
    builtin INTEGER NOT NULL CHECK (builtin IN (0, 1)),
    day TEXT NOT NULL,
    question TEXT,
    reference TEXT,
    answer TEXT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('again', 'hard', 'good', 'easy')),
    interval_days INTEGER NOT NULL CHECK (interval_days >= 0),
    due_day TEXT NOT NULL
);
CREATE INDEX knowledge_check_history ON knowledge_checks(concept_id, day);
