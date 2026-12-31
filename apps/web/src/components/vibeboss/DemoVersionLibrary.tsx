import { useGT } from "gt-react";
import { LayoutGrid } from "lucide-react";
import { type DragEvent, type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle } from "~/components/ui/toggle";
import { cn } from "~/lib/utils";
import styles from "./DemoPanel.module.css";
import {
  DemoAgentIcon,
  demoAuthorKey,
  type DemoDrag,
  type DemoDraft,
  type DemoSource,
  useDemoAgentName,
  useDemoDraftName,
} from "./VibeBossDemoSlots";

/** A stored version, listed whether or not a slot shows it. */
export type DemoLibraryEntry = Pick<
  DemoDraft,
  "key" | "author" | "title" | "draftNumber" | "label" | "seq"
>;

export interface DemoLibraryGroup {
  readonly source: DemoSource;
  readonly entries: ReadonlyArray<DemoLibraryEntry>;
}

function DemoVersionRow(props: {
  readonly entry: DemoLibraryEntry;
  readonly thumbnail: ReactNode;
  /** The slot that shows it now. */
  readonly shownAt: number;
  readonly target: number;
  readonly fresh: boolean;
  readonly arrangeable: boolean;
  readonly dragging: boolean;
  readonly onPlace: () => void;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
}) {
  const gt = useGT();
  const draftName = useDemoDraftName();
  const { entry, shownAt, target } = props;
  const here = shownAt === target;
  const name = draftName(entry);
  const version = entry.seq === null ? "" : `v${entry.seq}`;
  const slot = target + 1;
  return (
    <div
      draggable={props.arrangeable}
      onDragStart={props.arrangeable ? props.onDragStart : undefined}
      onDragEnd={props.arrangeable ? props.onDragEnd : undefined}
      className={cn(
        "relative flex min-w-0 items-center gap-2.25 py-1.5 pr-2.5 pl-1.5",
        styles.row,
        styles.text,
        here ? "bg-foreground/5" : props.arrangeable && "hover:bg-accent",
        props.fresh && !here && "bg-primary/8",
        props.dragging && "opacity-40",
      )}
    >
      <span
        className={cn(
          "relative h-12 w-19 shrink-0 overflow-hidden border bg-background",
          styles.rowThumbnail,
        )}
      >
        {props.thumbnail}
      </span>
      <DemoAgentIcon author={entry.author} />
      <span className="shrink-0 font-medium">{name}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">{version}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{entry.title}</span>
      {shownAt === -1 ? null : (
        <span className="shrink-0 text-muted-foreground text-xs">
          {here ? gt`In this slot` : gt`In slot ${{ slot: shownAt + 1 }}`}
        </span>
      )}
      <button
        type="button"
        disabled={here || !props.arrangeable}
        aria-label={gt`${{ name: `${name} ${version}` }}, put in slot ${{ slot }}`}
        onClick={props.onPlace}
        className={cn(
          "absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          styles.row,
        )}
      />
    </div>
  );
}

/** Every version handed in, by task. Choosing one puts it in the chosen slot. */
export function DemoVersionLibrary(props: {
  /** Null while loading. */
  readonly groups: ReadonlyArray<DemoLibraryGroup> | null;
  readonly shownKeys: ReadonlyArray<string | null>;
  readonly target: number;
  readonly freshKeys: ReadonlySet<string>;
  readonly narrow: boolean;
  readonly arrangeable: boolean;
  readonly draggingKey: string | null;
  readonly renderThumbnail: (entry: DemoLibraryEntry) => ReactNode;
  readonly onPlace: (key: string) => void;
  readonly onDragStart: (event: DragEvent<HTMLElement>, drag: DemoDrag) => void;
  readonly onDragEnd: () => void;
  /** Null when the chosen slot has no page to go back to. */
  readonly onBack: (() => void) | null;
}) {
  const gt = useGT();
  const agentName = useDemoAgentName();
  const [filter, setFilter] = useState<string | null>(null);
  const entries = props.groups?.flatMap((group) => group.entries) ?? [];
  const authors = [
    ...new Map(entries.map(({ author }) => [demoAuthorKey(author), author])).values(),
  ];
  const chosen = authors.some((author) => demoAuthorKey(author) === filter) ? filter : null;
  const groups = (props.groups ?? []).flatMap(({ source, entries: all }) => {
    const shown = all.filter(({ author }) => chosen === null || demoAuthorKey(author) === chosen);
    return shown.length === 0 ? [] : [{ source, entries: shown }];
  });
  return (
    <>
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 border-b pr-2 pl-3",
          styles.text,
          props.narrow ? "h-11.5" : "h-10",
        )}
      >
        <b className="min-w-0 flex-1 truncate font-semibold">
          {gt`Choose a version for slot ${{ slot: props.target + 1 }}`}
        </b>
        {authors.length > 1
          ? authors.map((author) => {
              const key = demoAuthorKey(author);
              const label = gt`Only ${{ name: agentName(author) }}`;
              return (
                <SharedTooltipTrigger
                  key={key}
                  render={
                    <Toggle
                      variant="ghost"
                      size="xs"
                      aria-label={label}
                      pressed={chosen === key}
                      onPressedChange={(pressed) => setFilter(pressed ? key : null)}
                    >
                      <DemoAgentIcon author={author} />
                    </Toggle>
                  }
                  label={label}
                />
              );
            })
          : null}
        {props.onBack === null ? null : (
          <Button type="button" variant="ghost-muted" size="xs" onClick={props.onBack}>
            <span className="text-xs">{gt`Back to the page`}</span>
          </Button>
        )}
      </div>
      {props.groups !== null && entries.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutGrid />
            </EmptyMedia>
            <EmptyTitle>{gt`No demos yet`}</EmptyTitle>
            <EmptyDescription>{gt`Demos show here as agents hand them in.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-6">
          {groups.map(({ source, entries: shown }) => (
            <section key={source.key}>
              <h4
                className={cn("mt-3.5 mb-1 flex items-center gap-1.75 font-semibold", styles.text)}
              >
                <span className="flex size-3.75 shrink-0 items-center *:size-3.75">
                  {source.icon}
                </span>
                <span className="min-w-0 truncate">{source.title}</span>
              </h4>
              {shown.map((entry) => (
                <DemoVersionRow
                  key={entry.key}
                  entry={entry}
                  thumbnail={props.renderThumbnail(entry)}
                  shownAt={props.shownKeys.indexOf(entry.key)}
                  target={props.target}
                  fresh={props.freshKeys.has(entry.key)}
                  arrangeable={props.arrangeable}
                  dragging={props.draggingKey === entry.key}
                  onPlace={() => props.onPlace(entry.key)}
                  onDragStart={(event) => props.onDragStart(event, { key: entry.key, from: null })}
                  onDragEnd={props.onDragEnd}
                />
              ))}
            </section>
          ))}
        </div>
      )}
    </>
  );
}
