import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BrainIcon } from "lucide-react";

import { SettingLink } from "./parts";
import { useGlobalMemoryCount } from "./useGlobalMemoryCount";

/** Global memory is read and changed on the Super Agent's profile. This row leads there. */
export function GlobalMemoryRow() {
  const count = useGlobalMemoryCount();
  const navigate = useNavigate();
  return (
    <GlobalMemoryRowView
      count={count}
      onOpen={() => void navigate({ to: "/super-agent", search: { page: "profile" } })}
    />
  );
}

export function GlobalMemoryRowView(props: {
  /** Null while it is not known. */
  readonly count: number | null;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { count } = props;
  return (
    <SettingLink
      icon={<BrainIcon aria-hidden className="size-4 text-muted-foreground" />}
      title={gt`Global memory`}
      detail={
        count === null
          ? null
          : count === 1
            ? gt({ context: "sentences kept in memory" })`1 entry`
            : gt({ context: "sentences kept in memory" })`${{ count }} entries`
      }
      onOpen={props.onOpen}
    />
  );
}
