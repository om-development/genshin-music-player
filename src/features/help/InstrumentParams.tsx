import { Fragment, useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { groupInstrumentEntries } from '@/core/instruments/registry';
import { INSTRUMENT_CATEGORY_LABELS, type InstrumentProfile, voiceLabel } from '@/core/model/instrument';
import { keyLabel } from '@/core/model/keycodes';
import { midiToNoteName } from '@/core/music/pitch';
import { useInstrumentStore } from '@/stores/instrumentStore';

function pitchRange(profile: InstrumentProfile): { min: number; max: number } | null {
  let min: number | undefined;
  let max: number | undefined;
  for (const row of profile.rows) {
    for (const key of row.keys) {
      const notes = key.pitch !== undefined ? [key.pitch] : (key.chord ?? []);
      for (const note of notes) {
        min = min === undefined ? note : Math.min(min, note);
        max = max === undefined ? note : Math.max(max, note);
      }
    }
  }
  return min === undefined || max === undefined ? null : { min, max };
}

/** 鼓映射按音色分组：一行一个音色，音符号升序；音色顺序取其最小音符号的先后 */
function groupDrumNotesByVoice(drumNotes: Record<string, string>): [string, number[]][] {
  const groups = new Map<string, number[]>();
  for (const [note, voice] of Object.entries(drumNotes)) {
    const list = groups.get(voice) ?? [];
    list.push(Number(note));
    groups.set(voice, list);
  }
  return [...groups.entries()]
    .map(([voice, notes]) => [voice, notes.sort((a, b) => a - b)] as [string, number[]])
    .sort((a, b) => a[1][0] - b[1][0]);
}

function OverviewRows({ profile }: { profile: InstrumentProfile }) {
  const range = profile.kind === 'pitched' ? pitchRange(profile) : null;
  const chordKeys = profile.rows.flatMap((row) => row.keys).filter((key) => key.chord !== undefined);
  const rows: [string, ReactNode][] = [];
  const push = (label: string, value: ReactNode) => rows.push([label, value]);

  push('Kind', <>{profile.kind === 'pitched' ? 'Pitched' : 'Percussion'}</>);
  push('Category', <>{INSTRUMENT_CATEGORY_LABELS[profile.category]}</>);
  push(
    'Status',
    profile.status === 'verified' ? (
      <Badge variant="secondary">Verified</Badge>
    ) : (
      <Badge variant="outline">Unverified</Badge>
    ),
  );
  push('Keys', <>{profile.rows.length} row(s) · {profile.rows.reduce((sum, row) => sum + row.keys.length, 0)} key(s)</>);
  if (range) {
    push(
      'Pitch range',
      <>
        <span className="font-mono">{midiToNoteName(range.min)} – {midiToNoteName(range.max)}</span>
        <span className="text-muted-foreground"> (MIDI {range.min}–{range.max})</span>
      </>,
    );
  }
  if (chordKeys.length > 0) {
    push(
      'Chord keys',
      <>
        {chordKeys.length} ({chordKeys.map((key) => key.label).join(', ')})
      </>,
    );
  }
  push('Hold time', <>{profile.timing.holdMs}ms</>);
  push('Minimum repeat gap', <>{profile.timing.minRepeatGapMs}ms</>);
  push('Sustain', <>{profile.timing.sustain ? 'Yes' : 'No'}</>);
  if (profile.kind === 'percussion' && profile.percussionMap) {
    push(
      'Split pitch',
      profile.percussionMap.splitPitch === 'auto' ? (
        <>Auto (median pitch of the track)</>
      ) : (
        <>
          <span className="font-mono">{midiToNoteName(profile.percussionMap.splitPitch)}</span>
          <span className="text-muted-foreground"> (MIDI {profile.percussionMap.splitPitch})</span>
        </>
      ),
    );
  }

  return (
    <div className="mb-6 overflow-x-auto rounded-md border">
      <table className="w-full border-collapse text-sm">
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row" className="w-28 bg-muted/50 px-2.5 py-1.5 text-left font-medium">
                {label}
              </th>
              <td className="border-t px-2.5 py-1.5 leading-6">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function KeyTables({ profile }: { profile: InstrumentProfile }) {
  return (
    <>
      {profile.rows.map((row, index) => (
        <Fragment key={index}>
          <h3 className="mt-6 mb-2 text-base font-semibold">
            Row {index + 1} · {row.label}
          </h3>
          <div className="mb-2 overflow-x-auto rounded-md border">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="px-2.5 py-1.5 text-left font-medium">Key</th>
                  <th className="px-2.5 py-1.5 text-left font-medium">
                    {profile.kind === 'pitched' ? 'Pitch' : 'Voice'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {row.keys.map((key) => (
                  <tr key={key.code}>
                    <td className="border-t px-2.5 py-1.5">
                      <span className="font-mono">{keyLabel(key.code)}</span>
                    </td>
                    <td className="border-t px-2.5 py-1.5 leading-6">
                      {key.pitch !== undefined ? (
                        <>
                          <span className="font-mono">{midiToNoteName(key.pitch)}</span>{' '}
                          <span className="text-muted-foreground">MIDI {key.pitch}</span>
                        </>
                      ) : key.chord !== undefined ? (
                        <>
                          {key.label} (chord){' '}
                          <span className="font-mono">{key.chord.map(midiToNoteName).join(' · ')}</span>
                        </>
                      ) : (
                        <>
                          {voiceLabel(key.voice ?? '')}
                          {key.voice && <span className="text-muted-foreground"> · {key.voice}</span>}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Fragment>
      ))}
    </>
  );
}

/** 帮助页「乐器参数」：按当前乐器列表（含自定义）生成参数速查表，数据与演奏页同源 */
export function InstrumentParams() {
  const entries = useInstrumentStore((state) => state.entries);
  const [selectedId, setSelectedId] = useState(entries[0]?.profile.id);
  const groups = groupInstrumentEntries(entries);
  const profile = entries.find((entry) => entry.profile.id === selectedId)?.profile ?? entries[0]?.profile;

  if (!profile) return <p className="text-sm text-muted-foreground">No instruments available.</p>;

  return (
    <div>
      <h1 className="mb-2 text-2xl font-bold tracking-tight">Instrument parameters</h1>
      <p className="mb-4 text-sm leading-6 text-muted-foreground">
        Key layout, pitch and timing parameters are all here. They use the same data as the Play and Instruments pages, and custom instruments also appear in the dropdown. Hold time and minimum repeat gap are measured lower limits for “the game reliably recognizing a key press”, so lowering them in a custom instrument may drop notes.
      </p>
      <div className="mb-4 max-w-72">
        <Select value={profile.id} onValueChange={setSelectedId}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {groups.map((group) => (
              <SelectGroup key={group.key}>
                <SelectLabel>{group.label}</SelectLabel>
                {group.entries.map((entry) => (
                  <SelectItem key={entry.profile.id} value={entry.profile.id}>
                    {entry.profile.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>

      <h2 className="mt-2 mb-2 text-lg font-semibold">Overview</h2>
      <OverviewRows profile={profile} />

      <h2 className="mt-2 mb-1 text-lg font-semibold">Key layout</h2>
      <KeyTables profile={profile} />

      {profile.kind === 'percussion' && profile.percussionMap && (
        <>
          <h2 className="mt-8 mb-2 text-lg font-semibold">Percussion map (MIDI note → voice)</h2>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="px-2.5 py-1.5 text-left font-medium">Voice</th>
                  <th className="px-2.5 py-1.5 text-left font-medium">Note numbers (names)</th>
                </tr>
              </thead>
              <tbody>
                {groupDrumNotesByVoice(profile.percussionMap.drumNotes).map(([voice, notes]) => (
                  <tr key={voice}>
                    <td className="border-t px-2.5 py-1.5">
                      {voiceLabel(voice)}
                      <span className="text-muted-foreground"> · {voice}</span>
                    </td>
                    <td className="border-t px-2.5 py-1.5 font-mono leading-6">
                      {notes.map((note) => `${note} (${midiToNoteName(note)})`).join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            Notes on the drum track (MIDI channel 10) are mapped to voices with this table. The split pitch only applies to notes written on normal tracks: notes below the split go to the “Don” key and the rest go to the “Ka” key. If the instrument has no Don/Ka voices (for example the Juju Drum), those notes are dropped as “Unmapped”. In that case, use “Assign a note” on the Play page to point each one to an actual note in the score.
          </p>
        </>
      )}
    </div>
  );
}
