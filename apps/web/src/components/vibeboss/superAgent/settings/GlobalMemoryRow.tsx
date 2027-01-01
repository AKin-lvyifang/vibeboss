import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BrainIcon } from "lucide-react";

import { SettingLink } from "./parts";

/** What the Super Agent remembers is read and changed on its profile. This row leads there. */
export function GlobalMemoryRow() {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <SettingLink
      icon={<BrainIcon aria-hidden className="size-4 text-muted-foreground" />}
      title={gt`How it works, about you and our story`}
      detail={gt({ context: "verb: go to a page" })`Open`}
      onOpen={() => void navigate({ to: "/super-agent", search: { page: "profile" } })}
    />
  );
}
