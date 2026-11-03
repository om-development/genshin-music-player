//! 查询：搜索 / 筛选 / 排序 / 分页全部在 SQL 中完成，只返回当前页。

use std::collections::HashMap;

use rusqlite::types::Value;
use rusqlite::{Connection, params_from_iter};

use super::LibraryService;
use super::error::{LibraryError, LibraryResult};
use super::model::{
    MAX_PAGE_SIZE, SongFormat, SongPage, SongQuery, SongStatus, SongSummary, SortKey, TagRef,
};
use super::norm::like_pattern;

const SELECT_SONG: &str =
    "SELECT s.id, s.title, f.original_filename, f.format, s.status, s.status_detail,
        s.duration_ms, s.track_count, s.note_count, s.bpm, f.file_size, f.sha256,
        s.imported_at, s.last_played_at, s.play_count,
        EXISTS(SELECT 1 FROM favorites fv WHERE fv.song_id = s.id)
     FROM songs s JOIN song_files f ON f.song_id = s.id";

fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<SongSummary> {
    Ok(SongSummary {
        id: row.get(0)?,
        title: row.get(1)?,
        original_filename: row.get(2)?,
        format: SongFormat::parse(&row.get::<_, String>(3)?),
        status: SongStatus::parse(&row.get::<_, String>(4)?),
        status_detail: row.get(5)?,
        duration_ms: row.get(6)?,
        track_count: row.get(7)?,
        note_count: row.get(8)?,
        bpm: row.get(9)?,
        file_size: row.get(10)?,
        sha256: row.get(11)?,
        imported_at: row.get(12)?,
        last_played_at: row.get(13)?,
        play_count: row.get(14)?,
        favorite: row.get(15)?,
        tags: Vec::new(),
    })
}

/// 为一页歌曲一次性取回标签（避免每行一次查询）
fn attach_tags(conn: &Connection, songs: &mut [SongSummary]) -> LibraryResult<()> {
    if songs.is_empty() {
        return Ok(());
    }
    let placeholders = vec!["?"; songs.len()].join(",");
    let sql = format!(
        "SELECT st.song_id, t.id, t.name FROM song_tags st JOIN tags t ON t.id = st.tag_id
         WHERE st.song_id IN ({placeholders}) ORDER BY t.name_norm"
    );
    let mut stmt = conn.prepare(&sql)?;
    let ids = songs.iter().map(|song| Value::Integer(song.id));
    let mut by_song: HashMap<i64, Vec<TagRef>> = HashMap::new();
    let rows = stmt.query_map(params_from_iter(ids), |row| {
        Ok((
            row.get::<_, i64>(0)?,
            TagRef {
                id: row.get(1)?,
                name: row.get(2)?,
            },
        ))
    })?;
    for row in rows {
        let (song_id, tag) = row?;
        by_song.entry(song_id).or_default().push(tag);
    }
    for song in songs {
        song.tags = by_song.remove(&song.id).unwrap_or_default();
    }
    Ok(())
}

/// 筛选条件对应的 `WHERE` 片段与参数
fn build_filter(query: &SongQuery) -> (String, Vec<Value>) {
    let mut clauses: Vec<String> = Vec::new();
    let mut args: Vec<Value> = Vec::new();
    if let Some(search) = &query.search {
        for term in search.split_whitespace().take(8) {
            let pattern = like_pattern(term);
            clauses.push(
                "(s.title_norm LIKE ? ESCAPE '\\' OR f.filename_norm LIKE ? ESCAPE '\\'
                  OR EXISTS(SELECT 1 FROM song_tags st JOIN tags t ON t.id = st.tag_id
                            WHERE st.song_id = s.id AND t.name_norm LIKE ? ESCAPE '\\'))"
                    .to_string(),
            );
            args.extend(std::iter::repeat_n(Value::Text(pattern), 3));
        }
    }
    if query.favorite {
        clauses.push("EXISTS(SELECT 1 FROM favorites fv WHERE fv.song_id = s.id)".to_string());
    }
    if let Some(tag_id) = query.tag_id {
        clauses.push(
            "EXISTS(SELECT 1 FROM song_tags st WHERE st.song_id = s.id AND st.tag_id = ?)"
                .to_string(),
        );
        args.push(Value::Integer(tag_id));
    }
    if let Some(status) = query.status {
        clauses.push("s.status = ?".to_string());
        args.push(Value::Text(status.as_str().to_string()));
    }
    if query.recently_played {
        clauses.push("s.last_played_at IS NOT NULL".to_string());
    }
    let sql = if clauses.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", clauses.join(" AND "))
    };
    (sql, args)
}

fn order_clause(query: &SongQuery) -> LibraryResult<String> {
    let column = match query.sort {
        SortKey::Title => "s.title_norm",
        SortKey::ImportedAt => "s.imported_at",
        SortKey::LastPlayedAt => "COALESCE(s.last_played_at, 0)",
        SortKey::PlayCount => "s.play_count",
        SortKey::DurationMs => "COALESCE(s.duration_ms, 0)",
        SortKey::PlaylistOrder => {
            if query.playlist_id.is_none() {
                return Err(LibraryError::Invalid(
                    "Playlist order needs a playlist filter".to_string(),
                ));
            }
            "pi.position"
        }
    };
    let direction = if query.descending { "DESC" } else { "ASC" };
    Ok(format!(" ORDER BY {column} {direction}, s.id {direction}"))
}

impl LibraryService {
    pub fn query_songs(&self, query: &SongQuery) -> LibraryResult<SongPage> {
        let limit = query.limit.clamp(1, MAX_PAGE_SIZE);
        let (filter, mut args) = build_filter(query);
        let mut join = String::new();
        if let Some(playlist_id) = query.playlist_id {
            // JOIN 中的占位符在 WHERE 之前，参数也要排在最前
            join =
                " JOIN playlist_items pi ON pi.song_id = s.id AND pi.playlist_id = ?".to_string();
            args.insert(0, Value::Integer(playlist_id));
        }
        let conn = self.lock();
        let count_sql = format!(
            "SELECT COUNT(*) FROM songs s JOIN song_files f ON f.song_id = s.id{join}{filter}"
        );
        let total: i64 =
            conn.query_row(&count_sql, params_from_iter(args.iter()), |row| row.get(0))?;
        let sql = format!(
            "{SELECT_SONG}{join}{filter}{} LIMIT {limit} OFFSET {}",
            order_clause(query)?,
            query.offset
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut items = stmt
            .query_map(params_from_iter(args.iter()), row_to_summary)?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);
        attach_tags(&conn, &mut items)?;
        Ok(SongPage {
            items,
            total,
            offset: query.offset,
            limit,
        })
    }

    pub fn get_song(&self, song_id: i64) -> LibraryResult<SongSummary> {
        let conn = self.lock();
        let mut song = conn
            .query_row(
                &format!("{SELECT_SONG} WHERE s.id = ?1"),
                [song_id],
                row_to_summary,
            )
            .map_err(|error| match error {
                rusqlite::Error::QueryReturnedNoRows => {
                    LibraryError::not_found(format!("Song {song_id}"))
                }
                other => other.into(),
            })?;
        attach_tags(&conn, std::slice::from_mut(&mut song))?;
        Ok(song)
    }
}
