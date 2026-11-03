import { open } from '@tauri-apps/plugin-dialog';
import { readFile } from '@tauri-apps/plugin-fs';
import { hasTauriRuntime, IPC_UNAVAILABLE_MESSAGE } from '@/ipc/commands';

export const AUDIO_FILE_FILTERS = [{ name: 'Audio files', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac'] }];
export const MIDI_FILE_FILTERS = [{ name: 'MIDI files', extensions: ['mid', 'midi'] }];

export async function pickAudioFile(): Promise<string | null> {
  if (!hasTauriRuntime()) throw new Error(IPC_UNAVAILABLE_MESSAGE);
  const path = await open({ multiple: false, title: 'Open audio for transcription', filters: AUDIO_FILE_FILTERS });
  return typeof path === 'string' ? path : null;
}

export function readAudioFile(path: string): Promise<Uint8Array> {
  return readFile(path);
}

export async function pickMidiFile(title = 'Import MIDI transcription'): Promise<string | null> {
  if (!hasTauriRuntime()) throw new Error(IPC_UNAVAILABLE_MESSAGE);
  const path = await open({ multiple: false, title, filters: MIDI_FILE_FILTERS });
  return typeof path === 'string' ? path : null;
}

export function readMidiFile(path: string): Promise<Uint8Array> {
  return readFile(path);
}

export function fileNameFromPath(path: string): string {
  return path.split(/[\\/]/).pop() || 'audio';
}
