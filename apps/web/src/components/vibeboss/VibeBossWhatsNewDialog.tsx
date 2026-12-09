import type { VibeBossWhatsNew } from "@t3tools/contracts";
import { pickVibeBossReleaseNoteSection } from "@t3tools/shared/vibebossReleaseNotes";
import { part, plural, T, useGT, useLocale } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { Fragment, useEffect, useId, useState } from "react";

import { cn } from "~/lib/utils";
import { getDesktopUpdateReleaseHistoryUrl } from "../desktopUpdate.logic";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { Dialog, DialogAction, DialogPopup } from "../ui/dialog";

function withOccurrenceKeys<T>(values: ReadonlyArray<T>, label: (value: T) => string) {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const text = label(value);
    const occurrence = seen.get(text) ?? 0;
    seen.set(text, occurrence + 1);
    return { value, key: JSON.stringify([text, occurrence]) };
  });
}

/** `**bold**` is the only markup a release item keeps. */
export function ReleaseNoteItemText({ text }: { readonly text: string }) {
  const segments = text.split(/\*\*(.+?)\*\*/).map((segment, position) => ({
    text: segment,
    bold: position % 2 === 1,
  }));
  return withOccurrenceKeys(segments, (segment) => `${segment.bold}:${segment.text}`).map(
    ({ value, key }) =>
      value.bold ? (
        <strong className="font-semibold" key={key}>
          {value.text}
        </strong>
      ) : (
        <Fragment key={key}>{value.text}</Fragment>
      ),
  );
}

function formatReleaseDay(releasedAt: string | undefined, locale: string): string | null {
  if (!releasedAt) return null;
  const date = new Date(releasedAt);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date);
}

/**
 * Ends the scroll area halfway through a line of text, so a cut-off list reads as "more below"
 * rather than as the end of the notes.
 */
function fitHalfLinePeek(body: HTMLElement): boolean {
  body.style.maxHeight = "";
  const visible = body.clientHeight;
  if (body.scrollHeight <= visible + 1) return false;
  const top = body.getBoundingClientRect().top - body.scrollTop;
  const items = body.querySelectorAll("li");
  const lineHeight = Number.parseFloat(getComputedStyle(body).lineHeight) || 24;
  let cut = 0;
  for (const item of items) {
    const box = item.getBoundingClientRect();
    const itemTop = box.top - top;
    const lines = Math.max(1, Math.round(box.height / lineHeight));
    for (let line = 0; line < lines; line += 1) {
      const middle = itemTop + line * lineHeight + lineHeight / 2;
      if (middle > visible) break;
      cut = middle;
    }
    if (itemTop > visible) break;
  }
  if (cut > lineHeight) body.style.maxHeight = `${Math.round(cut)}px`;
  return true;
}

function WhatsNewDialog({
  whatsNew,
  onClose,
}: {
  readonly whatsNew: VibeBossWhatsNew;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const titleId = useId();
  const [overflowing, setOverflowing] = useState(false);
  const section = pickVibeBossReleaseNoteSection(whatsNew.notes, locale);
  const releaseDay = formatReleaseDay(whatsNew.releasedAt, locale);
  const skipped = whatsNew.skippedReleaseCount ?? 0;

  // The dialog portal mounts the body after this component commits, so measure when it attaches.
  const bodyRef = (body: HTMLDivElement | null) => {
    if (!body) return;
    const fit = () => setOverflowing(fitHalfLinePeek(body));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  };

  if (!section) return null;
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        aria-labelledby={section.title ? titleId : undefined}
        className="max-h-[min(560px,calc(100vh-6rem))] sm:max-w-[480px]"
        showCloseButton={false}
      >
        <div className="px-6 pt-5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex h-[22px] items-center rounded-md bg-primary/12 px-2 font-medium text-primary dark:bg-primary/22">
              {gt`Updated to ${{ version: whatsNew.version }}`}
            </span>
            {releaseDay ? <span>{releaseDay}</span> : null}
          </div>
          {section.title ? (
            <h2 className="mt-2.5 text-lg leading-snug font-semibold text-pretty" id={titleId}>
              {section.title}
            </h2>
          ) : null}
        </div>
        <div
          className="min-h-0 overflow-y-auto px-6 pt-3.5 pb-1.5 text-sm leading-relaxed"
          ref={bodyRef}
        >
          <ul className="flex flex-col gap-3">
            {withOccurrenceKeys(section.items, (item) => item).map(({ value: item, key }) => (
              <li
                className="relative pl-4 before:absolute before:top-[0.72em] before:left-0.5 before:size-[5px] before:rounded-full before:bg-muted-foreground"
                key={key}
              >
                <ReleaseNoteItemText text={item} />
              </li>
            ))}
          </ul>
        </div>
        <div className={cn("flex items-center gap-2 px-6 pt-3 pb-4.5", overflowing && "border-t")}>
          <a
            className="-ml-1.5 inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            href={getDesktopUpdateReleaseHistoryUrl()}
            onClick={(event) => {
              event.preventDefault();
              void openDesktopUpdateReleaseNotes(
                window.desktopBridge,
                getDesktopUpdateReleaseHistoryUrl(),
              );
            }}
          >
            {skipped > 0 ? (
              gt`${plural(
                { count: skipped },
                {
                  one: part`${{ count: skipped }} earlier update`,
                  other: part`${{ count: skipped }} earlier updates`,
                },
              )}`
            ) : (
              <T>View all release notes</T>
            )}
            <ExternalLinkIcon aria-hidden className="size-3" />
          </a>
          <span className="grow" />
          <DialogAction className="min-w-[76px]" onClick={onClose}>
            <T>Got it</T>
          </DialogAction>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** Desktop only: after an upgrade, shows that version's notes once in the UI's language. */
export function VibeBossWhatsNewDialog() {
  const [whatsNew, setWhatsNew] = useState<VibeBossWhatsNew | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop shell's record of the last version shown, once per launch
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.getVibeBossWhatsNew) return;
    let cancelled = false;
    bridge
      .getVibeBossWhatsNew()
      .then((next) => {
        if (!cancelled) setWhatsNew(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!whatsNew) return null;
  return (
    <WhatsNewDialog
      whatsNew={whatsNew}
      onClose={() => {
        setWhatsNew(null);
        void window.desktopBridge?.markVibeBossWhatsNewSeen?.(whatsNew.version);
      }}
    />
  );
}
