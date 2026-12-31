import {
  addDemoPosition,
  demoDecision,
  type DemoPosition,
  demoSelection,
  isOldDemoVersion,
  placeDemoPosition,
  removeDemoPosition,
} from "@t3tools/client-runtime/vibeboss-demo-panel";
import type { DemoAdoption, DemoSlot, VibeBossDemoVersion } from "@t3tools/contracts/vibebossDemo";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { type DemoNote, DemoPageFrame } from "../DemoPageStage";
import { DemoPanelView } from "../DemoPanelView";
import { useDemoPanelState } from "../VibeBossDemoPanelState";
import { type DemoDraft, type DemoSource, DemoThumbnail } from "../VibeBossDemoSlots";
import { sampleDemoPageUrl, sampleDemoThumbnailUrl } from "./sampleProjectData";

const NOTHING_FRESH: ReadonlySet<string> = new Set();

/**
 * The live Demo panel over the sample's bundled pages. Arranging, adopting and notes only change
 * this screen; nothing is saved or sent.
 */
export function SampleDemoPanel(props: {
  readonly title: string;
  readonly versions: ReadonlyArray<VibeBossDemoVersion>;
  readonly positions: ReadonlyArray<DemoPosition>;
  readonly onArrange: (positions: ReadonlyArray<DemoPosition>) => void;
  readonly libraryOpen: boolean;
  readonly onCloseLibrary: () => void;
  readonly visible: boolean;
}) {
  const { versions, positions } = props;
  const [adoption, setAdoption] = useState<DemoAdoption | null>(null);
  const [notes, setNotes] = useState<Readonly<Record<string, ReadonlyArray<DemoNote>>>>({});
  const source: DemoSource = {
    key: "sample",
    title: props.title,
    icon: <FolderIcon />,
    size: null,
  };
  const draftOf = (version: VibeBossDemoVersion): DemoDraft => ({
    key: version.id,
    author: version,
    title: version.title,
    draftNumber: version.draftNumber ?? null,
    label: null,
    seq: version.seq,
    old: isOldDemoVersion(version, versions),
    mobile: version.mobile === true,
    pending: null,
    source,
    decision: demoDecision({ versionId: version.id, adoption, card: null }),
    pins: notes[version.id] ?? [],
    movable: true,
    removable: true,
    feedback: true,
  });
  const drafts = positions.map((position) => {
    const version = versions.find((candidate) => candidate.id === position?.versionId);
    return version === undefined ? null : draftOf(version);
  });
  const filled = drafts.map((draft) => draft !== null);
  const panel = useDemoPanelState(`sample:${props.title}`, filled);
  return (
    <DemoPanelView
      drafts={drafts}
      selected={panel.selected}
      onSelect={panel.select}
      arrangeable
      canAdd
      onAdd={() => {
        props.onArrange(addDemoPosition(positions));
        panel.select(positions.length, true);
      }}
      onRemove={(removed) => {
        const next = removeDemoPosition(positions, removed);
        const shrinks = next.length < positions.length;
        props.onArrange(next);
        panel.select(
          demoSelection.afterRemoval({ selected: panel.selected, removed, filled, shrinks }),
        );
      }}
      onPlace={(versionId, index) => {
        props.onArrange(placeDemoPosition(positions, { versionId }, index));
        panel.select(panel.selected);
        props.onCloseLibrary();
      }}
      library={{
        open: props.libraryOpen,
        groups: [
          {
            source,
            entries: versions
              .map(draftOf)
              .sort(
                (left, right) =>
                  (left.draftNumber ?? 0) - (right.draftNumber ?? 0) ||
                  (right.seq ?? 0) - (left.seq ?? 0),
              ),
          },
        ],
        freshKeys: NOTHING_FRESH,
        onClose: props.onCloseLibrary,
      }}
      running={props.visible}
      renderPage={(draft) => (
        <DemoPageFrame url={sampleDemoPageUrl(draft.key)} title={draft.title ?? ""} />
      )}
      renderThumbnail={(entry) => (
        <DemoThumbnail
          key={entry.key}
          url={sampleDemoThumbnailUrl(entry.key)}
          author={entry.author}
          title={entry.title}
        />
      )}
      onOpenSource={null}
      note={panel.note}
      onNoteChange={panel.setNote}
      onAdopt={async (draft, index, text) => {
        setAdoption({
          versionId: draft.key,
          requestId: draft.key,
          slot: (index + 1) as DemoSlot,
          text,
          adoptedAt: new Date().toISOString(),
          rejectedVersionIds: [],
        });
        return true;
      }}
      onAnnotate={async (draft, _index, note) => {
        setNotes((current) => ({ ...current, [draft.key]: [...(current[draft.key] ?? []), note] }));
        return true;
      }}
    />
  );
}
