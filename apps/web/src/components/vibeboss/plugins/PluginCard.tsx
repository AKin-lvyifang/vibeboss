import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { useGT } from "gt-react";
import {
  CopyIcon,
  DownloadIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightOpenIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useTurnItemDetail } from "~/state/queries";
import { Button } from "../../ui/button";
import { ToggleGroup, ToggleGroupItem } from "../../ui/toggle-group";
import { toastManager } from "../../ui/toast";
import type { ChartControls } from "./PluginFrame";
import { PluginIcon } from "./PluginNavigation";
import { usePlugins, usePluginText } from "./usePlugins";

const PluginFrame = lazy(async () => ({ default: (await import("./PluginFrame")).PluginFrame }));

interface CardProps {
  id: string;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  itemId: TurnItemId;
  revision: string;
  conversation: ScopedThreadRef | null;
  onFullscreenChange: (value: boolean) => void;
}

function CardSummary({ environmentId, threadId, itemId, revision }: CardProps) {
  const item = useTurnItemDetail({ environmentId, threadId, itemId, revision }).data?.item;
  if (item?.type !== "dynamic_tool") return null;
  const output = item.output as {
    result?: { content?: readonly { type: string; text?: string }[] };
  } | null;
  const summary = output?.result?.content?.find((block) => block.type === "text")?.text;
  return typeof summary === "string" ? <p className="text-sm">{summary}</p> : null;
}

export default function PluginCard(props: CardProps) {
  const { enabled, ready, supported } = usePlugins(props.environmentId);
  const entry = enabled.find(
    ({ plugin }) => plugin.id === props.id && plugin.places.includes("chat"),
  );
  const [visible, setVisible] = useState(false);
  const observe = useStableCallback((node: HTMLDivElement) => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        observer.disconnect();
        setVisible(true);
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  });
  if (!supported) return null;
  if (!visible) return <div ref={observe} className="h-72" />;
  if (!entry) return ready ? <CardSummary {...props} /> : null;
  return <CardBody key={entry.plugin.digest} {...props} plugin={entry.plugin} />;
}

function CardBody(props: CardProps & { plugin: PluginListing }) {
  const { plugin, environmentId, id, threadId, itemId, conversation } = props;
  const gt = useGT();
  const name = usePluginText()(plugin.name);
  const chart = plugin.id === "vibeboss.table-chart-panel";
  const [mode, setMode] = useState<ChartControls["mode"]>("bars");
  const snapshot = useRef<(() => Promise<Blob>) | null>(null);
  const [height, setHeight] = useState(280);
  const [fullscreen, setFullscreen] = useState(false);
  const [inlineHeight, setInlineHeight] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const change = useStableCallback(props.onFullscreenChange);
  const enter = useStableCallback((node: HTMLDivElement) => {
    const container = node.parentElement;
    if (!container) return;
    container.showPopover();
    change(true);
    return () => {
      if (container.matches(":popover-open")) container.hidePopover();
      change(false);
    };
  });
  const save = async (copy: boolean) => {
    const get = snapshot.current;
    if (!get) return;
    try {
      if (copy) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": get() })]);
        toastManager.add({ type: "success", title: gt`Image copied` });
      } else {
        const blob = await get();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = name + ".png";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch {
      toastManager.add({
        type: "error",
        title: copy ? gt`Couldn't copy the image.` : gt`Couldn't export the image.`,
      });
    }
  };
  const expand = fullscreen ? gt`Restore` : gt`Enlarge`;
  const pin = gt`Open in right panel`;
  const copy = gt`Copy image`;
  const download = gt`Export PNG`;
  return (
    <div className="min-w-0 px-1" style={fullscreen ? { height: inlineHeight } : undefined}>
      <div
        ref={box}
        popover="auto"
        onToggle={(e) => {
          if (e.newState === "closed") setFullscreen(false);
        }}
        role={fullscreen ? "dialog" : "group"}
        aria-label={name}
        className={cn(
          "@container min-w-0 overflow-hidden rounded-xl border bg-card text-foreground",
          fullscreen
            ? "fixed inset-0 m-auto flex max-h-[calc(100dvh-3rem)] w-[min(1180px,calc(100dvw-2rem))] flex-col shadow-2xl backdrop:bg-background/70"
            : "static! m-0 block! w-full max-w-full",
        )}
      >
        {fullscreen && <div ref={enter} />}
        <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 p-2 pl-3.5">
          <PluginIcon plugin={plugin} className="size-4 shrink-0 text-muted-foreground" />
          <b className="min-w-0 flex-1 truncate text-sm font-medium">{name}</b>
          {chart && (
            <div className="@max-sm:order-last @max-sm:w-full">
              <ToggleGroup
                value={[mode]}
                onValueChange={([next]) => {
                  if (next === "bars" || next === "lines") setMode(next);
                }}
              >
                <ToggleGroupItem value="bars">{gt`Bar chart`}</ToggleGroupItem>
                <ToggleGroupItem value="lines">{gt`Line chart`}</ToggleGroupItem>
              </ToggleGroup>
            </div>
          )}
          <div className="flex shrink-0 items-center">
            {chart && (
              <>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={copy}
                  title={copy}
                  onClick={() => void save(true)}
                >
                  <CopyIcon />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={download}
                  title={download}
                  onClick={() => void save(false)}
                >
                  <DownloadIcon />
                </Button>
              </>
            )}
            {conversation && plugin.places.includes("panel") && (
              <Button
                variant="ghost-muted"
                size="icon-sm"
                title={pin}
                aria-label={pin}
                onClick={() => {
                  setFullscreen(false);
                  useRightPanelStore
                    .getState()
                    .openPlugin(conversation, plugin.id, name, { threadId, itemId, mode });
                }}
              >
                <PanelRightOpenIcon />
              </Button>
            )}
            <Button
              variant="ghost-muted"
              size="icon-sm"
              title={expand}
              aria-label={expand}
              onClick={() => {
                if (!fullscreen) setInlineHeight(box.current?.offsetHeight ?? height);
                setFullscreen(!fullscreen);
              }}
            >
              {fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>
          </div>
        </div>
        <div className="min-h-0 px-3.5 pt-1 pb-3.5 @max-sm:px-2.5">
          <div style={{ height: fullscreen ? "min(65dvh, 100dvw, 610px)" : height }}>
            <Suspense fallback={null}>
              <PluginFrame
                environmentId={environmentId}
                name={name}
                input={{ id, surface: "chat", threadId, itemId }}
                revision={0}
                chart={chart ? { mode, snapshot } : undefined}
                onHeight={setHeight}
                fullscreen={fullscreen}
              />
            </Suspense>
          </div>
        </div>
      </div>
    </div>
  );
}
