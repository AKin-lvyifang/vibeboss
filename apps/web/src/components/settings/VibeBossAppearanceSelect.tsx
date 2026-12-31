import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function VibeBossAppearanceSelect<T extends string | number | null>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (selection: T) => void;
}) {
  return (
    <Select
      value={String(value)}
      onValueChange={(next) => {
        const match = options.find(([key]) => String(key) === next);
        if (match) onChange(match[0]);
      }}
    >
      <SelectTrigger aria-label={label} size="sm" className="w-auto min-w-24 max-w-full">
        <SelectValue>{options.find(([key]) => key === value)?.[1]}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {options.map(([key, title]) => (
          <SelectItem key={String(key)} value={String(key)}>
            {title}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
