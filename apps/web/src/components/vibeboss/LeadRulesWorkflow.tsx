import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, VibeBossConfig } from "@t3tools/contracts";
import type { WorkflowGraph } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  CrownIcon,
  Maximize2Icon,
  MinusIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
  ShieldCheckIcon,
  PaletteIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { AsideField, VibeBossAside, providerName, useEnabledProviders } from "./VibeBossShared";

type Graph = typeof WorkflowGraph.Type;
type GraphNode = Graph["nodes"][number];
type NodeKind = GraphNode["kind"];

const POLL_MS = 2000;
const RETRY_POLL_MS = 60_000;
const NODE_H = 52;
const ROW_H = 72;
const PAD = 16;

/** The card keeps nodes narrow; full screen widens them so titles fit. */
const COMPACT = { nodeW: 160, colW: 196, laneW: 80 };
const LARGE = { nodeW: 232, colW: 276, laneW: 112 };
type Size = typeof COMPACT;

const KIND_ICON: Record<NodeKind, LucideIcon> = {
  user: UserRoundIcon,
  lead: CrownIcon,
  member: BotIcon,
  gate: ShieldCheckIcon,
  memory: PaletteIcon,
};

function useRulesWorkflow(environmentId: EnvironmentId) {
  return useEnvironmentQuery(vibeBossEnvironment.rulesWorkflow({ environmentId, input: {} }));
}

interface Placed {
  readonly node: GraphNode;
  readonly x: number;
  readonly y: number;
}

interface Lane {
  readonly id: string;
  readonly title: string;
  readonly y: number;
  readonly height: number;
}

/** Columns follow the longest path from a start; edges that loop back keep their place. */
function layoutWorkflow(graph: Graph, size: Size) {
  const ids = graph.nodes.map((node) => node.id);
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const edge of graph.edges) out.get(edge.from)?.push(edge.to);
  const state = new Map<string, 1 | 2>();
  const back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const to of out.get(id) ?? []) {
      if (state.get(to) === 1) back.add(`${id}>${to}`);
      else if (!state.has(to)) visit(to);
    }
    state.set(id, 2);
  };
  for (const id of ids) if (!state.has(id)) visit(id);

  const depth = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    for (const edge of graph.edges) {
      if (back.has(`${edge.from}>${edge.to}`) || !depth.has(edge.to)) continue;
      const next = (depth.get(edge.from) ?? 0) + 1;
      if (next > (depth.get(edge.to) ?? 0)) depth.set(edge.to, next);
    }
  }

  const known = new Set(graph.lanes.map((lane) => lane.id));
  const laneOf = (node: GraphNode) => (node.lane && known.has(node.lane) ? node.lane : "");
  const laneDefs = [
    ...(graph.nodes.some((node) => laneOf(node) === "") ? [{ id: "", title: "" }] : []),
    ...graph.lanes,
  ];
  const placed: Placed[] = [];
  const lanes: Lane[] = [];
  let y = 0;
  for (const lane of laneDefs) {
    const slots = new Map<number, number>();
    const members = graph.nodes.filter((node) => laneOf(node) === lane.id);
    if (members.length === 0) continue;
    for (const node of members) {
      const column = depth.get(node.id) ?? 0;
      const slot = slots.get(column) ?? 0;
      slots.set(column, slot + 1);
      placed.push({
        node,
        x: size.laneW + PAD + column * size.colW,
        y: y + PAD + slot * ROW_H,
      });
    }
    const height = Math.max(...slots.values()) * ROW_H + PAD * 2 - (ROW_H - NODE_H);
    lanes.push({ id: lane.id, title: lane.title, y, height });
    y += height;
  }
  const columns = Math.max(0, ...depth.values()) + 1;
  return {
    placed,
    lanes,
    back,
    width: size.laneW + PAD * 2 + (columns - 1) * size.colW + size.nodeW,
    height: y,
  };
}

/** The server adds the taste memory node and its edge without words, so the app names them. */
function useGraphWords() {
  const gt = useGT();
  return {
    title: (node: GraphNode) => (node.kind === "memory" ? gt`Pitfall memory` : node.title),
    edgeLabel: (edge: Graph["edges"][number], from: GraphNode) =>
      from.kind === "memory" ? gt`In chats and delegations` : edge.label,
  };
}

