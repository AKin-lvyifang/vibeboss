import { useGT } from "gt-react";

import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import css from "./switchHost.module.css";

/** Asks before the Super Agent moves to another computer. */
export function SwitchHostDialog({
  computer,
  open,
  onOpenChange,
  onConfirm,
}: {
  /** Kept while the dialog closes, so its words do not change on the way out. */
  readonly computer: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-110" showCloseButton={false}>
        <div className={css.dialog}>
          <DialogHeader>
            <DialogTitle>{gt`Make ${{ computer }} the host?`}</DialogTitle>
            <DialogDescription>
              {gt`The Super Agent moves to ${{ computer }} and picks up the conversation and global memory there. Tasks already running are not affected.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>{gt`Cancel`}</DialogClose>
            <Button size="sm" onClick={onConfirm}>
              {gt`Make host`}
            </Button>
          </DialogFooter>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
