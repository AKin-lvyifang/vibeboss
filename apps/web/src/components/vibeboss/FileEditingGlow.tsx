import { useGT } from "gt-react";
import { LoaderCircleIcon } from "lucide-react";

import "./fileEditingGlow.css";

export function FileEditingGlow(props: { readonly active: boolean }) {
  const gt = useGT();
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
    </div>
  );
}
