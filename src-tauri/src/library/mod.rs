//! 本地曲库：SQLite 元数据 + 受管文件目录。由 Rust 后端独占，前端只通过 IPC 访问。
//!
//! 目录布局（均在应用数据目录下）：
//! - `library.db`：元数据与索引的事实来源；
//! - `library/files/<sha256>.<ext>`：受管乐谱文件，文件名由内容哈希生成，不使用用户文件名；
//! - `library/staging/`：导入暂存与删除回收站，启动时恢复或清理。

pub mod commands;
pub mod error;
pub mod fsops;
pub mod handle;
pub mod history;
pub mod import;
pub mod maintenance;
pub mod migrations;
pub mod model;
pub mod norm;
pub mod playlists;
pub mod query;
pub mod scanner;
pub mod tags;
pub mod tracker;

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, Transaction, TransactionBehavior};

pub use error::{LibraryError, LibraryResult};
use fsops::{FileOps, RealFs};

/// 曲库使用的三个路径
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LibraryPaths {
    pub db_file: PathBuf,
    pub files_dir: PathBuf,
    pub staging_dir: PathBuf,
}

impl LibraryPaths {
    /// 与 `AppPaths` 相同的布局：`<data_dir>/library.db` 与 `<data_dir>/library/{files,staging}`
    pub fn under(data_dir: &Path) -> Self {
        Self {
            db_file: data_dir.join("library.db"),
            files_dir: data_dir.join("library").join("files"),
            staging_dir: data_dir.join("library").join("staging"),
        }
    }
}

pub struct LibraryService {
    conn: Mutex<Connection>,
    paths: LibraryPaths,
    fs: Arc<dyn FileOps>,
    /// 前端当前从曲库打开的歌曲；播放跟踪器在首次真正发音时据此记录历史
    active_song: Mutex<Option<i64>>,
    staging_counter: AtomicU64,
}

/// 当前时间（unix 毫秒）
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

impl LibraryService {
    pub fn open(paths: LibraryPaths) -> LibraryResult<Self> {
        Self::open_with_fs(paths, Arc::new(RealFs))
    }

    /// 测试用：注入会失败的文件操作
    pub fn open_with_fs(paths: LibraryPaths, fs: Arc<dyn FileOps>) -> LibraryResult<Self> {
        std::fs::create_dir_all(&paths.files_dir)?;
        std::fs::create_dir_all(&paths.staging_dir)?;
        let mut conn = Connection::open(&paths.db_file)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let integrity: String = conn.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
        if integrity != "ok" {
            return Err(LibraryError::Database(format!(
                "Library integrity check failed: {integrity}"
            )));
        }
        let version = migrations::run_migrations(&mut conn, migrations::MIGRATIONS, |applied| {
            log_event(&format!(
                "migration {} applied ({})",
                applied.version, applied.name
            ));
        })?;
        let service = Self {
            conn: Mutex::new(conn),
            paths,
            fs,
            active_song: Mutex::new(None),
            staging_counter: AtomicU64::new(0),
        };
        service.recover_staging();
        log_event(&format!("opened, schema version {version}"));
        Ok(service)
    }

    pub fn paths(&self) -> &LibraryPaths {
        &self.paths
    }

    pub fn schema_version(&self) -> LibraryResult<i64> {
        migrations::current_version(&self.lock())
    }

    pub fn set_active_song(&self, song_id: Option<i64>) {
        *self
            .active_song
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = song_id;
    }

    pub fn active_song(&self) -> Option<i64> {
        *self
            .active_song
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 在一个 IMMEDIATE 事务里执行；`f` 返回 Err 时回滚
    pub(crate) fn with_tx<T>(
        &self,
        f: impl FnOnce(&Transaction<'_>) -> LibraryResult<T>,
    ) -> LibraryResult<T> {
        let mut conn = self.lock();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = f(&tx)?;
        tx.commit()?;
        Ok(value)
    }

    pub(crate) fn managed_path(&self, managed_name: &str) -> PathBuf {
        self.paths.files_dir.join(managed_name)
    }

    pub fn repository_temp_path(&self) -> PathBuf {
        self.paths
            .staging_dir
            .join(format!("repository-{}.gmlib", uuid::Uuid::new_v4()))
    }

    pub fn repository_part_path(&self, id: &str) -> PathBuf {
        self.paths.staging_dir.join(format!("repository-{id}.part"))
    }

    pub(crate) fn stage_bytes(
        &self,
        prefix: &str,
        hash: &str,
        bytes: &[u8],
    ) -> LibraryResult<PathBuf> {
        let path = self.next_staging_name(prefix, hash);
        self.fs.write_new(&path, bytes)?;
        Ok(path)
    }

    pub(crate) fn move_managed(&self, from: &Path, to: &Path) -> LibraryResult<()> {
        self.fs.rename(from, to).map_err(Into::into)
    }

    pub(crate) fn remove_staged(&self, path: &Path) {
        let _ = self.fs.remove(path);
    }

    pub(crate) fn next_staging_name(&self, prefix: &str, sha256: &str) -> PathBuf {
        let n = self
            .staging_counter
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.paths
            .staging_dir
            .join(format!("{prefix}-{sha256}-{}-{n}.tmp", std::process::id()))
    }
}

/// 库操作日志：只写哈希 / 歌曲 ID / 计数，绝不输出文件内容
pub(crate) fn log_event(message: &str) {
    eprintln!("[library] {message}");
}
