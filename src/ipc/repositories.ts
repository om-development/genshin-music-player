import { call } from './commands';

export interface RepositoryManifest {
  schemaVersion: number;
  repositoryId: string;
  name: string;
  version: string;
  packageUrl: string;
  packageSize: number;
  packageSha256: string;
  songCount: number;
  updatedAt: string;
  minimumAppVersion: string;
}

export interface RepositoryInfo {
  repositoryId: string;
  name: string;
  version: string;
  packageSha256: string;
  lastCheckedAt: number | null;
}

export interface RepositoryImportReport {
  repositoryId: string;
  imported: number;
  duplicates: number;
  songIds: number[];
}

export const fetchRepositoryManifest = (source: string) =>
  call<RepositoryManifest>('repository_fetch_manifest', { source });
export const importRepository = (manifest: RepositoryManifest, password: string) =>
  call<RepositoryImportReport>('repository_import', { manifest, password });
export const listRepositories = () => call<RepositoryInfo[]>('repository_list');
