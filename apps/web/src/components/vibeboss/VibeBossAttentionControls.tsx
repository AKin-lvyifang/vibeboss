import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ArrowRightIcon, CornerDownRightIcon, XIcon } from "lucide-react";

import {
  dismissHandledNotice,
  nextAttentionThread,
  openNextAttention,
  returnToHandledThread,
  useAttentionState,
} from "../../vibebossAttention";
import { useAdvanceAfterHandled } from "../../vibebossSplitView";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";

/** VibeBoss split view, chat header: jump to the thread that has waited on the user longest. */
export function NextAttentionButton(props: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const attention = useAttentionState();
  const currentKey = scopedThreadKey(props.threadRef);
  const waiting = attention.queue.filter((thread) => thread.key !== currentKey).length;
  if (!attention.enabled || nextAttentionThread(attention.queue, currentKey) === null) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      className="shrink-0 [-webkit-app-region:no-drag]"
      aria-label={gt`Next thread waiting on you, ${{ count: waiting }} waiting`}
      onClick={() => openNextAttention(currentKey)}
    >
      <T>Next waiting</T>
      <span className="text-muted-foreground tabular-nums">{waiting}</span>
      <ArrowRightIcon aria-hidden />
    </Button>
  );
}

/** Under the chat header after an automatic jump: which thread was handled, and a way back. */
export function HandledThreadNotice(props: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const attention = useAttentionState();
  const handled = attention.handled;
  if (!attention.enabled || handled === null || handled.toKey !== scopedThreadKey(props.threadRef))
    return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 py-1.5 pr-2.5 pl-5 text-muted-foreground text-xs">
      <CornerDownRightIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        <T>
          Handled “<Var>{handled.from.title}</Var>”
        </T>
      </span>
      <Button size="xs" variant="outline" onClick={returnToHandledThread}>
        <T>Back to previous</T>
      </Button>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Close`}
        onClick={dismissHandledNotice}
      >
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}

/** In the composer: after a send, an approval or a denial, open the next waiting thread. */
export function AdvanceAfterHandledSwitch() {
  const attention = useAttentionState();
  const [advance, setAdvance] = useAdvanceAfterHandled();
  if (!attention.enabled) return null;
  return (
    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap text-muted-foreground text-xs hover:text-foreground">
      <Switch size="sm" checked={advance} onCheckedChange={(checked) => setAdvance(checked)} />
      <T>Jump to next after sending</T>
    </label>
  );
}
