import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";

import type { SuperAgentOpenFailure } from "./superAgentOpen";

/** In place of the conversation while it could not be made. */
export function SuperAgentNotOpen(props: {
  readonly environmentId: EnvironmentId;
  readonly failure: SuperAgentOpenFailure;
  readonly onRetry: () => void;
}) {
  const { environmentId, failure, onRetry } = props;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <WorkspacePageHeader electron={isElectron}>
        <span className="text-sm font-medium">
          <T>Super Agent</T>
        </span>
      </WorkspacePageHeader>
      <Empty className="flex-1">
        {failure.kind === "noAgent" ? (
          <>
            <EmptyHeader>
              <EmptyTitle>
                <T>Waiting for an agent</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  Agents are checked when VibeBoss starts. This page opens by itself once one is
                  ready. If none is installed, add one first.
                </T>
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                size="sm"
                render={<Link to="/settings/providers" search={{ environmentId }} />}
              >
                <T>Add an agent</T>
              </Button>
            </EmptyContent>
          </>
        ) : (
          <>
            <EmptyHeader>
              <EmptyTitle>
                <T>The Super Agent did not open</T>
              </EmptyTitle>
              <EmptyDescription>{failure.text}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={onRetry}>
                <T>Retry</T>
              </Button>
            </EmptyContent>
          </>
        )}
      </Empty>
    </div>
  );
}