/** The path, and the point on it where the edge's label sits. */
function edgeGeometry(from: Placed, to: Placed, looping: boolean, size: Size) {
  const y1 = from.y + NODE_H / 2;
  const y2 = to.y + NODE_H / 2;
  if (looping) {
    const x1 = from.x + size.nodeW / 2;
    const x2 = to.x + size.nodeW / 2;
    const bottom = Math.max(from.y, to.y) + NODE_H + 14;
    return {
      d: `M ${x1} ${from.y + NODE_H} L ${x1} ${bottom} L ${x2} ${bottom} L ${x2} ${to.y + NODE_H}`,
      label: { x: (x1 + x2) / 2, y: bottom },
    };
  }
  const x1 = from.x + size.nodeW;
  const x2 = to.x;
  if (Math.abs(y1 - y2) < 1) {
    return { d: `M ${x1} ${y1} L ${x2} ${y2}`, label: { x: (x1 + x2) / 2, y: y1 } };
  }
  const mx = Math.round(x2 - (size.colW - size.nodeW) / 2);
  const r = Math.min(8, Math.abs(y2 - y1) / 2);
  const dy = y2 > y1 ? 1 : -1;
  return {
    d: `M ${x1} ${y1} L ${mx - r} ${y1} Q ${mx} ${y1} ${mx} ${y1 + dy * r} L ${mx} ${y2 - dy * r} Q ${mx} ${y2} ${mx + r} ${y2} L ${x2} ${y2}`,
    label: { x: mx, y: (y1 + y2) / 2 },
  };
}

/** Shrinks the chart to the card's width only while node titles stay about 12px; then it scrolls. */
const MIN_SCALE = 0.85;

