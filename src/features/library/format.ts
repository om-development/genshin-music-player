/** 时长（毫秒）→ m:ss；未知返回 — */
export function formatDuration(ms: number | null): string {
  if (ms == null || ms < 0) return '—';
  const totalSec = Math.round(ms / 1000);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** 后端时间戳（Unix 秒或毫秒都容忍）→ 简短相对时间；null 表示从未 */
export function formatRelativeTime(timestamp: number | null, now: number = Date.now()): string {
  if (timestamp == null) return 'Never';
  const ms = timestamp < 1e12 ? timestamp * 1000 : timestamp;
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} min ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} h ago`;
  if (diffSec < 86_400 * 30) return `${Math.floor(diffSec / 86_400)} d ago`;
  return new Date(ms).toISOString().slice(0, 10);
}
