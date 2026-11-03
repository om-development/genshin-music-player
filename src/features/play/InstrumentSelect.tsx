import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { groupInstrumentEntries, type InstrumentEntry } from '@/core/instruments/registry';
import { useAdaptStore } from '@/stores/adaptStore';
import { useInstrumentStore } from '@/stores/instrumentStore';

interface InstrumentSelectProps {
  disabled?: boolean;
  /** 切换目标乐器（页面负责重置自动推荐） */
  onValueChange: (id: string) => void;
}

/** 目标乐器选择：内置按分类分组、自定义单独一组，待实测乐器带徽章（设计 01 第 4.3 节） */
export function InstrumentSelect({ disabled, onValueChange }: InstrumentSelectProps) {
  const entries = useInstrumentStore((state) => state.entries);
  const targetId = useAdaptStore((state) => state.targetId);
  const current = entries.find((entry) => entry.profile.id === targetId);
  const groups = groupInstrumentEntries(entries);
  const renderItem = (entry: InstrumentEntry) => (
    <SelectItem key={entry.profile.id} value={entry.profile.id}>
      {entry.profile.name}
      {entry.profile.status === 'unverified' && <Badge variant="outline" className="ml-2">Unverified</Badge>}
    </SelectItem>
  );
  return (
    <div className="flex flex-col gap-1.5">
      <Select value={targetId} onValueChange={onValueChange} disabled={disabled}>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {groups.map((group) => (
            <SelectGroup key={group.key}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.entries.map(renderItem)}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {current?.profile.status === 'unverified' && (
        <p className="text-xs text-muted-foreground">This instrument’s keys and pitches have not been verified in the game and may not match.</p>
      )}
    </div>
  );
}
