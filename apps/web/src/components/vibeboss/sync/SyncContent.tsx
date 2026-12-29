import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { SettingsSection } from "../../settings/settingsLayout";
import { InlineButton } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { chosenSkills, type SyncSelection } from "./syncState";
import type { LoadedSync } from "./useSync";

type Kind = Exclude<keyof SyncSelection, "excludedSkillIds">;

/** Three columns read by column, two by row; each keeps related kinds beside each other. */
const CELLS: ReadonlyArray<{ readonly kind: Kind; readonly order: string }> = [
  { kind: "personalMemory", order: "order-1" },
  { kind: "leadRules", order: "order-3 @2xl/sync:order-2" },
  { kind: "skills", order: "order-5 @2xl/sync:order-3" },
  { kind: "pitfallMemory", order: "order-2 @2xl/sync:order-4" },
  { kind: "globalRules", order: "order-4 @2xl/sync:order-5" },
  { kind: "members", order: "order-6" },
];

export function SyncContent(props: { readonly sync: LoadedSync; readonly onSkills: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { sync } = props;
  const { selection } = sync.state;
  const skills = sync.catalog?.skills ?? [];
  const choosable = skills.filter((skill) => !skill.overLimit).length;
  const chosen = chosenSkills(selection, skills).length;
  const partial = selection.skills && chosen < choosable;
  const text: Record<Kind, { readonly title: string; readonly detail: string }> = {
    personalMemory: {
      title: gt`Personal memory`,
      detail: gt`Your name, habits and preferences`,
    },
    leadRules: {
      title: gt`Lead rules`,
      detail: gt`How the lead delegates and reports`,
    },
    skills: { title: gt`Skills`, detail: gt`Choose which skills to sync` },
    pitfallMemory: {
      title: gt`Pitfall memory`,
      detail: gt`Where you corrected an agent`,
    },
    globalRules: {
      title: gt`Global rules`,
      detail: gt`Shared rules, and the global rules of Claude, Codex and others`,
    },
    members: {
      title: gt`Roles`,
      detail: gt`Member names and notes. Each environment sets its own agents and models.`,
    },
  };
  const open = (kind: Kind) => {
    switch (kind) {
      case "personalMemory":
        return navigate({ to: "/settings/memory", search: { tab: "personal" } });
      case "pitfallMemory":
        return navigate({ to: "/settings/memory", search: { tab: "taste" } });
      case "skills":
        return navigate({ to: "/settings/capabilities" });
      default:
        return navigate({ to: "/agents" });
    }
  };
  const toggle = (kind: Kind) => {
    void sync.setContent(
      kind === "skills"
        ? {
            ...selection,
            skills: partial || !selection.skills,
            excludedSkillIds: partial || !selection.skills ? [] : selection.excludedSkillIds,
          }
        : { ...selection, [kind]: !selection[kind] },
    );
  };
  return (
    <SettingsSection title={gt`Synced content`}>
      <div className="grid grid-cols-2 gap-y-4 py-4 @2xl/sync:grid-cols-3">
        {CELLS.map(({ kind, order }) => (
          <div
            key={kind}
            className={cn(
              "flex min-w-0 items-start gap-2.5 border-border/50 px-3 sm:px-4",
              order,
              ["pitfallMemory", "globalRules", "members"].includes(kind) && "border-s",
              kind === "pitfallMemory" && "@2xl/sync:border-s-0",
              ["leadRules", "skills"].includes(kind) && "@2xl/sync:border-s",
            )}
          >
            <Checkbox
              className="mt-0.5"
              aria-label={gt`Sync ${{ name: text[kind].title }}`}
              checked={kind === "skills" ? selection.skills && !partial : selection[kind]}
              indeterminate={kind === "skills" && partial}
              disabled={sync.locked}
              onCheckedChange={() => toggle(kind)}
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2">
                <span className="text-sm">
                  <InlineButton onClick={() => void open(kind)}>{text[kind].title}</InlineButton>
                </span>
                {kind === "skills" ? (
                  <span className="text-xs">
                    <InlineButton
                      tone="muted"
                      aria-label={gt`Choose skills`}
                      onClick={props.onSkills}
                    >
                      {gt({ context: "number of synced skills" })`${{ count: chosen }} selected`}
                      <ChevronRightIcon aria-hidden className="size-3" />
                    </InlineButton>
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
                {text[kind].detail}
              </p>
            </div>
          </div>
        ))}
      </div>
    </SettingsSection>
  );
}
