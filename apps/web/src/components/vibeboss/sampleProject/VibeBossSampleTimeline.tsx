import {
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { EyeIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { ComposerSurface } from "../../chat/ComposerSurface";
import { HtmlRenderFrame } from "../../chat/HtmlRenderFrame";
import {
  ReadOnlyComposerBar,
  ReadOnlyComposerLead,
  ReadOnlyComposerStatus,
} from "../../chat/ReadOnlyComposerBar";
import { ReadOnlyThreadTimeline } from "../../chat/ReadOnlyThreadTimeline";
import type { TimelineRow, TurnItemSource } from "../../chat/timelineRowContext";
import { SAMPLE_SKILLS, sampleVisualUrl } from "./sampleProjectData";

const NO_ENVIRONMENT_ID = EnvironmentId.make("guest");
const NO_ATTACHMENT_URLS: ReadonlyMap<string, string> = new Map();
const noAttachmentUrls = () => NO_ATTACHMENT_URLS;
const ignore = () => {};

/** Stands where the composer would: a sample thread takes no messages. */
export function SampleReadOnlyComposer() {
  const gt = useGT();
  return (
    <div className="chat-composer-lane flex shrink-0 flex-col gap-1 pt-1.5 pb-4 sm:pt-2 sm:pb-5">
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <div className="relative z-10">
            <ReadOnlyComposerBar>
              <ReadOnlyComposerLead>
                <EyeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate font-medium text-foreground">
                  <T>Read-only</T>
                </span>
              </ReadOnlyComposerLead>
              <ReadOnlyComposerStatus>{gt`Sample thread · nothing here is sent`}</ReadOnlyComposerStatus>
            </ReadOnlyComposerBar>
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}

/** A bundled sample thread drawn by the read-only timeline every shared thread uses. */
export function SampleReadOnlyTimeline(props: {
  readonly threadKey: string;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly turnItemSource: TurnItemSource;
  readonly onOpenThread?: (threadId: ThreadId) => void;
  readonly footer?: ReactNode;
}) {
  // The sample's visuals are bundled pages, named by the attachment id their tool call reports.
  const renderHtmlRender = useStableCallback(
    (row: Extract<TimelineRow, { kind: "html-render" }>) => (
      <div className="html-preview-lane min-w-0 px-1">
        <HtmlRenderFrame
          environmentId={NO_ENVIRONMENT_ID}
          htmlRender={row.htmlRender}
          threadRef={undefined}
          staticSrc={sampleVisualUrl(row.htmlRender.attachmentId)}
        />
      </div>
    ),
  );
  return (
    <ReadOnlyThreadTimeline
      threadKey={props.threadKey}
      projection={props.projection}
      historyControls={undefined}
      turnItemSource={props.turnItemSource}
      attachmentUrls={noAttachmentUrls}
      onImageExpand={ignore}
      onFileOpen={ignore}
      renderHtmlRender={renderHtmlRender}
      skills={SAMPLE_SKILLS}
      {...(props.onOpenThread ? { onOpenThread: props.onOpenThread } : {})}
    >
      {() => props.footer ?? null}
    </ReadOnlyThreadTimeline>
  );
}
