CREATE TABLE skip_detection_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
INSERT INTO skip_detection_settings VALUES (1, 1);

CREATE TABLE skip_detection_seasons (
    season_id INTEGER PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
    signature TEXT NOT NULL
);

CREATE TABLE skip_markers (
    file_id INTEGER NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    size INTEGER,
    mtime INTEGER,
    kind TEXT NOT NULL CHECK (kind IN ('intro', 'credits')),
    source TEXT NOT NULL CHECK (source IN ('chapter', 'audio', 'manual', 'disabled')),
    start_s REAL,
    end_s REAL,
    confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
    PRIMARY KEY (file_id, item_id, kind, source)
);
