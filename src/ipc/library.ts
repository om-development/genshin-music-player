/**
 * 曲库 IPC 客户端。类型与 `src-tauri/src/library/model.rs` 逐字段对应（Rust 端 camelCase 序列化）。
 * SQLite 与受管文件都归后端所有，这里只是薄封装，不暴露原始 SQL。
 */

import { call } from './commands';

export type SongStatus = 'ready' | 'missing' | 'invalid';
export type SongFormat = 'midi' | 'json' | 'text';
export type SortKey = 'title' | 'importedAt' | 'lastPlayedAt' | 'playCount' | 'durationMs' | 'playlistOrder';

export interface TagRef {
  id: number;
  name: string;
}

export interface SongSummary {
  id: number;
  title: string;
  originalFilename: string;
  format: SongFormat;
  status: SongStatus;
  statusDetail: string | null;
  durationMs: number | null;
  trackCount: number | null;
  noteCount: number | null;
  bpm: number | null;
  fileSize: number;
  sha256: string;
  importedAt: number;
  lastPlayedAt: number | null;
  playCount: number;
  favorite: boolean;
  tags: TagRef[];
}

export interface SongQuery {
  search?: string | null;
  favorite?: boolean;
  tagId?: number | null;
  playlistId?: number | null;
  status?: SongStatus | null;
  recentlyPlayed?: boolean;
  sort?: SortKey;
  descending?: boolean;
  limit?: number;
  offset?: number;
}

export interface SongPage {
  items: SongSummary[];
  total: number;
  offset: number;
  limit: number;
}

export interface TagInfo {
  id: number;
  name: string;
  songCount: number;
}

export interface PlaylistInfo {
  id: number;
  name: string;
  songCount: number;
  createdAt: number;
  updatedAt: number;
}

export type ImportStatus = 'imported' | 'duplicate' | 'invalid' | 'failed';

export interface ImportItem {
  source: string;
  status: ImportStatus;
  songId: number | null;
  title: string | null;
  message: string | null;
  restored: boolean;
}

export interface ImportSummary {
  items: ImportItem[];
  imported: number;
  duplicates: number;
  invalid: number;
  failed: number;
}

export interface ItemFailure {
  id: number;
  message: string;
}

export interface DeleteReport {
  deleted: number[];
  failed: ItemFailure[];
  leftovers: ItemFailure[];
}

export interface VerifyReport {
  checked: number;
  ready: number;
  missing: number;
  invalid: number;
  orphanFiles: number;
}

export interface LibraryStatus {
  available: boolean;
  schemaVersion: number | null;
  message: string | null;
}

/** 前端单页大小：后端上限 500，界面按 100 一页滚动加载 */
export const LIBRARY_PAGE_SIZE = 100;

export function libraryStatus(): Promise<LibraryStatus> {
  return call('library_status');
}

export function importPaths(paths: string[]): Promise<ImportSummary> {
  return call('library_import_paths', { paths });
}

export function querySongs(query: SongQuery): Promise<SongPage> {
  return call('library_query_songs', { query });
}

export function getSong(songId: number): Promise<SongSummary> {
  return call('library_get_song', { songId });
}

/** 读取受管文件的原始字节（后端以二进制响应返回） */
export async function readSong(songId: number): Promise<Uint8Array> {
  const data = await call<ArrayBuffer | Uint8Array | number[]>('library_read_song', { songId });
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return Uint8Array.from(data);
}

/** 告诉后端当前从曲库打开的歌曲；null 表示当前乐谱不是曲库歌曲 */
export function setActiveSong(songId: number | null): Promise<void> {
  return call('library_set_active_song', { songId });
}

export function deleteSongs(songIds: number[]): Promise<DeleteReport> {
  return call('library_delete_songs', { songIds });
}

export function renameSong(songId: number, title: string): Promise<void> {
  return call('library_rename_song', { songId, title });
}

export function setFavorite(songId: number, favorite: boolean): Promise<boolean> {
  return call('library_set_favorite', { songId, favorite });
}

export function addTag(songId: number, name: string): Promise<TagRef> {
  return call('library_add_tag', { songId, name });
}

export function removeTag(songId: number, tagId: number): Promise<void> {
  return call('library_remove_tag', { songId, tagId });
}

export function deleteTag(tagId: number): Promise<void> {
  return call('library_delete_tag', { tagId });
}

export function listTags(): Promise<TagInfo[]> {
  return call('library_list_tags');
}

export function listPlaylists(): Promise<PlaylistInfo[]> {
  return call('library_list_playlists');
}

export function createPlaylist(name: string): Promise<PlaylistInfo> {
  return call('library_create_playlist', { name });
}

export function renamePlaylist(playlistId: number, name: string): Promise<void> {
  return call('library_rename_playlist', { playlistId, name });
}

export function deletePlaylist(playlistId: number): Promise<void> {
  return call('library_delete_playlist', { playlistId });
}

/** 返回实际新增的数量（已在歌单里的歌曲被跳过） */
export function addToPlaylist(playlistId: number, songIds: number[]): Promise<number> {
  return call('library_add_to_playlist', { playlistId, songIds });
}

export function removeFromPlaylist(playlistId: number, songIds: number[]): Promise<void> {
  return call('library_remove_from_playlist', { playlistId, songIds });
}

export function moveInPlaylist(playlistId: number, songId: number, newPosition: number): Promise<void> {
  return call('library_move_in_playlist', { playlistId, songId, newPosition });
}

export function recentSongs(limit: number): Promise<SongSummary[]> {
  return call('library_recent_songs', { limit });
}

export function verifyLibrary(deep: boolean): Promise<VerifyReport> {
  return call('library_verify', { deep });
}
