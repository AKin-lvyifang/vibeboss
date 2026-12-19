import { VIBEBOSS_DEMO_SLOTS, type DemoLayout, type VibeBossDemoVersion } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { LayoutGridIcon } from "lucide-react";

import { Button } from "../../ui/button";
import { DemoLibraryList, DemoSlotCard, DemoThumbnail } from "../VibeBossDemoSlots";
import { sampleDemoPageUrl, sampleSlotStatuses } from "./sampleProjectData";

const ignore = () => {};

/**
 * The Demo panel's slots and library, drawn by the parts the live panel uses, over the sample's
 * bundled pages. Arranging only moves them on this screen; nothing is saved.
 */
export function SampleDemoPanel(props: {
  readonly versions: ReadonlyArray<VibeBossDemoVersion>;
  readonly layout: DemoLayout;
  readonly onLayoutChange: (layout: DemoLayout) => void;
  readonly libraryOpen: boolean;
  readonly visible: boolean;
  readonly onOpen: (versionId: string) => void;
}) {
  const { versions, layout } = props;
  const statuses = sampleSlotStatuses(versions, layout);
  const arrange = (pick: (id: DemoLayout[number], index: number) => DemoLayout[number]) =>
    props.onLayoutChange([pick(layout[0], 0), pick(layout[1], 1), pick(layout[2], 2)]);
  const place = (versionId: string, slot: (typeof VIBEBOSS_DEMO_SLOTS)[number]) =>
    arrange((id, index) => (index === slot - 1 ? versionId : id === versionId ? null : id));
  const clear = (slot: (typeof VIBEBOSS_DEMO_SLOTS)[number]) =>
    arrange((id, index) => (index === slot - 1 ? null : id));
  const slotCards = (compact: boolean) =>
    VIBEBOSS_DEMO_SLOTS.map((slot) => {
      const entry = statuses.find((candidate) => candidate.slot === slot);
      return (
        <DemoSlotCard
          key={slot}
          slot={slot}
          entry={entry}
          thumbnail={
            entry?.versionId == null ? null : (
              <DemoThumbnail url={sampleDemoPageUrl(entry.versionId)} />
            )
          }
          compact={compact}
          over={false}
          dragging={false}
          arrangeable
          drop={undefined}
          onDragStart={ignore}
          onDragEnd={ignore}
          onOpen={(opened) => opened.versionId && props.onOpen(opened.versionId)}
          onClear={clear}
        />
      );
    });
  return (
    <div className="flex h-full min-h-0 flex-col">
      {props.libraryOpen ? (
        <>
          <div className="flex h-37.5 shrink-0 gap-2 p-2 pb-1">{slotCards(true)}</div>
          <div data-demo-library="" className="flex min-h-0 flex-1 flex-col">
            <DemoLibraryList
              versions={versions}
              layout={layout}
              freshCount={0}
              visible={props.visible}
              renderThumbnail={(version) => <DemoThumbnail url={sampleDemoPageUrl(version.id)} />}
              arrangeable
              draggingId={null}
              onDragStart={ignore}
              onDragEnd={ignore}
              onOpen={(version) => props.onOpen(version.id)}
              onPlace={(version, slot) => place(version.id, slot)}
            />
          </div>
        </>
      ) : (
        <div className="flex h-full min-h-0 flex-col gap-2 p-2">{slotCards(false)}</div>
      )}
    </div>
  );
}

/** A sample demo page opened from a slot, as a browser tab shows it. */
export function SampleDemoPreview(props: {
  readonly version: VibeBossDemoVersion;
  readonly onBackToSlots: () => void;
}) {
  const gt = useGT();
  const { version } = props;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/60 pr-1.5 pl-3 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- the sample page's address, not copy */}
          {`autumn-launch / ${version.agent.toLowerCase()}-v${version.seq}.html`}
        </span>
        <Button size="xs" variant="outline" onClick={props.onBackToSlots}>
          <LayoutGridIcon />
          {gt`Back to slots`}
        </Button>
      </div>
      <iframe
        key={version.id}
        src={sampleDemoPageUrl(version.id)}
        title={version.title ?? ""}
        // Sample pages run their own scripts, but never with the app's origin.
        sandbox="allow-scripts allow-forms"
        className="min-h-0 w-full flex-1 border-0 bg-background"
      />
    </div>
  );
}
