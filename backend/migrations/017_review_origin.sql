ALTER TABLE plan_items ADD COLUMN review_concept_id TEXT REFERENCES learning_concepts(id);

-- The editable concept_id may already point elsewhere. Use only an unambiguous
-- match for the original map label, including recorded names from before a rename.
WITH names(module, topic, concept_id) AS (
    SELECT module, concept, id FROM learning_concepts
    UNION ALL
    SELECT c.module, n.name, c.id FROM learning_concepts c JOIN learning_names n ON n.concept_id = c.id
    UNION ALL
    SELECT module, topic, concept_id FROM knowledge_checks
    UNION ALL
    SELECT entry_json ->> 'module', entry_json ->> 'concept', concept_id FROM learning_records
), origins AS (
    SELECT module, topic, MIN(concept_id) AS concept_id FROM names
    GROUP BY module, topic HAVING COUNT(DISTINCT concept_id) = 1
)
UPDATE plan_items AS p SET review_concept_id = o.concept_id
FROM origins AS o WHERE p.review_module = o.module AND p.review_topic = o.topic;

-- Names can change or be reused by another concept. Rows adopted with no concept
-- still have the date and built-in catalog name as their only identity.
DROP INDEX scheduled_topic_per_day;
CREATE UNIQUE INDEX scheduled_topic_per_day ON plan_items(day, review_module, review_topic)
    WHERE review_concept_id IS NULL AND review_topic IS NOT NULL AND status <> 'cancelled';
