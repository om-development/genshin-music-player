import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const upstream = join(root, '.upstreams', 'specy');
const output = join(root, 'bundled', 'composer');
const expectedCommit = 'd41f8a703955ba4ed1e1c4450407080bb3ae364f';

const npmCommand = process.platform === 'win32' ? 'cmd.exe' : 'npm';
const npmCiArgs = process.platform === 'win32'
  ? ['/d', '/s', '/c', 'npm.cmd ci --no-audit --no-fund']
  : ['ci', '--no-audit', '--no-fund'];

async function ensureSpecyDependencies() {
  const requiredPackage = join(upstream, 'node_modules', 'cli-color', 'package.json');
  try {
    await access(requiredPackage);
    return;
  } catch {
    console.log('Specy dependencies are missing; running npm ci in .upstreams/specy...');
  }

  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(npmCommand, npmCiArgs, {
      cwd: upstream,
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', rejectPromise);
    child.on('exit', (code, signal) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`Specy npm ci failed with ${signal ? `signal ${signal}` : `exit code ${code}`}`));
    });
  });

  await access(requiredPackage).catch(() => {
    throw new Error('Specy dependency installation completed without cli-color. Check npm output and .upstreams/specy/package-lock.json.');
  });
}

await ensureSpecyDependencies();

const pinFile = join(upstream, 'UPSTREAM-COMMIT');
let commit = '';
try {
  commit = (await readFile(pinFile, 'utf8')).trim();
} catch {
  try {
    const result = await execFileAsync('git', ['-C', upstream, 'rev-parse', 'HEAD']);
    commit = result.stdout.trim();
  } catch {
    throw new Error('Specy revision cannot be verified. Restore .upstreams/specy/UPSTREAM-COMMIT or the nested Git metadata.');
  }
}
if (commit !== expectedCommit) throw new Error(`Specy revision mismatch: ${commit}`);

const patch = async (relative, edit) => {
  const path = join(upstream, relative);
  const original = await readFile(path, 'utf8');
  const changed = edit(original);
  if (changed !== original) await writeFile(path, changed);
};

const localGuard = "    if (import.meta.env.VITE_LOCAL_COMPOSER === 'true') return;\n";
const once = (source, needle, replacement) => source.includes(replacement) ? source : source.replace(needle, replacement);
await patch('src/lib/protocol/appProtocol.ts', (source) => source
  .replace("  'https://specy.github.io',\n  'https://genshin-music.specy.app',\n  'https://sky-music.specy.app',\n  'https://beta.genshin-music.specy.app',\n  'https://beta.sky-music.specy.app',", '')
  .replace('export async function setupProtocol() {', "export async function setupProtocol() {\n  if (import.meta.env.VITE_LOCAL_COMPOSER === 'true') return;"));
