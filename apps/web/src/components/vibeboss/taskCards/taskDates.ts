import { useLocale } from "gt-react";

const formatters = new Map<string, Intl.DateTimeFormat>();
function format(date: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  const key = `${locale}:${Object.values(options).join()}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    formatters.set(key, formatter);
  }
  return formatter.format(new Date(`${date}T00:00:00Z`));
}

const twoDigits = (value: number) => String(value).padStart(2, "0");
/** The reader's own day a moment falls on, as "2026-12-23". */
export function localDay(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

/** Short names of days such as "2026-12-23". Chinese writes them as the design does: 12-23. */
export function useTaskDates() {
  const locale = useLocale();
  const chinese = locale.startsWith("zh");
  const day = (date: string) =>
    chinese ? date.slice(5) : format(date, locale, { month: "short", day: "numeric" });
  return {
    day,
    /** "2027-01" as 2027 年 1 月. */
    month: (month: string) =>
      chinese
        ? `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`
        : format(`${month}-01`, locale, { year: "numeric", month: "long" }),
    monthOfYear: (month: string) =>
      chinese ? `${Number(month.slice(5))} 月` : format(`${month}-01`, locale, { month: "long" }),
    year: (month: string) =>
      chinese ? `${month.slice(0, 4)} 年` : format(`${month}-01`, locale, { year: "numeric" }),
    longDay: (date: string) =>
      chinese
        ? `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`
        : format(date, locale, { month: "long", day: "numeric" }),
    weekday: (date: string) => format(date, locale, { weekday: chinese ? "narrow" : "short" }),
    longWeekday: (date: string) => format(date, locale, { weekday: chinese ? "short" : "long" }),
    dayAndWeekday: (date: string) =>
      chinese
        ? `${day(date)} ${format(date, locale, { weekday: "short" })}`
        : format(date, locale, { weekday: "short", month: "short", day: "numeric" }),
    hour: (hour: number) =>
      chinese
        ? `${hour} 点`
        : new Intl.DateTimeFormat(locale, { hour: "numeric", timeZone: "UTC" }).format(
            hour * 3_600_000,
          ),
  };
}
