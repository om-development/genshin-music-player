# User guide

This guide walks through every page and feature of the app in the order you would use them. For installation and platform requirements, see the [README](../../README.md). For the score syntax (keyboard score, numbered notation) and the instrument profile format, see "More documentation" at the end.

## Contents

- [Interface overview](#interface-overview)
- [Quick start](#quick-start)
- [Importing a score](#importing-a-score)
- [Choosing an instrument and tracks](#choosing-an-instrument-and-tracks)
- [Reading the adaptation result](#reading-the-adaptation-result)
- [Adjusting playback settings](#adjusting-playback-settings)
- [Progress bar, seeking and range loop](#progress-bar-seeking-and-range-loop)
- [Preview](#preview)
- [Playing](#playing)
- [Instruments page: manage and customize](#instruments-page-manage-and-customize)
- [Settings page](#settings-page)
- [Shortcut reference](#shortcut-reference)
- [FAQ](#faq)

## Interface overview

The app has four pages, switched from the sidebar on the left:

| Page | Purpose |
|---|---|
| Play | Import a score, choose the instrument and tracks, adjust settings, preview and play. Almost all everyday use happens on this page |
| Instruments | Browse built-in instruments, create or edit custom instruments, import and export instrument profiles |
| Settings | Global options: shortcuts, countdown, simulated sound, game window detection, logs |
| Help | The built-in documentation: this guide, the FAQ, an instrument parameter reference, and the score syntax and profile format references |

The bottom of the sidebar shows the backend status. A green dot with "Windows" or "macOS" means the real key-sending backend is active (on Windows it also shows whether administrator rights are ready, ✓ / ✗). A gray dot with "Simulation mode" means the current platform cannot send keys to the game. While playback is running, the "Play" item shows a pulsing status dot so you can see it from other pages.

Press Ctrl/Cmd+B to collapse the sidebar to icons.

On first launch a "Read before use" risk notice appears. You can only start using the app after ticking "I understand the risks above". You can reopen it later from Settings → About → Show disclaimer.

A red banner at the top is an environment warning that must be dealt with before you can play:

- **"Not running as administrator"** (Windows): click "Restart as administrator", or quit and run the app as administrator from the right-click menu.
- **"Accessibility permission not granted"** (macOS): click "Open System Settings", tick this app there, then return and click "Re-check".
- **"This platform cannot send keys to the game"**: there is no real key-sending backend on this platform. "Play" only simulates the run and writes a log.

## Quick start

Five steps from nothing to your first song:

1. **Import a score**: on the Play page click "Open file" and choose a `.mid` file, or drag the file into the window. You can also paste keyboard-score or numbered-notation text.
2. **Choose the target instrument**: pick the instrument you will play in the game from the "Target instrument" dropdown in the left column.
3. **Select tracks**: all non-drum tracks are selected by default. The percentage on the right of each track is its hit rate when adapted alone; use it to decide which tracks to keep.
4. **Preview**: click "Preview" to hear the result with this window's synthesized sound. The virtual keys light up as it plays. What you hear is what will actually be played.
5. **Play**: click "Play" to start the countdown. Before it ends, switch to the game window and open the instrument's playing screen. When the countdown finishes, playback starts automatically.

You can control playback at any time with the global hotkeys: `F9` to start / pause / resume and `F10` to stop. When you switch away from the game window the app pauses automatically and releases all keys. Press `F9` to resume after switching back.

## Importing a score

The app keeps one score at a time. A new import replaces the current one (you cannot import while playback is running). There are four formats and three ways to import.

### Supported formats

| Format | Extension | Notes |
|---|---|---|
| MIDI | `.mid` / `.midi` | Recommended. Each MIDI track becomes a track in the app, with drum track detection |
| Keyboard score | `.txt` or pasted | The community "letter score" notation; letters map to the game instrument's keys. See the [syntax reference](../formats/keyscore.md) |
| Numbered notation | `.txt` or pasted | Numbered (jianpu) text with key signature, octave and duration marks. See the [syntax reference](../formats/jianpu.md) |
| JSON score | `.json` | The app's own score format. Any imported score can be saved as one with "Export JSON score" |

A `.txt` file is classified by content as keyboard score or numbered notation (if digits 0–7 make up more than half of it, it is treated as numbered notation). If the guess is wrong, switch the tab in the import dialog.

### Three ways to import

- **Open file**: left column "Import" → "Open file…", or press Ctrl/Cmd+O, or use the "Open file" button in the empty state of the right column.
- **Drag and drop**: drag a file anywhere into the window and release it to import.
- **Paste text**: left column "Import" → "Paste keyboard score… / Paste numbered notation…", or the matching buttons in the empty state of the right column.

### Text import dialog

Pasting a keyboard score or numbered notation opens the "Import text score" dialog. The text box is on the left. As you type it is parsed live and shows either "Parsed successfully: N notes, duration m:ss.s" or the exact error position (the line and symbol are marked). Title and other parameters are on the right. While parsing fails, the "Import" button is disabled, so a broken score can never be imported.

Parameters specific to keyboard scores:

| Parameter | Default | Description |
|---|---|---|
| Source instrument | Windsong Lyre | The instrument this keyboard score was originally written for. The app uses it to turn letters back into pitches. If the score contains `@instrument=...`, the score wins |
| BPM | 90 | Tempo; `@bpm=` in the score takes priority |
| Step | 1/2 beat | How many beats each letter / digit takes |
| Treat spaces as rests | Off | When on, every space in the text becomes a one-step rest |

If you only have audio, open **Audio to MIDI** in the sidebar. The bundled local Composer can transcribe MP3/WAV/OGG/FLAC with offline Basic Pitch and export the result directly to the Library. See [Extract MIDI from audio](audio-to-midi.md).

## Choosing an instrument and tracks

### Target instrument

The "Target instrument" dropdown in the left column has two groups, "Built-in" and "Custom". There are 12 built-in instruments, and all of their keys have been checked in the game. Instruments with an "Unverified" badge (copied profiles, and instruments you created or imported) have not had their keys or pitches checked key by key in the game, so they may not match the real instrument. They work normally, but preview first to check. If something is off, fix it on the Instruments page without waiting for a software update.

After you change the target instrument, the app automatically re-recommends the transpose and octave.

### Tracks

The track list shows information for each track:

- **Checkbox**: the checked tracks are merged and adapted and played as one. "Select all" and "Select none" switch quickly. When tracks are merged, a note repeated at the same moment is pressed only once, which does not count as a dropped note.
- **Drum badge and track type**: a MIDI channel 10 track is marked "Drum". Drum parts written on a normal channel (many sound sources export like this) are guessed from the note distribution. If the guess is wrong, use the "Treat as drum / Treat as melody" toggle next to the track, and the adaptation is recalculated immediately for the new type.
- **Description line**: note count, pitch range and first note time. MIDI tracks often have no readable names, so use the pitch range and first note time to tell which one is the main melody.
- **Individual hit rate**: the hit rate when this track is adapted alone. 95% or more is green, 80% or more is amber, lower is red. "—" means this track has nothing playable with the current settings.
- **Preview only / Play only**: temporarily build the timeline from this track alone to preview or play it, without changing the checkboxes. While it runs, a "Previewing only: track name" badge appears at the bottom; click ✕ to end it.

## Reading the adaptation result

The "Adaptation result" card at the bottom of the left column is the key to judging whether a song will play well on this instrument:

- **Hit rate** = (Played + Merged) ÷ total notes. The higher the hit rate, the closer the result sounds to the original.
- **Played N · Merged N · Folded N**: "Merged" means a note repeated at the same moment is pressed only once. Pitched instruments compare keys, and percussion instruments compare sounds (mirrored left and right keys count as the same sound). This is very common when several tracks play in unison and **does not count as a dropped note**. "Folded" means a note outside the instrument's range was folded back into the range (a transpose or a different instrument usually removes folding).
- **Chord keys: hit x/y (z%) · fallback n**: shown only for instruments with chord keys, such as the Yuco Lyre and Lingering Echo. A chord cluster that matches a chord key collapses into one key press; one that does not match falls back to per-note mapping.
- **Dropped N**: notes that really cannot be played, grouped by reason. Each group has an adjustment suggestion (hover to see it):

| Reason | Meaning | Usual fix |
|---|---|---|
| Black keys | The instrument has no key for this semitone | Switch the "Black keys" strategy to "Nearest note", or adjust the transpose / use an instrument that matches the key |
| Out of range | Below the lowest or above the highest note, and the strategy is "Drop" | Switch "Out of range" to "Fold by octave", or adjust the octave / transpose |
| Polyphony exceeded | More notes at one moment than the polyphony limit | Raise the "Polyphony limit" (if the instrument can keep up), or select fewer tracks |
| Too dense | The same key is pressed again sooner than the instrument's minimum repeat gap, so the later press is dropped | Lower the speed, quantize the notes in a MIDI editor, or use a lyre-type instrument |
| Unmapped | A drum-track voice has no matching key in the instrument profile | Assign notes to voices in the adaptation settings (see the percussion notes below). Built-in drums already cover the full GM 35–81 range |

When the hit rate is poor, first click "Restore auto recommendation" to return to the algorithm's values, then fine-tune for the main reason notes are dropped. If you are not sure which way to adjust, click "Note statistics" to see the pitch distribution of the selected tracks (a bar chart that can be sorted by pitch or count), and pick the transpose and octave against the instrument's range.

## Adjusting playback settings

The "Playback settings" card in the right column has a left and a right section. After you change the adaptation settings by hand, a "Manually adjusted" badge and a "Restore auto recommendation" button appear at the top right of the card.

### Adaptation settings (left section)

Pitched instruments:

| Setting | Range | Description |
|---|---|---|
| Transpose | −11 to +11 semitones | Shifts everything up or down. Choose the value that puts the notes on the instrument's keys; the hit rate updates live |
| Octave | −3 to +3 | Shifts everything up or down by octaves; use it with transpose to line the range up with the instrument |
| Black keys | Skip / Nearest note | When the score has a semitone the instrument's diatonic scale lacks: skip it (drop the note) or use the nearest note |
| Out of range | Fold by octave / Drop | When a note is outside the instrument's range: fold it back into the range and keep looking for a key, or just drop it |
| Polyphony limit | 1 to 6 (Advanced) | The most keys pressed at the same moment. 1 keeps only the melody |
| Chord window | 0 to 50 ms (Advanced) | Notes whose start times differ by less than this count as "the same moment" and are grouped for polyphony |

Percussion instruments have no transpose or octave. They only have the "Split pitch" and per-sound note assignment. The left and right keys of in-game drums are mirrored and sound the same (for example the bass drums on either side, `Q`/`A`, of the Juju Drum). In the UI, one sound is merged into a single row with its keys shown, and repeated hits alternate left and right automatically, which doubles the minimum repeat gap limit for a single key. You do not have to care which side to use when writing a score.

- **Split pitch** (for non-drum tracks): by default "Auto (median)" splits at the median pitch of the selected tracks. You can also set it by hand (enter `C4` or `60`). Notes below the split become "Don" and the rest become "Ka".
- **Note assignment** (one dropdown per sound, showing its keys, laid out horizontally and wrapping): when you import a score or switch instruments, the dropdowns are **pre-filled automatically** from the score's pitch statistics. More frequent pitches go first. Pitches that fall inside the instrument's drum map keep the default mapping, and pitches outside the map are given to the remaining sounds. The pre-filled result is usable as it is; change it if you do not like it, and choose "Auto" to restore the default. Use assignments whenever the MIDI drum note numbers do not match the default map. An assignment takes priority over the drum map and the split pitch, needs no instrument copy, and applies immediately. **MIDI with drums written on a normal track** (for example exports from Splice sources) is mostly detected as a drum track automatically. A few slip through, and such a track is mapped by split pitch into Don/Ka. On an instrument that has neither Don nor Ka (such as the Juju Drum), all of its notes are dropped as "Unmapped". Point Bass drum, Snare and so on at the notes actually used in the score.

### Hold controls (some instruments only)

In Genshin Impact sustained instruments such as the Evening Horn, Vodyanitsa, and Harmony Clavier keep sounding while a key is held. Lyres and drums ignore holding. These settings therefore appear only for **custom instruments** and for built-in instruments that support hold control:

| Setting | Range | Description |
|---|---|---|
| Note-length keys | On / Off | When on, each note is held for its MIDI length (scaled with playback speed; notes shorter than the profile's hold time fall back to the profile value). When off, each note is held for the fixed "Hold time". It follows the instrument profile by default: on for Evening Horn, Vodyanitsa, and Harmony Clavier. You can switch it per song |
| Hold time | 10–4000 ms | Shown only when "Note-length keys" is off. Drag the slider or type a value. By default it follows the instrument; once changed, a "Follow instrument" button appears next to it to reset in one click. The upper limit is about the length of a whole note at 60 BPM |
| Release gap | 0–200 ms | Shown only when "Note-length keys" is on. Drag the slider or type a value. After a long note, the key is released this many milliseconds early so that the next press of the same key can be read by the game (the game reads input about every 16.7 ms, and a release that is too late is swallowed). The default is 40 ms; once changed, a "Default" button appears next to it to reset in one click |

When a chord key (a key that plays several notes at once, such as on the Yuco Lyre and Lingering Echo) matches, it is always pressed with the fixed hold time and ignores the "Note-length keys" setting.

### Playback controls (right section)

| Setting | Range / default | Description |
|---|---|---|
| Speed | 0.50–2.00×, default 1.00× | Applies to both playback and preview. Double-click the value on the right to return to 1.00× quickly |
| Humanize | 0–30 ms | Adds a little random timing offset to each key so it sounds less mechanical; 0 turns it off. The initial value for a newly imported score comes from "Default humanize" in Settings |
| Volume | 0–100%, default 70% | **Affects only the preview in this window** and has nothing to do with game volume |
| Output | System default / a specific device | The output device for preview audio; affects the preview only |

## Progress bar, seeking and range loop

The progress bar is more than a progress indicator. It is also a **key-density heat map** and a **seek control**:

- **Heat map**: each vertical bar shows how dense the key presses are in that time slice; taller means denser. The sky-blue part is the current playing range and the gray part is outside it. You can see at a glance where the intro, verse and chorus are busy or sparse.
- **Click / drag to seek**: click or drag on the bar. **During preview** it jumps there immediately and keeps playing. **When idle** it sets the start point for playing (it moves the range start there).
- **Keyboard seeking**: once the bar has focus, `←` / `→` move 2 seconds at a time, `Home` goes to the start and `End` goes to the end.
- **While playing** the bar is locked and cannot be used to seek.

The "Range" row under the bar lets you pick a section to repeat:

- A two-handle slider or two time inputs (accepting `m:ss.s` or plain seconds) set the start and end of the range, with a minimum of 100 ms.
- With the "Loop" switch on, both preview and playing loop endlessly inside this range.
- The "Reset range" button restores the whole song.

Seeking plus a range lets you loop only the chorus or skip a hard section: just move the range start to where you want to begin.

## Preview

"Preview" plays the **exact same timeline as real playing** with this window's synthesized sound (oscillator synthesis, no game assets): the same instrument keys, speed, humanize, range and loop. What you hear in preview is what will actually be played.

- During preview the virtual keyboard highlights along with the music. In keycap view each keycap shows its key name and note name (or voice / chord name), and clicking a keycap previews a single note. That only makes sound in this window and sends no key to the game.
- At the top right of the virtual keyboard you can switch between "Keycap view" and "Falling notes preview". Keycap view imitates the instrument's keyboard layout; falling notes is a rhythm-game style view of notes falling, with columns matching the instrument's keys one to one.
- During preview you can click the progress bar or use the keyboard to jump at any time. Space starts / stops preview and Esc stops preview.

## Playing

The flow after you click "Play" (or the global hotkey `F9`):

1. **Countdown** (3 seconds by default, adjustable from 0 to 10 seconds in Settings): a large number of seconds appears above the virtual keyboard. Switch to the game window and open the instrument's play screen before it ends.
2. **Automatic start**: the app starts sending keys to the game along the timeline. The status line at the bottom of the Play page shows "Playing" and a status dot appears in the sidebar.
3. **Control**: `F9` pauses / resumes and `F10` stops. You can also use the buttons at the bottom.

Behavior details while playing:

- **Locked**: from the start of the countdown until stopping, you cannot change the import, instrument, tracks, adaptation settings, range or speed. You can only pause or stop.
- **Auto-pause when the game loses the foreground**: switching away from the game window (or minimizing it) pauses immediately and **releases all keys**, and the status line shows a red warning. After switching back to the game, press `F9` or click "Resume".
- **Cancel during the countdown**: click "Cancel" or press `F10`.
- **Result statistics**: when playing ends, the bottom shows "Last play: N key presses · latency p50 / p95 / max · N dropped by speed change". The next line is the execution log file path (one click to copy). The log folder is also shown in Settings → Logs.
- **Global hotkeys are captured by the system**: `F9` / `F10` are not passed to the game. In Settings you can change them to other F1–F12 keys or to combinations with modifiers.

### Simulated sound

Settings → Playback → "Simulated sound" (off by default). When it is on, "Play", "Play this track only" and the global start / pause hotkeys **no longer send keys to the game**. This window plays the song with the synthesized sound instead, which is like previewing the whole song, and the status line shows a "Simulated sound" badge. It suits these cases:

- You only want to hear the result and do not want to switch to the game.
- On macOS you have not granted Accessibility permission yet.
- You do not want any key presses sent out.

## Instruments page: manage and customize

### Browsing

The left column lists instruments grouped as "Built-in" and "Custom". Next to each name is a "Pitched / Percussion" type and a "Verified / Not yet tested" status (all 12 built-in instruments are verified). When you select one, the right column shows:

- **Virtual keyboard preview**: read-only keycaps. Click one to preview a single note (pitched instruments show note names, percussion instruments show voices, and chord keys show chord names).
- **Timing information**: hold time, minimum repeat gap, and whether the instrument sustains. The two millisecond values are the measured lower limits for "the game can reliably recognize the key press"; making them smaller may drop notes.
- Percussion instruments also show the **drum map** (MIDI note number → voice, grouped by voice and displayed as note names) and the split pitch.

Built-in instruments cannot be edited directly. You can "Copy as custom" or "Export JSON". Custom instruments additionally offer "Edit", "Copy", "Export JSON" and "Delete".

### Creating / editing

"New" starts from a minimal template and "Edit" changes a custom instrument. Key points of the editor:

- **Key capture**: click a key button, which shows "Press a key… (Esc to cancel)", then press the key you want on the keyboard to bind it. Unsupported keys are reported. Each row holds at most 12 keys, and there are at most 4 rows.
- **Pitch**: enter a note name (`C4`, `F#3`) or a MIDI number (`60`). For pitched instruments each key can also be switched to "Chord" mode, where you enter a chord name and 2–7 notes.
- **Percussion voices**: for percussion instruments enter a voice name for each key (such as `don`, `ka`). Voice names cannot repeat within one instrument.
- **Drum map**: map MIDI drum note numbers to voices. You can click "Restore GM default map" and then edit.
- All changes are **validated live**. While the bottom shows "N validation error(s)", the Save button is disabled. The "Try it out" card reflects your edits in real time, so you can click and listen as you edit.
- Navigating away with unsaved changes opens a confirmation dialog.

### Importing / exporting

- **Export JSON**: saves the instrument profile as `<id>.json` for backup or sharing.
- **Import JSON**: choose a profile file. Files that fail validation list the specific problems. An ID that clashes with a built-in instrument is rejected, and a duplicate of an existing custom instrument asks whether to overwrite.

The full format of the profile file is described in [Instrument profile format](../formats/instrument-profile.md).

## Settings page

Changes on the Settings page do not take effect immediately. Click "Save settings" at the bottom to save them, or "Revert changes" to discard them. Settings come in six groups:

### Shortcuts (global)

- **Start / pause / resume**: `F9` by default. Starts playing when idle, pauses while playing, and resumes after a pause.
- **Stop**: `F10` by default. Stops in any state.

Global hotkeys are registered exclusively with the system, so the game itself does not receive these keys. Only F1–F12, or letter / digit combinations with a modifier (Ctrl / Alt / Shift), are allowed, so typing keys are not taken over. Click the input and press the combination to record it. Hotkeys cannot be changed while playing.

### Shortcuts (in window)

- **Open file**: `Ctrl/Cmd+O` by default
- **Start / stop preview**: `Space` by default
- **Stop preview**: `Escape` by default

In-window shortcuts work only while the app window has focus. Collapsing the sidebar always uses `Ctrl/Cmd+B`, so do not assign another shortcut to it. No two of the five shortcuts may be the same; conflicts are highlighted in red.

### Playback

| Setting | Default | Description |
|---|---|---|
| Countdown | 3 seconds (0–10) | The time you get to switch to the game after clicking "Play" |
| Playback startup settle | 150 ms (0–500) | When a fresh playback starts, the app waits this long after the game window is confirmed ready and before the music begins. The wait is not counted as music time and no keys are sent during it. It is a mitigation for an unstable first note seen on some Windows and browser setups, not a proven latency fix. 0 turns it off. Pausing and resuming does not add the wait again |
| Default humanize | 0 ms (0–30) | The starting value of the "Humanize" slider when a new score is imported |
| Simulated sound | Off | See [Playing → Simulated sound](#simulated-sound) |
| Chord key matching | On | Affects only instruments with chord keys, such as the Yuco Lyre and Lingering Echo. When on, a cluster of notes at the same moment with 3 or more scale degrees tries to match a chord key (one key press for the whole cluster). When off, every note is pressed separately |

### Playback target

Keys are sent only while the selected target window is in the foreground. This safety mechanism prevents the app from typing into other programs. Pick a target kind in this card:

- **Auto-detect**: looks for a supported target among the visible windows. If it finds several, it does not guess and you must choose one manually.
- **Genshin Impact (local client)**
- **GeForce NOW**
- **Cloud Genshin (desktop client)**
- **Cloud Genshin (browser: Chrome / Edge / Brave)**
- **Custom window**: pick a window from the list, or build a rule by process name, window class, exact title, or title containing text.

Each kind shows a support status: Supported, Experimental, Unsupported or Not Tested. Cloud targets are local client windows, not a remote `GenshinImpact.exe` process. A status such as "Not Tested" means that combination has not been verified on a real setup yet.

- **Windows**: the app matches the foreground window by process name, window class and title.
- **macOS**: the window class is not used. The target is matched by foreground app name or window title.

The "Restore defaults" button at the top right of the card resets the target. The target cannot be changed while playing.

### Logs

- **Write execution log**: on by default. Each play creates `exec-<timestamp>.jsonl` in the log folder, recording the target and actual time of every key press plus summary statistics, which is useful for diagnosing timing problems.
- **Log folder**: a read-only path that you can copy.

### About

Shows the platform, backend, administrator status (Windows only), version and data folder, plus a "View risk notice" button.

## Shortcut reference

| Shortcut | Scope | Default | Function |
|---|---|---|---|
| Start / pause / resume | Global | `F9` | Start playing when idle; pause while playing; resume after a pause |
| Stop | Global | `F10` | Stop playing / preview |
| Open file | In window | `Ctrl/Cmd+O` | Open the score file dialog |
| Start / stop preview | In window | `Space` | Toggle preview |
| Stop preview | In window | `Escape` | Stop preview |
| Collapse sidebar | Fixed | `Ctrl/Cmd+B` | Expand / collapse the sidebar |
| Progress bar seeking | Fixed | `←` `→` `Home` `End` | With the bar focused: ±2 seconds / jump to the start / jump to the end |

## FAQ

**Q: I clicked "Play" and nothing happens in the game.**

A: The most common cause is permissions. On Windows the app must run as administrator (when a banner appears at the top, click "Restart as administrator"). With normal rights, key presses are silently dropped at the system level and the app itself cannot tell. On macOS you need to grant Accessibility permission. Next, confirm the game window is in the foreground and that the virtual keyboard overlay does not say "Waiting for the Genshin window".

**Q: Preview makes sound but playing does not.**

A: Check whether Settings → Playback → "Simulated sound" is on. It makes "Play" sound only in this window and send no keys. Turn it off if you want to actually play in the game.

**Q: The hit rate is low. What can I do?**

A: Start with the dropped-note categories (see [Reading the adaptation result](#reading-the-adaptation-result)). If many notes are black keys or out of range, adjust transpose / octave or switch instrument. If many are too dense, lower the speed. If many exceed polyphony, select fewer tracks at once. For a multi-track song you can also keep only the main melody track. If you have changed too many things, click "Restore auto recommendation".

**Q: Why can't I change settings or drag the progress bar while playing?**

A: The playing timeline is generated before the start and handed to the scheduler. Changing things midway would make the actual key presses and the progress display disagree. Press `F10` to stop first if you need to adjust. To start from the middle, click the progress bar while idle to set the range start, then play.

**Q: Why did playback stop by itself after I left the game?**

A: This is a safety mechanism: when the game window loses the foreground, playback pauses immediately and releases all keys, so no keys go to other programs. Press `F9` to resume after you switch back to the game.

**Q: How do I play cloud Genshin on macOS?**

A: 
1. Grant Accessibility permission (System Settings → Privacy & Security → Accessibility, then tick this app).
2. In Settings → Playback target, choose the browser target or a custom window that matches your browser's app name (such as Google Chrome).
3. If you want to match by window title, you also need Screen Recording permission. Matching by app name is usually enough.

**Q: Several notes at the same moment, but only one key press. Why?**

A: When tracks are merged, duplicate notes at the same moment become one key press ("Merged" in the adaptation result). That is not a dropped note: the key is pressed once and the sound of every track comes out. Pitched instruments compare keys. Percussion instruments compare sounds, and mirrored left / right keys are the same sound, so two bass drums on the same beat are hit once instead of both hands striking at once.

**Q: Where is the execution log?**

A: Settings → Logs → Log folder (the path can be copied). Each play creates one `exec-*.jsonl` file, and the statistics line at the end of playing also shows that log's path.

**Q: An instrument is marked "Not yet tested". Can I use it?**

A: Yes. The keys of built-in instruments have all been tested key by key in the game (all 12 are verified). "Not yet tested" applies to copies, and to instruments you create or import, whose keys or pitches may not match the game. Preview and check them first. If something is wrong, edit the keys and pitches on the Instruments page, or edit the JSON and import it again. You do not have to wait for an app update.

## More documentation

- [README](../../README.md): project overview, platform support, installation
- [Keyboard score syntax](../formats/keyscore.md): the full letter-score syntax
- [Numbered notation syntax](../formats/jianpu.md): the full numbered-notation (jianpu) text syntax
- [Instrument profile format](../formats/instrument-profile.md): JSON fields, validation rules, measured calibration
- [Extract MIDI from audio](audio-to-midi.md): turn a recording into importable MIDI
- [Development guide](../development.md): building from source, common commands, instrument calibration tools
