//! 007 重建 `book_annotations`：已有标注与设备同步状态必须原样保留

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

#[tokio::test]
async fn rebuild_keeps_annotations_and_sync_states() {
    let options = SqliteConnectOptions::new()
        .in_memory(true)
        .pragma("foreign_keys", "ON");
    let db = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    let mut migrations: Vec<_> = std::fs::read_dir("migrations")
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    migrations.sort();
    for path in migrations {
        let name = path.file_name().unwrap().to_str().unwrap().to_string();
        if name.starts_with("007") {
            sqlx::raw_sql(
                r#"
                INSERT INTO users (id, username, password_hash, role) VALUES ('u', 'u', 'x', 'user');
                INSERT INTO libraries (id, name, slug, root_path) VALUES ('l', 'l', 'l', '/l');
                INSERT INTO books (id, library_id, category, book_file_path, metadata_file_path,
                    cover_path, metadata)
                VALUES ('b', 'l', 'c', '/b', '/m', '/c', '{}');
                INSERT INTO book_annotations (id, user_id, book_id, text, pos_format, pos0,
                    device_datetime, version, created_at, updated_at)
                VALUES (7, 'u', 'b', 'kept', 'xpointer', '/body', 'd', 3, 'c', 'u');
                INSERT INTO annotation_sync_states
                    (annotation_id, device_id, external_key, last_applied_version, updated_at)
                VALUES (7, 'dev', 'k', 3, 'u');
                "#,
            )
            .execute(&db)
            .await
            .unwrap();
        }
        let sql = std::fs::read_to_string(&path).unwrap();
        // 与 sqlx migrator 一致：每个迁移在事务中执行
        let mut tx = db.begin().await.unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
            .execute(&mut *tx)
            .await
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        tx.commit().await.unwrap();
    }

    let row: (String, i64, String, i64) = sqlx::query_as(
        "SELECT a.text, a.version, s.external_key, s.last_applied_version \
         FROM book_annotations a JOIN annotation_sync_states s ON s.annotation_id = a.id \
         WHERE a.id = 7",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(row, ("kept".into(), 3, "k".into(), 3));
}
