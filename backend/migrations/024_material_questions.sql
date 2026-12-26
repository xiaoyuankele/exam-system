-- Confirmed references are independent of the graded bank and the original PDF.
CREATE TABLE material_questions (
    id TEXT PRIMARY KEY NOT NULL,
    material_id TEXT NOT NULL REFERENCES materials(id),
    page INTEGER NOT NULL CHECK (page >= 1),
    candidate_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    question_key TEXT,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    UNIQUE (material_id, page, fingerprint),
    UNIQUE (material_id, page, question_key)
);
CREATE INDEX material_sources_by_key ON material_questions(question_key) WHERE question_key IS NOT NULL;

-- Reserve the request ID before a paid call. Never store prompts, PDFs, model
-- messages, image bytes, local source text or credentials in the usage ledger.
CREATE TABLE extraction_calls (
    request_id TEXT PRIMARY KEY,
    material_id TEXT NOT NULL REFERENCES materials(id),
    page INTEGER NOT NULL,
    mode TEXT NOT NULL,
    task TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    elapsed_ms INTEGER,
    dispatched INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_micros INTEGER NOT NULL DEFAULT 0,
    reserved_micros INTEGER NOT NULL DEFAULT 0
);
