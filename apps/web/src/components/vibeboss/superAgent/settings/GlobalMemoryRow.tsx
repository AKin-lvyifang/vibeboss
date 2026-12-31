import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BrainIcon } from "lucide-react";

import { SettingLink } from "./parts";

/** Global memory is read and changed on the Super Agent's profile. This row leads there. */
export function GlobalMemoryRow() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <SettingLink
      icon={<BrainIcon aria-hidden className="size-4 text-muted-foreground" />}
      title={gt`The Super Agent's memory`}
      detail={gt({ context: "verb: go to a page" })`Open`}
      onOpen={() => void navigate({ to: "/super-agent", search: { page: "profile" } })}
    />
  );
}
