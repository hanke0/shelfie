-- 网页阅读器标注：pos_format 增加 `cfi`（MOBI）。SQLite 无法修改 CHECK，需重建表；
-- 删除旧表会级联清空同步状态，因此先备份再恢复

CREATE TABLE annotation_sync_states_backup AS SELECT * FROM annotation_sync_states;
DROP TABLE annotation_sync_states;

CREATE TABLE book_annotations_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    text TEXT NOT NULL DEFAULT '',
    note TEXT,
    chapter TEXT,
    drawer TEXT NOT NULL DEFAULT 'lighten',
    color TEXT,
    pos_format TEXT NOT NULL CHECK (pos_format IN ('xpointer', 'pdf', 'cfi')),
    pos0 TEXT NOT NULL,
    pos1 TEXT,
    pageno INTEGER,
    -- KOReader 身份时间（无时区 `YYYY-MM-DD HH:MM:SS`），与 pos0 一起构成设备端 key
    device_datetime TEXT NOT NULL,
    device_updated TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    -- 仅在内容变化时更新
    updated_at TEXT NOT NULL,
    deleted_at TEXT
);

INSERT INTO book_annotations_new
    (id, user_id, book_id, text, note, chapter, drawer, color, pos_format, pos0, pos1, pageno,
     device_datetime, device_updated, version, created_at, updated_at, deleted_at)
SELECT id, user_id, book_id, text, note, chapter, drawer, color, pos_format, pos0, pos1, pageno,
       device_datetime, device_updated, version, created_at, updated_at, deleted_at
FROM book_annotations;

DROP TABLE book_annotations;
ALTER TABLE book_annotations_new RENAME TO book_annotations;

CREATE INDEX idx_book_annotations_user_book ON book_annotations(user_id, book_id);
CREATE INDEX idx_book_annotations_identity ON book_annotations(user_id, book_id, device_datetime, pos0);

CREATE TABLE annotation_sync_states (
    annotation_id INTEGER NOT NULL REFERENCES book_annotations(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    external_key TEXT NOT NULL,
    external_datetime TEXT,
    -- 0 = 已下发但设备未确认
    last_applied_version INTEGER NOT NULL DEFAULT 0,
    delete_acked_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (annotation_id, device_id)
);

INSERT INTO annotation_sync_states
    (annotation_id, device_id, external_key, external_datetime, last_applied_version,
     delete_acked_at, updated_at)
SELECT annotation_id, device_id, external_key, external_datetime, last_applied_version,
       delete_acked_at, updated_at
FROM annotation_sync_states_backup;

DROP TABLE annotation_sync_states_backup;

CREATE INDEX idx_annotation_sync_states_device ON annotation_sync_states(device_id, external_key);