await patch('src/lib/core/Services/FileService.ts', (source) => {
  const methodStart = source.indexOf('    downloadMidi(midi: Midi, fileName?: string) {');
  const methodEnd = source.indexOf('\n    downloadTheme(', methodStart);
  if (methodStart < 0 || methodEnd < 0) throw new Error('Could not locate Specy MIDI download implementation');
  const patched = `    downloadMidi(midi: Midi, fileName?: string) {
        fileName = (fileName || midi.name || "composition").replace(/[^a-zA-Z0-9._ -]/g, "_").replace(/\\.midi?$/i, "").replace(/\\.\\./g, "_").replace(/[. ]+$/g, "")
        fileName = fileName.slice(0, 120).replace(/[. ]+$/g, "") || "composition"
        const bytes = Array.from(new Uint8Array(midi.toArray()))
        if (import.meta.env.VITE_LOCAL_COMPOSER === 'true' && window.parent !== window) {
            window.parent.postMessage({ version: 1, type: 'EXPORT_MIDI', filename: fileName + ".mid", bytes }, "*")
            return
        }
        return FileDownloader.download(
            new Blob([new Uint8Array(bytes)], {type: "audio/midi"}),
            fileName + ".mid"
        )
    }`;
  return source.slice(0, methodStart) + patched + source.slice(methodEnd);
});
await patch('src/lib/components/pages/Composer/Composer.svelte', (source) => {
  const original = `        fileService.downloadMidi(midi);
        logger.success(t('logs:song_downloaded'));`;
  const patched = `        fileService.downloadMidi(midi);
        if (!(import.meta.env.VITE_LOCAL_COMPOSER === 'true' && window.parent !== window)) {
          logger.success(t('logs:song_downloaded'));
        }`;
  if (source.includes(patched)) return source;
  if (!source.includes(original)) throw new Error('Could not locate Composer MIDI download success notification');
  return source.replace(original, patched);
});
await patch('src/lib/components/pages/Composer/MidiParser/MidiParser.svelte', (source) =>
  source.replace(/\n\s*throw new Error\('Audio-to-MIDI is Unavailable Offline: no external model is fetched or bundled\.'\);/g, '')
);
await patch('src/routes/composer/+page.svelte', (source) => source
  .replace(
    "        if (event.origin !== 'null' || message?.version !== 1 || message?.type !== 'OPEN_MIDI') return;",
    "        if (event.source !== window.parent || message?.version !== 1 || message?.type !== 'OPEN_MIDI') return;",
  )
  .replace(
    '        window.location.href = `${window.location.origin}/genshinMusic/composer?showMidi=true`;',
    "        window.dispatchEvent(new CustomEvent('gms:open-midi-importer'));",
  ));
await patch('src/lib/components/pages/Composer/Composer.svelte', (source) => {
  if (source.includes("window.addEventListener('gms:open-midi-importer', hostMidiImportListener);")) return source;
  const keyboardAnchor = `    const shortcutKeyboardListener = createKeyboardListener(
      'composer_shortcuts_keyboard',
      handleKeyboardShortcut,
      { onRelease: handleKeyboardRelease }
    );`;
  const listener = `${keyboardAnchor}
    const hostMidiImportListener = () => {
      void changeMidiVisibility(true);
    };
    window.addEventListener('gms:open-midi-importer', hostMidiImportListener);`;
  const cleanupAnchor = `    cleanup.push(
      shortcutKeyboardListener,
      shortcutListener,`;
  const cleanup = `${cleanupAnchor}
      () => window.removeEventListener('gms:open-midi-importer', hostMidiImportListener),`;
  if (!source.includes(keyboardAnchor) || !source.includes(cleanupAnchor)) {
    throw new Error('Could not locate Composer host MIDI handoff anchors');
  }
  return source.replace(keyboardAnchor, listener).replace(cleanupAnchor, cleanup);
});

const basicPitchModel = join(upstream, 'static', 'assets', 'audio-midi-model.json');
const basicPitchWeights = join(upstream, 'static', 'assets', 'group1-shard1of1.bin');
await Promise.all([access(basicPitchModel), access(basicPitchWeights)]).catch(() => {
  throw new Error('Offline Basic Pitch assets are missing from .upstreams/specy/static/assets');
});
await patch('src/lib/components/shell/AppInit.svelte', (source) => {
  const sourceWithNetworkDisabled = source
    .replace("import { checkIfneedsUpdate } from '$core/needsUpdate';", '')
    .replace("import * as serviceWorker from '$lib/serviceWorkerRegistration';", '')
    .replace('    checkIfneedsUpdate();', '    // Hosted update checks are disabled in the bundled local build.')
    .replace('    void registerServiceWorker();', '    // Service-worker update loops are disabled in the bundled local build.')
    .replace("    Analytics.UIEvent('version', { version: APP_VERSION });", "    if (import.meta.env.VITE_LOCAL_COMPOSER !== 'true') Analytics.UIEvent('version', { version: APP_VERSION });")
    .replace('      Analytics.pageView({ page_title: pagePath });', "      if (import.meta.env.VITE_LOCAL_COMPOSER !== 'true') Analytics.pageView({ page_title: pagePath });");
  return once(once(sourceWithNetworkDisabled,
    '  onMount(() => {\n    async function registerServiceWorker() {',
    '  onMount(() => {\n' + localGuard + '    async function registerServiceWorker() {'),
  '  onMount(() => {\n    const script = document.createElement(\'script\');',
  '  onMount(() => {\n' + localGuard + '    const script = document.createElement(\'script\');');
});

