CREATE TABLE study_plans (
    week_start TEXT PRIMARY KEY NOT NULL,
    planned_minutes INTEGER NOT NULL CHECK (planned_minutes BETWEEN 1 AND 10080)
);

-- A timer becomes a completed entry in place. Its UUID stays reserved after finish.
CREATE TABLE study_entries (
    id TEXT PRIMARY KEY NOT NULL,
    day TEXT NOT NULL,
    activity TEXT NOT NULL CHECK (activity IN ('theory', 'practice', 'mock', 'review')),
    source TEXT NOT NULL CHECK (source IN ('manual', 'timer')),
    seconds INTEGER CHECK (seconds > 0),
    version INTEGER NOT NULL DEFAULT 0,
    elapsed_ns INTEGER NOT NULL DEFAULT 0 CHECK (elapsed_ns >= 0),
    running_since_ns INTEGER,
    CHECK (source = 'timer' OR seconds IS NOT NULL),
    CHECK (seconds IS NULL OR running_since_ns IS NULL)
);

-- Both running and paused timers have NULL seconds. Only one such row can exist.
CREATE UNIQUE INDEX single_study_timer ON study_entries (1) WHERE seconds IS NULL;
CREATE INDEX study_entries_by_day ON study_entries (day) WHERE seconds IS NOT NULL;
