import { create } from 'zustand';

interface ComposerState {
  pendingSongId: number | null;
  queueOpen: (songId: number) => void;
  clearPending: (songId?: number) => void;
}

/**
 * Durable hand-off into the Composer page. A Tauri event emitted before the
 * route mounted could be lost, leaving the Composer open but with no MIDI.
 * Keeping the song id in app state lets the iframe consume it after READY.
 */
export const useComposerStore = create<ComposerState>()((set, get) => ({
  pendingSongId: null,
  queueOpen: (pendingSongId) => set({ pendingSongId }),
  clearPending: (songId) => {
    if (songId === undefined || get().pendingSongId === songId) set({ pendingSongId: null });
  },
}));
