ALTER TABLE question_versions ADD COLUMN question_type TEXT NOT NULL DEFAULT 'single';

ALTER TABLE plan_items ADD COLUMN review_module TEXT;
ALTER TABLE plan_items ADD COLUMN review_topic TEXT;
CREATE UNIQUE INDEX scheduled_topic_per_day ON plan_items(day, review_module, review_topic)
    WHERE review_module IS NOT NULL AND review_topic IS NOT NULL AND status <> 'cancelled';
