import { useEffect, useState } from 'react';
import { ArrowRight, Library, Music2, WandSparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/page-header';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import * as library from '@/ipc/library';
import type { SongSummary } from '@/ipc/library';
import { useAdaptStore } from '@/stores/adaptStore';
import { useInstrumentStore } from '@/stores/instrumentStore';
import { useNavigationStore } from '@/stores/navigationStore';
import { useScoreStore } from '@/stores/scoreStore';
import { useTransportStore } from '@/stores/transportStore';

export function HomePage() {
  const [recent, setRecent] = useState<SongSummary[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const navigate = useNavigationStore((state) => state.navigate);
  const score = useScoreStore((state) => state.score);
  const playerState = useTransportStore((state) => state.playerState);
  const instrument = useInstrumentStore((state) => state.entries.find((entry) => entry.profile.id === useAdaptStore.getState().targetId)?.profile);

  useEffect(() => {
    let active = true;
    void library.querySongs({ recentlyPlayed: true, sort: 'lastPlayedAt', descending: true, limit: 6, offset: 0 })
      .then((page) => { if (active) setRecent(page.items); })
      .catch((error: unknown) => { if (active) setLibraryError(error instanceof Error ? error.message : 'Library is unavailable'); });
    return () => { active = false; };
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Home" description="Your music workspace" />
      <div className="min-h-0 flex-1 overflow-auto p-5">
        <section className="grid grid-cols-1 gap-3 border-b pb-5 sm:grid-cols-3">
          <Button variant="outline" className="h-12 justify-start" onClick={() => void navigate('library')}><Library />Open Library<ArrowRight className="ml-auto" /></Button>
          <Button variant="outline" className="h-12 justify-start" onClick={() => void navigate('play')}><Music2 />Open Player<ArrowRight className="ml-auto" /></Button>
          <Button variant="outline" className="h-12 justify-start" onClick={() => void navigate('composer')}><WandSparkles />Open Composer<ArrowRight className="ml-auto" /></Button>
        </section>

        <section className="grid gap-5 py-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(240px,0.65fr)]">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Recently played</h2>
              <Button variant="ghost" size="sm" onClick={() => void navigate('library')}>View Library<ArrowRight /></Button>
            </div>
            {libraryError ? <p className="text-sm text-destructive" role="alert">{libraryError}</p> : recent.length ? (
              <ul className="divide-y border-y">
                {recent.map((song) => <li key={song.id} className="flex min-h-11 items-center justify-between gap-3 py-2">
                  <span className="min-w-0 truncate text-sm font-medium">{song.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{song.playCount} plays</span>
                </li>)}
              </ul>
            ) : <Empty className="min-h-32 border-y"><EmptyHeader><EmptyTitle>No listening history yet</EmptyTitle><EmptyDescription>Played Library songs will appear here.</EmptyDescription></EmptyHeader></Empty>}
          </div>

          <div className="border-t pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
            <h2 className="mb-3 text-sm font-semibold">Current session</h2>
            <dl className="grid gap-3 text-sm">
              <div><dt className="text-xs text-muted-foreground">Score</dt><dd className="mt-1 truncate font-medium">{score?.meta.title ?? 'No score loaded'}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Playback</dt><dd className="mt-1 font-medium capitalize">{playerState.kind === 'waitingFocus' ? 'Waiting for target' : playerState.kind}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Instrument</dt><dd className="mt-1 truncate font-medium">{instrument?.name ?? 'No instrument selected'}</dd></div>
            </dl>
          </div>
        </section>
      </div>
    </div>
  );
}
