import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/page-header';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  fetchRepositoryManifest,
  importRepository,
  listRepositories,
  type RepositoryInfo,
  type RepositoryManifest,
} from '@/ipc/repositories';

export function RepositoriesPage() {
  const [source, setSource] = useState('');
  const [password, setPassword] = useState('');
  const [manifest, setManifest] = useState<RepositoryManifest | null>(null);
  const [repositories, setRepositories] = useState<RepositoryInfo[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      setRepositories(await listRepositories());
    } catch {
      // The library startup warning is shown elsewhere.
    }
  };

  useEffect(() => {
    let active = true;
    void listRepositories().then((items) => {
      if (active) setRepositories(items);
    }).catch(() => {
      // The library startup warning is shown elsewhere.
    });
    return () => { active = false; };
  }, []);

  const check = async () => {
    setBusy(true);
    try {
      setManifest(await fetchRepositoryManifest(source.trim()));
    } catch (error) {
      setManifest(null);
      toast.error(error instanceof Error ? error.message : 'Could not load repository manifest');
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!manifest || !password) return;
    setBusy(true);
    try {
      const result = await importRepository(manifest, password);
      setPassword('');
      setManifest(null);
      setSource('');
      await refresh();
      toast.success(`Imported ${result.imported}; ${result.duplicates} already in Library`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Repository import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Cloud Library" description="Encrypted shared collections" />
      <main className="min-h-0 flex-1 overflow-auto px-5 py-4">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      <Card className="rounded-md">
        <CardHeader><CardTitle>Import a collection</CardTitle></CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="repository-source">Manifest URL or public Google Drive manifest file ID</Label>
            <Input id="repository-source" value={source} onChange={(event) => setSource(event.target.value)} placeholder="https://example.org/music/manifest.json" autoComplete="url" />
          </div>
          <Button type="button" onClick={() => void check()} disabled={busy || !source.trim()}><RefreshCw />Check repository</Button>
          {manifest && (
            <section className="grid gap-3 border-t pt-4" aria-label="Repository details">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><span className="text-muted-foreground">Name</span><p>{manifest.name}</p></div>
                <div><span className="text-muted-foreground">Version</span><p>{manifest.version}</p></div>
                <div><span className="text-muted-foreground">Songs</span><p>{manifest.songCount}</p></div>
                <div><span className="text-muted-foreground">Size</span><p>{(manifest.packageSize / 1024 / 1024).toFixed(1)} MiB</p></div>
                <div className="col-span-2"><span className="text-muted-foreground">Encrypted package SHA-256</span><p className="break-all font-mono text-xs">{manifest.packageSha256}</p></div>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="repository-password">Package password</Label>
                <Input id="repository-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />
              </div>
              <Button type="button" onClick={() => void install()} disabled={busy || !password}><Download />Download and import</Button>
            </section>
          )}
        </CardContent>
      </Card>
      <section className="grid gap-3">
        <h2 className="text-sm font-semibold">Imported collections</h2>
        {repositories.length ? repositories.map((repository) => (
          <div key={repository.repositoryId} className="flex items-center justify-between border-b py-3 text-sm">
            <div><p className="font-medium">{repository.name}</p><p className="text-muted-foreground">{repository.repositoryId} · {repository.version}</p></div>
            <code className="hidden text-xs text-muted-foreground md:block">{repository.packageSha256.slice(0, 16)}</code>
          </div>
        )) : <p className="border-y py-4 text-sm text-muted-foreground">No collections imported yet.</p>}
      </section>
      </div>
      </main>
    </div>
  );
}
