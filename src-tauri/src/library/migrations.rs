//! 显式编号迁移。每个迁移在一个事务里执行（SQLite 的 DDL 是事务性的），失败整体回滚，
//! 数据库停留在上一个已知版本。`schema_migrations` 记录已应用的版本。

use rusqlite::{Connection, TransactionBehavior};

use super::error::{LibraryError, LibraryResult};

#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

/// 应用内置的全部迁移；新增迁移只能追加，已发布的版本不得修改
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial library schema",
        sql: include_str!("sql/001_init.sql"),
    },
    Migration {
        version: 2,
        name: "repository metadata",
        sql: include_str!("sql/002_repositories.sql"),
    },
];

/// 当前应用期望的 schema 版本
pub fn latest_version() -> i64 {
    MIGRATIONS.last().map_or(0, |m| m.version)
}

/// 已应用的最高版本；没有迁移表或没有记录时为 0
pub fn current_version(conn: &Connection) -> LibraryResult<i64> {
    let has_table: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    if !has_table {
        return Ok(0);
    }
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?)
}

/// 应用内置迁移，返回最终版本。已是最新时不做任何事（幂等）。
pub fn migrate(conn: &mut Connection) -> LibraryResult<i64> {
    run_migrations(conn, MIGRATIONS, |_| {})
}

/// 按版本升序应用 `migrations` 中尚未应用的版本。
/// 列表必须从 1 开始连续编号；未知的新版本数据库会被拒绝，避免降级损坏。
pub fn run_migrations(
    conn: &mut Connection,
    migrations: &[Migration],
    mut on_applied: impl FnMut(&Migration),
) -> LibraryResult<i64> {
    for (index, migration) in migrations.iter().enumerate() {
        if migration.version != index as i64 + 1 {
            return Err(LibraryError::Database(format!(
                "Migration list is not contiguous at version {}",
                migration.version
            )));
        }
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            name       TEXT    NOT NULL,
            applied_at INTEGER NOT NULL
        );",
    )?;
    let current = current_version(conn)?;
    let latest = migrations.last().map_or(0, |m| m.version);
    if current > latest {
        return Err(LibraryError::Database(format!(
            "The library database is version {current}, but this app only understands up to version {latest}. Update the app"
        )));
    }
    for migration in migrations.iter().filter(|m| m.version > current) {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(migration.sql).map_err(|error| {
            LibraryError::Database(format!(
                "Migration {} ({}) failed: {error}",
                migration.version, migration.name
            ))
        })?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at)
             VALUES (?1, ?2, CAST(strftime('%s', 'now') AS INTEGER) * 1000)",
            rusqlite::params![migration.version, migration.name],
        )?;
        tx.commit()?;
        on_applied(migration);
    }
    current_version(conn)
}
