import type { SuperAgentProfileChange } from "@t3tools/contracts/vibebossSuperAgent";
import { useGT } from "gt-react";
import { CheckIcon, Undo2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import { Dialog, DialogClose, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { changeTime } from "./profile.logic";
import { useChapterLabels } from "./profileLabels";
import styles from "./SuperAgentProfile.module.css";

export type ProfileChange = typeof SuperAgentProfileChange.Type;

export interface ProfileHistory {
  /** Newest first. Null until they arrive. */
  readonly changes: readonly ProfileChange[] | null;
  readonly error: string | null;
}

function Change({
  change,
  onUndo,
}: {
  readonly change: ProfileChange;
  readonly onUndo: ((changeId: string) => Promise<void>) | null;
}) {
  const gt = useGT();
  const labels = useChapterLabels();
  const [undoing, setUndoing] = useState(false);
  const undo = async () => {
    if (onUndo === null) return;
    setUndoing(true);
    await onUndo(change.id);
    setUndoing(false);
  };
  return (
    <section className={styles.record}>
      <div className={styles.recordLine}>
        <time dateTime={change.at}>{changeTime(change.at)}</time>
        {change.undone ? (
          <Button variant="ghost-muted" disabled>
            <CheckIcon aria-hidden />
            {gt({ context: "this change was undone" })`Undone`}
          </Button>
        ) : change.undoable && onUndo !== null ? (
          <Button variant="ghost-muted" disabled={undoing} onClick={() => void undo()}>
            <Undo2Icon aria-hidden />
            {gt({ context: "button, takes back this one change" })`Undo`}
          </Button>
        ) : null}
      </div>
      <strong>{change.chapter === "story" ? change.heading : labels[change.chapter]}</strong>
      {change.before === "" ? null : (
        <div className={styles.replaced}>
          <ChatMarkdown text={change.before} cwd={undefined} />
        </div>
      )}
      {change.after === "" ? null : <ChatMarkdown text={change.after} cwd={undefined} />}
    </section>
  );
}

export function ProfileHistoryDialog({
  open,
  history,
  onOpenChange,
  onRetry,
  onUndo,
}: {
  readonly open: boolean;
  readonly history: ProfileHistory;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRetry: () => void;
  readonly onUndo: ((changeId: string) => Promise<void>) | null;
}) {
  const gt = useGT();
  const { changes, error } = history;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup bottomStickOnMobile={false} showCloseButton={false}>
        <div className={styles.dialogHead}>
          <DialogTitle>
            {gt({ context: "edits to the Super Agent's profile" })`Change history`}
          </DialogTitle>
          <DialogClose
            render={<Button size="icon" variant="ghost" />}
            aria-label={gt({ context: "button, closes the dialog" })`Close`}
          >
            <XIcon />
          </DialogClose>
        </div>
        <div className={styles.dialogBody} aria-busy={changes === null && error === null}>
          {error !== null ? (
            <div className={styles.dialogNotice} role="alert">
              {error}
              <Button variant="outline" onClick={onRetry}>
                {gt({ context: "button, reads the page again" })`Retry`}
              </Button>
            </div>
          ) : changes === null ? (
            <div className={styles.dialogNotice} />
          ) : changes.length === 0 ? (
            <div className={styles.dialogNotice}>{gt`No changes yet`}</div>
          ) : (
            changes.map((change) => <Change key={change.id} change={change} onUndo={onUndo} />)
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
