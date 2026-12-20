import { useGT } from "gt-react";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useState } from "react";

import "./fileEditingGlow.css";

const REFRESHED_NOTICE_DURATION_MS = 2_400;

export function FileEditingGlow(props: { readonly active: boolean }) {
  const gt = useGT();
  const [wasActive, setWasActive] = useState(props.active);
  const [refreshed, setRefreshed] = useState(false);
  if (wasActive !== props.active) {
    setWasActive(props.active);
    // The file the agent just finished editing has reloaded; say so briefly where the pill was.
    setRefreshed(!props.active);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the "file updated" notice after its display time
  useEffect(() => {
    if (!refreshed) return;
    const timer = setTimeout(() => setRefreshed(false), REFRESHED_NOTICE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [refreshed]);

  return (
    <div
      className="pointer-events-none absolute inset-0 z-30"
      data-vb-file-editing-glow=""
      data-file-editing-glow={props.active ? "true" : "false"}
    >
      <div
        data-vb-file-editing-glow-frame=""
        data-active={props.active ? "true" : "false"}
        aria-hidden="true"
      />
      <div
        data-vb-file-editing-glow-pill=""
        data-active={props.active ? "true" : "false"}
        role={props.active ? "status" : undefined}
        aria-hidden={!props.active}
      >
        <LoaderCircleIcon
          aria-hidden="true"
          className={props.active ? "size-3.5 motion-safe:visible-animate-spin" : "size-3.5"}
        />
        <span>{gt`Agent is editing this file…`}</span>
      </div>
      <div
        data-vb-file-refreshed-notice=""
        data-active={refreshed ? "true" : "false"}
        role={refreshed ? "status" : undefined}
        aria-hidden={!refreshed}
      >
        <CheckIcon aria-hidden="true" className="size-3.25" />
        <span>{gt`File updated and refreshed`}</span>
      </div>
    </div>
  );
}
