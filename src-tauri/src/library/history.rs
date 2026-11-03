//! 播放历史。只在“真正开始发音”时记录一次（见 `tracker`），保留最近 1000 条。

use rusqlite::params;

use super::error::LibraryResult;
use super::model::SongSummary;
use super::tags::require_song;
use super::{LibraryService, now_ms};

/// 历史表最多保留的行数；`last_played_at` / `play_count` 存在 songs 表里，不受裁剪影响
pub const HISTORY_RETENTION: i64 = 1000;

impl LibraryService {
    /// 记录一次有意义的播放开始：更新 `last_played_at`、`play_count` 并追加历史行，三者在同一事务内
    pub fn record_play(&self, song_id: i64) -> LibraryResult<()> {
        self.with_tx(|tx| {
            require_song(tx, song_id)?;
            let now = now_ms();
            tx.execute(
                "UPDATE songs SET last_played_at = ?2, play_count = play_count + 1 WHERE id = ?1",
                params![song_id, now],
            )?;
            tx.execute(
                "INSERT INTO play_history (song_id, played_at) VALUES (?1, ?2)",
                params![song_id, now],
            )?;
            tx.execute(
                "DELETE FROM play_history WHERE id <= (SELECT MAX(id) FROM play_history) - ?1",
                [HISTORY_RETENTION],
            )?;
            Ok(())
        })
    }

    /// 最近播放：按最近一次播放时间倒序，每首歌只出现一次
    pub fn recent_songs(&self, limit: u32) -> LibraryResult<Vec<SongSummary>> {
        let page = self.query_songs(&super::model::SongQuery {
            recently_played: true,
            sort: super::model::SortKey::LastPlayedAt,
            descending: true,
            limit,
            ..Default::default()
        })?;
        Ok(page.items)
    }

    pub fn history_len(&self) -> LibraryResult<i64> {
        Ok(self
            .lock()
            .query_row("SELECT COUNT(*) FROM play_history", [], |row| row.get(0))?)
    }
}
