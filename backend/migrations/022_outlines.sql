CREATE TABLE outline_versions (
    document_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version > 0),
    title TEXT NOT NULL,
    filename TEXT NOT NULL,
    digest TEXT NOT NULL,
    root_key TEXT,
    updated_at TEXT NOT NULL,
    node_count INTEGER NOT NULL,
    nodes_json TEXT NOT NULL,
    PRIMARY KEY (document_id, version),
    UNIQUE (document_id, digest)
);
CREATE INDEX outline_by_digest ON outline_versions(digest);
CREATE VIEW current_outlines AS SELECT * FROM outline_versions o WHERE NOT EXISTS (
    SELECT 1 FROM outline_versions newer WHERE newer.document_id = o.document_id AND newer.version > o.version
);
CREATE TABLE outline_previews (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    filename TEXT NOT NULL,
    digest TEXT NOT NULL,
    document_id TEXT,
    base_version INTEGER NOT NULL,
    status TEXT NOT NULL,
    nodes_json TEXT NOT NULL,
    explicit_new INTEGER NOT NULL,
    result_json TEXT
);
CREATE TABLE outline_bindings (
    document_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    node_id TEXT NOT NULL,
    concept_id TEXT NOT NULL REFERENCES learning_concepts(id),
    PRIMARY KEY (document_id, version, node_id),
    FOREIGN KEY (document_id, version) REFERENCES outline_versions(document_id, version)
);
CREATE INDEX outline_by_concept ON outline_bindings(concept_id);
CREATE TABLE concept_links (
    id TEXT PRIMARY KEY,
    from_id TEXT NOT NULL REFERENCES learning_concepts(id),
    to_id TEXT NOT NULL REFERENCES learning_concepts(id),
    reason TEXT NOT NULL,
    CHECK (from_id <> to_id)
);
CREATE UNIQUE INDEX unique_concept_pair ON concept_links(min(from_id, to_id), max(from_id, to_id));
