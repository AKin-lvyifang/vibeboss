import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import { nextAttentionThread, openNextAttention, useAttentionState } from "../../vibebossAttention";
import { Button } from "../ui/button";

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
