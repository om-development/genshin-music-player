import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AudioWaveform, ExternalLink, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/page-header';
import { toAppError } from '@/ipc/commands';
import { useLibraryStore } from '@/stores/libraryStore';
import { useComposerStore } from '@/stores/composerStore';
import { toast } from 'sonner';
import { notifyError } from '@/lib/notify';
import { decideComposerMessage, deriveComposerOrigin, type ComposerInbound } from './bridge';

export function buildComposerFrameUrl(baseUrl: string, mode: 'composer' | 'audio' = 'composer'): string {
  // The bundled Composer app's root route is its Home screen. The actual editor lives at
  // /composer; loading the root never emits the READY message needed by the host MIDI bridge.
  const url = new URL(baseUrl);
  const basePath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  url.pathname = `${basePath}composer`.replace(/\/{2,}/g, '/');
  if (mode === 'audio') url.searchParams.set('showMidi', 'true');
  return url.toString();
}

export async function importComposerMidi(filename: string, bytes: number[], setStatus: (status: string) => void): Promise<'imported' | 'duplicate'> {
  let result: 'imported' | 'duplicate';
  try {
    result = await invoke<'imported' | 'duplicate'>('composer_import_midi', { filename, bytes });
  } catch (error) {
    console.error('COMPOSER_LIBRARY_IMPORT_FAILED', {
      failure: error instanceof Error ? error.name : typeof error,
    });
    setStatus('Could not save MIDI to Library');
    toast.error(toAppError(error).code === 'LIBRARY_INVALID' ? 'Invalid MIDI export' : 'Could not save MIDI to Library');
    throw error;
  }

  try {
    await useLibraryStore.getState().refresh();
  } catch (error) {
    console.error('COMPOSER_LIBRARY_REFRESH_FAILED', {
      failure: error instanceof Error ? error.name : typeof error,
    });
    toast.warning('Saved to Library, but the Library view could not refresh');
  }

  if (result === 'duplicate') {
    setStatus('Already in Library');
    toast.info('Already in Library');
    return result;
  }
  setStatus('Saved to Library');
  toast.success('Saved to Library');
  return result;
}

export function ComposerPage({ mode = 'composer' }: { mode?: 'composer' | 'audio' }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState('Starting local Composer');
  const [composerUrl, setComposerUrl] = useState<string | null>(null);
  const [composerOrigin, setComposerOrigin] = useState<string | null>(null);
  const pendingOpen = useRef<number | null>(null);
  const queuedSongId = useComposerStore((state) => state.pendingSongId);
  const [saveRequest, setSaveRequest] = useState<Extract<ComposerInbound, { type: 'SAVE_REQUEST' }> | null>(null);
  const ready = status === 'Composer ready';
  const waitingForQueuedOpen = queuedSongId !== null && !ready;
  const displayStatus = waitingForQueuedOpen ? 'Waiting for Composer' : status;
  const audioMode = mode === 'audio';

  useEffect(() => {
    void invoke<string>('composer_server_url').then((baseUrl) => {
      const url = buildComposerFrameUrl(baseUrl, mode);
      const origin = deriveComposerOrigin(baseUrl);
      setComposerOrigin(origin);
      setComposerUrl(url);
    }).catch((error: unknown) => {
      setStatus('Local Composer unavailable');
      notifyError(error, 'Unable to start Composer');
    });
    let unlisten: (() => void) | undefined;
    // Keep the Tauri event as a compatibility path, but durable in-app opens use
    // composerStore so an event cannot disappear before this page mounts.
    void listen<{ songId: number }>('composer://open-midi', ({ payload }) => {
      useComposerStore.getState().queueOpen(payload.songId);
    }).then((stop) => { unlisten = stop; });
    return () => unlisten?.();
  }, [mode]);

  const sendSongToComposer = useCallback(async (songId: number) => {
    if (!composerOrigin || !frame.current?.contentWindow) return false;
    try {
      const song = await invoke<{ filename: string; bytes: number[] }>('composer_read_song', { songId });
      frame.current.contentWindow.postMessage(
        { version: 1, type: 'OPEN_MIDI', filename: song.filename, bytes: song.bytes },
        composerOrigin,
      );
      pendingOpen.current = null;
      useComposerStore.getState().clearPending(songId);
      return true;
    } catch (error) {
      notifyError(error, 'Unable to open MIDI in Composer');
      return false;
    }
  }, [composerOrigin]);

  useEffect(() => {
    if (queuedSongId === null) return;
    pendingOpen.current = queuedSongId;
    if (!ready) return;
    void sendSongToComposer(queuedSongId);
  }, [queuedSongId, ready, sendSongToComposer]);

  const onMessage = useCallback((event: MessageEvent<unknown>) => {
    const expectedOrigin = composerOrigin;
    if (!expectedOrigin) return;
    const sourceMatched = event.source === frame.current?.contentWindow;
    if (!sourceMatched) return;
    const decision = decideComposerMessage(event.data, event.origin, expectedOrigin, sourceMatched);
    if (!('message' in decision)) return;
    const message = decision.message;
    if (message.type === 'READY') {
      setStatus('Composer ready');
      if (pendingOpen.current !== null) void sendSongToComposer(pendingOpen.current);
    }
    else if (message.type === 'EXPORT_MIDI') {
      void importComposerMidi(message.filename, message.bytes, setStatus).catch(() => undefined);
    }
    else if (message.type === 'SAVE_REQUEST') setSaveRequest(message);
    else if (message.type === 'EXPORT_ERROR') {
      setStatus('Could not export MIDI');
      toast.error('Could not export MIDI');
    }
    else if (message.type === 'CLOSE_REQUEST') setStatus('Composer ready');
  }, [composerOrigin, sendSongToComposer]);

  useEffect(() => {
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onMessage]);

  return (
    <section className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={audioMode ? 'Audio to Genshin MIDI' : 'Composer'}
        description={audioMode ? 'Offline Basic Pitch transcription with Genshin-aware import and Library export' : 'Local composition, audio transcription and practice'}
        actions={<>
        <span className="text-xs text-muted-foreground" role="status" aria-live="polite">{ready ? 'Ready' : displayStatus}</span>
        {saveRequest && <Button size="sm" onClick={() => void importComposerMidi(saveRequest.filename, saveRequest.bytes, setStatus).then(() => setSaveRequest(null)).catch(() => undefined)}><Save className="size-4" />Save to Library</Button>}
        {composerUrl && <Button variant="ghost" size="icon" aria-label="Open Composer separately" title="Open Composer separately" onClick={() => window.open(composerUrl, '_blank', 'noopener,noreferrer')}><ExternalLink /></Button>}
      </>} />
      {audioMode && (
        <div className="mx-4 mb-3 flex items-start gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
          <AudioWaveform className="mt-0.5 size-5 shrink-0 text-primary" />
          <div className="space-y-1">
            <p className="font-medium">Convert locally — no audio upload</p>
            <p className="text-muted-foreground">In the Composer, open the MIDI/audio import tool, choose an MP3, WAV, OGG or FLAC file, review the generated Genshin arrangement, then export MIDI. The existing bridge saves that MIDI directly to your Library.</p>
          </div>
        </div>
      )}
      {composerUrl ? <iframe ref={frame} title="Local Composer" src={composerUrl} sandbox="allow-scripts allow-forms allow-downloads allow-same-origin" className="min-h-0 flex-1 border-0" onLoad={() => { if (!ready) setStatus('Waiting for Composer READY'); }} /> : <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground" role="status">{displayStatus}</div>}
    </section>
  );
}