const licensePath = join(upstream, 'LICENSE');
await access(licensePath).catch(() => {
  throw new Error('Specy LICENSE is missing from the vendored upstream source');
});
let commitDate = 'vendored-source';
try {
  const result = await execFileAsync('git', ['-C', upstream, 'show', '-s', '--format=%cI', expectedCommit]);
  commitDate = result.stdout.trim();
} catch {
  // Source archives intentionally omit nested .git metadata. The pinned commit file remains authoritative.
}
const buildArgs = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm.cmd run build:genshin-no-root'] : ['run', 'build:genshin-no-root'];
await execFileAsync(npmCommand, buildArgs, {
  cwd: upstream,
  env: { ...process.env, PUBLIC_SW_VERSION: 'local-d41f8a7', BUILD_VERSION_NAME: 'local-d41f8a7', VITE_LOCAL_COMPOSER: 'true' },
  stdio: 'inherit',
});

const buildDir = join(upstream, 'build', 'genshinMusic');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(buildDir, output, { recursive: true });
const generatedEntries = await readdir(output, { recursive: true });
for (const entry of generatedEntries) {
  if (!entry.endsWith('.html')) continue;
  const path = join(output, entry);
  const source = await readFile(path, 'utf8');
  const cleaned = source.replace(/\s*<script>[^<]*COMPOSER_DIAGNOSTIC[\s\S]*?<\/script>/g, '');
  if (cleaned !== source) await writeFile(path, cleaned);
}
const files = [];
const walk = async (dir) => {
  const { readdir, stat } = await import('node:fs/promises');
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if ((await stat(path)).isDirectory()) await walk(path);
    else files.push(path);
  }
};
await walk(output);
const digest = createHash('sha256');
for (const file of files.sort()) digest.update(file.slice(output.length)).update(await readFile(file));
const composerAssets = files.filter((file) => /\.(?:js|html)$/.test(file));
let midiBridgeFound = false;
for (const file of composerAssets) {
  const content = await readFile(file, 'utf8');
  if (content.includes('EXPORT_MIDI') && content.includes('parent!==window') && content.includes('audio/midi')) {
    midiBridgeFound = true;
    break;
  }
}
if (!midiBridgeFound) throw new Error('Generated Composer is missing the embedded MIDI bridge export patch');
let midiOpenHandoffFound = false;
let staleMidiReloadFound = false;
for (const file of composerAssets) {
  const content = await readFile(file, 'utf8');
  if (content.includes('gms:open-midi-importer')) midiOpenHandoffFound = true;
  if (content.includes('/genshinMusic/composer?showMidi=true')) staleMidiReloadFound = true;
}
if (!midiOpenHandoffFound) throw new Error('Generated Composer is missing the in-place OPEN_MIDI importer handoff');
if (staleMidiReloadFound) throw new Error('Generated Composer still contains the stale hard-reload MIDI handoff');
let diagnosticHookFound = false;
for (const file of composerAssets) {
  if ((await readFile(file, 'utf8')).includes('COMPOSER_DIAGNOSTIC')) diagnosticHookFound = true;
}
if (diagnosticHookFound) throw new Error('Generated Composer contains a temporary diagnostic hook');
await writeFile(join(output, 'build-metadata.json'), JSON.stringify({ upstream: 'https://github.com/Specy/genshin-music', commit: expectedCommit, version: 'v7.15.0', build: 'build:genshin-no-root', output: 'build/genshinMusic', sha256: digest.digest('hex'), commitDate, analytics: false, hostedUpdates: false, serviceWorker: false, audioToMidi: 'Offline Basic Pitch enabled with bundled local model assets' }, null, 2) + '\n');