function WorkflowDiagram(props: {
  readonly graph: Graph;
  readonly subtitle: (node: GraphNode) => string | null;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly size: Size;
  /** A fixed zoom; without it the chart shrinks to the card's width. */
  readonly zoom?: number;
}) {
  const words = useGraphWords();
  const { size } = props;
  const { placed, lanes, back, width, height } = layoutWorkflow(props.graph, size);
  const byId = new Map(placed.map((item) => [item.node.id, item]));
  const selected = props.selectedId;
  const frameRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the chart scales to whatever width the card has, which changes when the side panel opens
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    return observeResize(element, (entries) => {
      const rect = entries.at(-1)?.contentRect;
      if (rect) setAvailable(rect.width);
    });
  }, []);
  const scale =
    props.zoom ?? (available === null ? 1 : Math.max(MIN_SCALE, Math.min(1, available / width)));
  const lead = placed.find((item) => item.node.kind === "lead") ?? null;
  const leadLeft = lead === null ? null : lead.x * scale;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a chart wider than the card opens scrolled to the lead, the node the rest hangs off
  useEffect(() => {
    const element = frameRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    );
    if (!element || leadLeft === null) return;
    const leadRight = leadLeft + size.nodeW * scale;
    const visible =
      leadLeft >= element.scrollLeft && leadRight <= element.scrollLeft + element.clientWidth;
    if (!visible) element.scrollLeft = Math.max(0, leadLeft - PAD * 2);
  }, [leadLeft, scale, size.nodeW]);
  const edges = props.graph.edges.flatMap((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) return [];
    const looping = back.has(`${edge.from}>${edge.to}`);
    return [{ edge, from, looping, ...edgeGeometry(from, to, looping, size) }];
  });
  const chart = (
    <div className="pb-2" style={{ width: width * scale, height: height * scale + 8 }}>
      <div
        className="relative origin-top-left"
        style={{ width, height, transform: scale === 1 ? undefined : `scale(${scale})` }}
      >
        {lanes.map((lane, i) => (
          <div
            key={lane.id || "default"}
            className={cn("absolute inset-x-0 flex", i > 0 && "border-t border-dashed")}
            style={{ top: lane.y, height: lane.height }}
          >
            <div
              className="flex items-center px-3 text-muted-foreground text-xs"
              style={{ width: size.laneW }}
            >
              <span className="line-clamp-3">{lane.title}</span>
            </div>
          </div>
        ))}
        <svg aria-hidden className="absolute inset-0" width={width} height={height}>
          <defs>
            <marker id="wf-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M 0 0.5 L 5 3 L 0 5.5 z" className="fill-muted-foreground/60" />
            </marker>
            <marker
              id="wf-arrow-active"
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0.5 L 5 3 L 0 5.5 z" className="fill-primary" />
            </marker>
          </defs>
          {edges.map(({ edge, from, looping, d }) => {
            const active = selected !== null && (edge.from === selected || edge.to === selected);
            return (
              <path
                key={`${edge.from}>${edge.to}`}
                d={d}
                fill="none"
                strokeWidth={1.25}
                strokeDasharray={looping || from.node.kind === "memory" ? "4 3" : undefined}
                markerEnd={`url(#${active ? "wf-arrow-active" : "wf-arrow"})`}
                className={active ? "stroke-primary" : "stroke-muted-foreground/50"}
              />
            );
          })}
        </svg>
        {edges.map(({ edge, from, label }) =>
          words.edgeLabel(edge, from.node) ? (
            <span
              key={`${edge.from}>${edge.to}:label`}
              className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-background px-1 text-muted-foreground text-xs"
              style={{ left: label.x, top: label.y }}
            >
              {words.edgeLabel(edge, from.node)}
            </span>
          ) : null,
        )}
        {placed.map(({ node, x, y }) => {
          const Icon = KIND_ICON[node.kind];
          const subtitle = props.subtitle(node);
          return (
            <button
              key={node.id}
              type="button"
              onClick={() => props.onSelect(node.id)}
              className={cn(
                "absolute flex cursor-pointer items-center gap-2 rounded-lg border bg-card px-2.5 text-left shadow-xs/5 hover:border-primary/60",
                node.kind === "memory" && "border-dashed",
                selected === node.id && "border-primary ring-2 ring-primary/20",
              )}
              style={{ left: x, top: y, width: size.nodeW, height: NODE_H }}
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-sm">{words.title(node)}</span>
                {subtitle ? (
                  <span className="block truncate text-muted-foreground text-xs">{subtitle}</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
  // With a fixed zoom the chart sits in a box that scrolls both ways, so it brings no scroller.
  return (
    <div ref={frameRef}>
      {props.zoom === undefined ? (
        <ScrollArea scrollFade className="h-auto">
          {chart}
        </ScrollArea>
      ) : (
        chart
      )}
    </div>
  );
}

/** The agent's full name under a lead or member node, the entry count under taste memory. */
function useNodeSubtitle(
  environmentId: EnvironmentId,
  config: VibeBossConfig,
  graph: Graph | null,
): (node: GraphNode) => string | null {
  const gt = useGT();
  const providers = useEnabledProviders();
  const hasMemory = graph?.nodes.some((node) => node.kind === "memory") === true;
  const taste = useEnvironmentQuery(
    hasMemory ? vibeBossEnvironment.tasteList({ environmentId, input: {} }) : null,
  );
  const agentName = (instanceId: string | undefined) => {
    const provider = providers.find((item) => item.instanceId === instanceId);
    if (!provider) return null;
    return (
      provider.displayName ??
      (provider.driver === "antigravity" ? "Antigravity" : providerName(provider))
    );
  };
  const count = taste.data?.entries.length ?? null;
  return (node) =>
    node.kind === "lead"
      ? agentName(config.lead.providerInstanceId)
      : node.kind === "member"
        ? agentName(
            config.members.find((member) => member.id === node.memberId)?.providerInstanceId,
          )
        : node.kind === "memory" && count !== null
          ? gt`${{ count }} in total`
          : null;
}

/** The lead rules drawn as a read-only swimlane chart; redrawn a few minutes after the last save. */
export function LeadRulesWorkflow(props: {
  readonly environmentId: EnvironmentId;
  readonly config: VibeBossConfig;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}) {
  const workflow = useRulesWorkflow(props.environmentId);
  const redraw = useAtomCommand(vibeBossEnvironment.rulesWorkflowRedraw);
  const canRedraw = useAtomValue(
    vibeBossEnvironment.rulesWorkflowRedraw.permissionAtom(props.environmentId),
  );
  const [requesting, setRequesting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const gt = useGT();
  const data = workflow.data;
  const generating = data?.generating === true;
  const scheduled = data?.scheduled === true;
  const subtitle = useNodeSubtitle(props.environmentId, props.config, data?.graph ?? null);
  // Fast while drawing; slowly while a draw waits, the chart is out of date or the last read
  // failed, so a draw that starts later or is retried still shows up.
  const pollMs = generating
    ? POLL_MS
    : scheduled || data?.stale === true || data?.failed === true || workflow.error !== null
      ? RETRY_POLL_MS
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server for the chart it draws in the background
  useEffect(() => {
    if (pollMs === null) return;
    const timer = setInterval(workflow.refresh, pollMs);
    return () => clearInterval(timer);
  }, [pollMs, workflow.refresh]);

  const drawNow = async () => {
    setRequesting(true);
    await redraw({ environmentId: props.environmentId, input: {} });
    setRequesting(false);
    workflow.refresh();
  };
  const drawButton =
    !generating && props.config.leadRules.trim() !== "" ? (
      <Button
        size="xs"
        variant="outline"
        disabled={!canRedraw || requesting}
        onClick={() => void drawNow()}
      >
        <T>Draw now</T>
      </Button>
    ) : null;

  if (data === null) {
    return workflow.error ? (
      <p className="p-4 text-destructive text-sm">{workflow.error}</p>
    ) : (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  }
  if (data.graph === null) {
    return (
      <div className="flex flex-col items-center gap-2 p-10 text-muted-foreground text-sm">
        {generating ? (
          <>
            <Spinner />
            <T>Drawing the workflow from your lead rules…</T>
          </>
        ) : data.failed ? (
          <T>Couldn't draw the workflow.</T>
        ) : scheduled ? (
          <T>Drawn a few minutes after you stop editing.</T>
        ) : (
          <T>Save the lead rules and the workflow is drawn from them.</T>
        )}
        {drawButton}
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      {generating || data.stale || data.failed ? (
        <div className="flex items-center gap-2 border-b px-4 py-2 text-muted-foreground text-xs">
          {generating ? <Spinner className="size-3" /> : null}
          <span className="min-w-0 flex-1">
            {generating ? (
              <T>Redrawing from the rules you saved.</T>
            ) : data.failed ? (
              <T>Couldn't redraw the workflow. Showing the last chart.</T>
            ) : scheduled ? (
              <T>Rules changed. Redrawn a few minutes after you stop editing.</T>
            ) : (
              <T>Drawn from an earlier version of the rules.</T>
            )}
          </span>
          {drawButton}
        </div>
      ) : null}
      <div className="relative p-3">
        <WorkflowDiagram
          graph={data.graph}
          subtitle={subtitle}
          selectedId={props.selectedId}
          onSelect={props.onSelect}
          size={COMPACT}
        />
        <div className="absolute end-4 top-4 flex gap-1">
          {!generating && !data.stale && !data.failed ? (
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={gt`Redraw`}
                  size="icon-xs"
                  variant="outline"
                  disabled={!canRedraw || requesting}
                  onClick={() => void drawNow()}
                />
              }
              label={<T>Redraw from the saved rules</T>}
              side="left"
            >
              <RefreshCwIcon className="size-3.5" />
            </SharedTooltipTrigger>
          ) : null}
          <SharedTooltipTrigger
            render={
              <Button
                aria-label={gt`Open full screen`}
                size="icon-xs"
                variant="outline"
                onClick={() => setExpanded(true)}
              />
            }
            label={<T>Open full screen</T>}
            side="left"
          >
            <Maximize2Icon className="size-3.5" />
          </SharedTooltipTrigger>
        </div>
      </div>
      {expanded ? (
        <WorkflowDialog
          graph={data.graph}
          subtitle={subtitle}
          selectedId={props.selectedId}
          onSelect={(id) => {
            setExpanded(false);
            props.onSelect(id);
          }}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </div>
  );
}

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 1.5;
const ZOOM_STEP = 0.1;
const ZOOM_READABLE = 0.8;
const zoomStep = (value: number) =>
  Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value)) * 10) / 10;

/** The whole chart with wide nodes; picking a node closes it and shows that node's rule. */
function WorkflowDialog(props: {
  readonly graph: Graph;
  readonly subtitle: (node: GraphNode) => string | null;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const { width, height } = layoutWorkflow(props.graph, LARGE);
  // Fits the window when the chart is small enough to stay readable; a wide one opens at a
  // readable size, and zooming out shows all of it.
  const [zoom, setZoom] = useState(() =>
    zoomStep(
      Math.max(
        ZOOM_READABLE,
        Math.floor(
          Math.min(
            1,
            (window.innerWidth * 0.96 - 2 * PAD - 2) / width,
            (window.innerHeight - 140 - 2 * PAD) / (height + 8),
          ) * 10,
        ) / 10,
      ),
    ),
  );
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1"
        initialFocus={closeButtonRef}
      >
        <DialogTitle className="sr-only">{gt`Workflow`}</DialogTitle>
        <div className="relative" style={{ width: `min(96vw, ${width * zoom + 2 * PAD + 2}px)` }}>
          <Button
            ref={closeButtonRef}
            aria-label={gt`Close`}
            size="icon-xs"
            variant="media-close"
            className="absolute right-0 -top-10 z-20"
            onClick={props.onClose}
          >
            <XIcon />
          </Button>
          <div className="max-h-[calc(100vh-140px)] overflow-auto overscroll-contain rounded-lg bg-background p-4 shadow-2xl ring-1 ring-border/70">
            <WorkflowDiagram
              graph={props.graph}
              subtitle={props.subtitle}
              selectedId={props.selectedId}
              onSelect={props.onSelect}
              size={LARGE}
              zoom={zoom}
            />
          </div>
          <div className="mt-2 flex items-center justify-center gap-1">
            <Button
              aria-label={gt`Zoom out`}
              size="icon-sm"
              variant="overlay"
              disabled={zoom <= ZOOM_MIN}
              onClick={() => setZoom((value) => zoomStep(value - ZOOM_STEP))}
            >
              <MinusIcon />
            </Button>
            <Button
              aria-label={gt`Reset zoom`}
              size="sm"
              variant="overlay"
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </Button>
            <Button
              aria-label={gt`Zoom in`}
              size="icon-sm"
              variant="overlay"
              disabled={zoom >= ZOOM_MAX}
              onClick={() => setZoom((value) => zoomStep(value + ZOOM_STEP))}
            >
              <PlusIcon />
            </Button>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

export function WorkflowNodeAside(props: {
  readonly environmentId: EnvironmentId;
  readonly nodeId: string;
  readonly onClose: () => void;
  readonly onEditRules: () => void;
}) {
  const gt = useGT();
  const words = useGraphWords();
  const workflow = useRulesWorkflow(props.environmentId);
  const found = workflow.data?.graph?.nodes.find((item) => item.id === props.nodeId);
  const foundLane = workflow.data?.graph?.lanes.find((item) => item.id === found?.lane);
  // A redrawn chart may drop the node; its details stay until closed, so the panel never empties.
  const [kept, setKept] = useState({ node: found, lane: foundLane });
  if (found && (found !== kept.node || foundLane !== kept.lane)) {
    setKept({ node: found, lane: foundLane });
  }
  const node = found ?? kept.node;
  const lane = found ? foundLane : kept.lane;
  if (!node) return null;
  return (
    <VibeBossAside
      title={words.title(node)}
      onClose={props.onClose}
      footer={
        <Button size="sm" variant="outline" onClick={props.onEditRules}>
          <T>Edit rules</T>
        </Button>
      }
    >
      {lane ? <p className="text-muted-foreground text-sm">{lane.title}</p> : null}
      <AsideField label={gt`Rule`}>
        <p className="whitespace-pre-wrap text-sm leading-6">{node.note ?? words.title(node)}</p>
      </AsideField>
    </VibeBossAside>
  );
}
