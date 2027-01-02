import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { SuperWorkstation, TaskCardNoticeBar, TaskCardScope } from "./TaskCards";
import { useLiveTaskCards } from "./useLiveTaskCards";

/** The Super Workstation beside a conversation, with the tasks of every connected computer. */
export function LiveSuperWorkstation({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const source = useLiveTaskCards(threadRef);
  return (
    <TaskCardScope source={source}>
      <SuperWorkstation source={source} />
      <TaskCardNoticeBar over='[data-workspace-area="composer"]' />
    </TaskCardScope>
  );
}
