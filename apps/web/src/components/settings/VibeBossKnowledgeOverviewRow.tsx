// VibeBoss: the knowledge row in Settings → Memory → Overview.
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  useKnowledgeOverview,
  useOrganizeKnowledgeNow,
} from "../vibeboss/knowledge/KnowledgeUpdates";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function KnowledgeOverviewRow(props: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
  readonly name: (label: ReactNode, status: ReactNode) => ReactNode;
  readonly modelBadge: ReactNode;
  readonly controls: (children: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const setting = useSearchableSetting();
  const overview = useKnowledgeOverview(props.environmentId);
  const organize = useOrganizeKnowledgeNow(props.environmentId);
  const data = overview.data;
  const busy = organize.busy || data?.running === true;
  const status =
    data === null || data === undefined
      ? ""
      : !data.enabled
        ? gt({ context: "knowledge is not set up" })`Not set up`
        : [
            gt`${plural(
              { count: data.totals.points },
              {
                one: part`${{ count: data.totals.points }} knowledge point`,
                other: part`${{ count: data.totals.points }} knowledge points`,
              },
            )}`,
            gt`${plural(
              { count: data.totals.topics },
              {
                one: part`${{ count: data.totals.topics }} topic`,
                other: part`${{ count: data.totals.topics }} topics`,
              },
            )}`,
            gt`${{ count: data.pendingCount }} to organize`,
          ].join(" · ");
  return (
    <SettingsRow
      {...setting("knowledge-memory")}
      title={props.name(<T>Knowledge</T>, status)}
      control={props.controls(
        <>
          {props.modelBadge}
          {data?.enabled ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!organize.allowed || busy || props.readOnly}
              onClick={() => void organize.run()}
            >
              {busy ? <Spinner /> : null}
              <T>Organize now</T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => void navigate({ to: "/knowledge" })}>
            <T>View</T>
            <ChevronRightIcon />
          </Button>
        </>,
      )}
    />
  );
}
