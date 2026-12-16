CREATE TABLE plan_stages (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    start_day TEXT NOT NULL,
    end_day TEXT NOT NULL CHECK (end_day >= start_day),
    goal TEXT NOT NULL,
    archived INTEGER NOT NULL CHECK (archived IN (0, 1))
);

CREATE TABLE plan_focuses (
    id TEXT PRIMARY KEY NOT NULL,
    stage_id TEXT NOT NULL REFERENCES plan_stages(id),
    week_start TEXT NOT NULL,
    title TEXT NOT NULL
);
CREATE INDEX plan_focus_week ON plan_focuses(week_start);

CREATE TABLE plan_items (
    id TEXT PRIMARY KEY NOT NULL,
    day TEXT NOT NULL,
    original_day TEXT NOT NULL,
    title TEXT NOT NULL,
    activity TEXT NOT NULL CHECK (activity IN ('theory', 'practice', 'mock', 'review')),
    minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
    criterion TEXT NOT NULL,
    focus_id TEXT REFERENCES plan_focuses(id),
    original_focus_id TEXT REFERENCES plan_focuses(id),
    concept_id TEXT REFERENCES learning_concepts(id),
    status TEXT NOT NULL CHECK (status IN ('todo', 'done', 'cancelled'))
);
CREATE INDEX plan_items_by_day ON plan_items(day, status);

ALTER TABLE study_entries ADD COLUMN plan_item_id TEXT REFERENCES plan_items(id);
CREATE INDEX study_entries_by_task ON study_entries(plan_item_id) WHERE plan_item_id IS NOT NULL;
