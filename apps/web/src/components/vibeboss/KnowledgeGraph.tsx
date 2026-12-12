import {
  VIBE_BOSS_KNOWLEDGE_PAGE_SIZE,
  type EnvironmentId,
  type VibeBossKnowledgeDoc,
  type VibeBossKnowledgeListInput,
  type VibeBossKnowledgeState,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, FileTextIcon, FolderIcon, LibraryIcon } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";

import { observeResize } from "../../lib/observeResize";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { KnowledgePager, KnowledgePageStatus } from "./knowledge/KnowledgePageItems";
import { useKnowledgeDocuments, useKnowledgeOffset } from "./knowledge/useKnowledgeDocuments";
import { VibeBossSubPage } from "./VibeBossShared";

const MAX_COLUMNS = 4;
const MIN_COLUMN_WIDTH = 212;

type Scope =
  | { readonly view: "categories" }
  | { readonly view: "groups"; readonly category: string }
  | { readonly view: "documents"; readonly category: string | null; readonly group?: string };

interface GraphItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number;
  readonly doc?: VibeBossKnowledgeDoc;
  readonly scope?: Scope;
}

// All branches of the same size share a layout; the browser resolves fonts and cell widths.
const layouts = new Map<number, ReadonlyArray<{ start: number; end: number }>>();

function layoutGraph(count: number, columns: number) {
  const key = count * MAX_COLUMNS + columns;
  const saved = layouts.get(key);
  if (saved) return saved;
  const layout = Array.from({ length: columns }, (_, column) => ({
    start: Math.ceil((column * count) / columns),
    end: Math.ceil(((column + 1) * count) / columns),
  }));
  layouts.set(key, layout);
  return layout;
}

function GraphBranch(props: {
  readonly label: string;
  readonly items: ReadonlyArray<GraphItem>;
  readonly onSelect: (item: GraphItem) => void;
}) {
  const [capacity, setCapacity] = useState(1);
  const columns = Math.min(capacity, Math.ceil(props.items.length / 10));
  const layout = layoutGraph(props.items.length, columns);
  const measure = (node: HTMLDivElement) =>
    observeResize(node, ([entry]) => {
      if (entry)
        setCapacity(
          Math.max(
            1,
            Math.min(MAX_COLUMNS, Math.floor(entry.contentRect.width / MIN_COLUMN_WIDTH)),
          ),
        );
    });
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-4 py-6">
      <div ref={measure} className="mx-auto max-w-6xl">
        <motion.div
          initial={{ opacity: 0, y: 5 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16, ease: "easeOut" }}
          className="mx-auto"
          style={{ maxWidth: `${columns * 18}rem` }}
        >
          <div className="mx-auto flex h-9 w-fit max-w-full items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium">
            <LibraryIcon className="size-4 shrink-0 text-primary" />
            <Tooltip>
              <TooltipTrigger render={<span className="truncate" />}>{props.label}</TooltipTrigger>
              <TooltipPopup>{props.label}</TooltipPopup>
            </Tooltip>
          </div>
          <div aria-hidden className="mx-auto h-4 w-px bg-border" />
          <div
            className="grid"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {layout.map(({ start, end }, column) => (
              <div key={props.items[start]!.id} className="relative min-w-0 ps-5 pe-1">
                <div aria-hidden className="absolute inset-x-0 top-0 h-4">
                  <div className="absolute inset-y-0 start-2 border-s border-border" />
                  <div
                    className="absolute inset-x-0 top-0 border-t border-border"
                    style={{
                      insetInlineStart: column === 0 ? "0.5rem" : 0,
                      insetInlineEnd:
                        column !== columns - 1 ? 0 : columns === 1 ? "50%" : "calc(100% - 0.5rem)",
                    }}
                  />
                </div>
                <div className="pt-4">
                  {props.items.slice(start, end).map((item) => (
                    <div
                      key={item.id}
                      className="relative flex min-w-0 items-center py-1 before:absolute before:-start-3 before:top-0 before:bottom-0 before:w-px before:bg-border after:absolute after:-start-3 after:top-1/2 after:h-px after:w-3 after:bg-border last:before:bottom-1/2"
                    >
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              variant="outline"
                              size="sm"
                              className="w-full justify-start"
                              onClick={() => props.onSelect(item)}
                            />
                          }
                        >
                          {item.doc ? <FileTextIcon /> : <FolderIcon />}
                          <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                          {item.count !== undefined ? (
                            <span className="text-muted-foreground tabular-nums">{item.count}</span>
                          ) : null}
                        </TooltipTrigger>
                        <TooltipPopup>{item.doc?.path ?? item.label}</TooltipPopup>
                      </Tooltip>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </motion.div>
      </div>
    </div>
  );
}

function graphInput(scope: Scope, offset: number): VibeBossKnowledgeListInput | null {
  if (scope.view === "categories") return null;
  if (scope.view === "groups") return { view: "groups", category: scope.category, offset };
  return { category: scope.category, group: scope.group, offset };
}

function graphItems(
  scope: Scope,
  state: VibeBossKnowledgeState,
  page: ReturnType<typeof useKnowledgeDocuments>["data"],
  labels: { readonly unorganized: string; readonly noGroup: string },
): ReadonlyArray<GraphItem> {
  if (scope.view === "categories") {
    const unorganized =
      state.summary?.unorganized ?? state.docs.filter((doc) => !doc.organized).length;
    const categories =
      state.summary?.categories ??
      state.categories.map((name) => ({
        name,
        count: state.docs.filter((doc) => doc.organized && doc.category === name).length,
      }));
    const items: Array<GraphItem> = categories
      .filter(({ count }) => count > 0)
      .map(({ name, count }) => ({
        id: `category:${name}`,
        label: name,
        count,
        scope: { view: "groups", category: name },
      }));
    if (unorganized > 0) {
      items.push({
        id: "unorganized",
        label: labels.unorganized,
        count: unorganized,
        scope: { view: "documents", category: null },
      });
    }
    return items;
  }
  if (scope.view === "groups") {
    return (page?.groups ?? []).map(({ name, count }) => ({
      id: `group:${name}`,
      label: name || labels.noGroup,
      count,
      scope: { view: "documents", category: scope.category, group: name },
    }));
  }
  return (page?.docs ?? []).map((doc) => ({
    id: doc.path,
    label: doc.organized && doc.topic && doc.version ? `${doc.topic} · ${doc.version}` : doc.name,
    doc,
  }));
}

function KnowledgeGraph(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossKnowledgeState;
  readonly onOpen: (doc: VibeBossKnowledgeDoc) => void;
}) {
  const gt = useGT();
  const [scope, setScope] = useState<Scope>({ view: "categories" });
  const [offset, setOffset] = useKnowledgeOffset(props.state);
  const page = useKnowledgeDocuments(props.environmentId, props.state, graphInput(scope, offset));
  const unorganized = gt`Unorganized`;
  const noGroup = gt`Ungrouped`;
  const items = graphItems(scope, props.state, page.data, { unorganized, noGroup });
  const root =
    scope.view === "categories"
      ? gt`Knowledge`
      : scope.view === "documents" && scope.group !== undefined
        ? scope.group || noGroup
        : (scope.category ?? unorganized);
  const total = scope.view === "categories" ? items.length : (page.data?.total ?? 0);
  const currentOffset =
    scope.view === "categories"
      ? Math.min(
          offset,
          Math.max(0, Math.ceil(total / VIBE_BOSS_KNOWLEDGE_PAGE_SIZE) - 1) *
            VIBE_BOSS_KNOWLEDGE_PAGE_SIZE,
        )
      : (page.data?.offset ?? 0);
  const visible =
    scope.view === "categories"
      ? items.slice(currentOffset, currentOffset + VIBE_BOSS_KNOWLEDGE_PAGE_SIZE)
      : items;
  const status = page.data?.scanStatus ?? props.state.scanStatus;
  const changeScope = (next: Scope) => {
    setScope(next);
    setOffset(0);
  };
  const parent: Scope =
    scope.view === "documents" && scope.category !== null
      ? { view: "groups", category: scope.category }
      : { view: "categories" };
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-4 pt-3">
        {scope.view !== "categories" ? (
          <Button variant="ghost" size="sm" onClick={() => changeScope(parent)}>
            <ArrowLeftIcon />
            {parent.view === "groups" ? parent.category : gt`Knowledge`}
          </Button>
        ) : null}
        <KnowledgePageStatus status={status} pending={page.isPending} error={page.error} />
        <span className="flex-1" />
        <KnowledgePager offset={currentOffset} total={total} onChange={setOffset} />
      </div>
      {visible.length > 0 ? (
        <GraphBranch
          key={JSON.stringify([
            props.environmentId,
            props.state.config.folder,
            scope,
            currentOffset,
          ])}
          label={root}
          items={visible}
          onSelect={(item) => {
            if (item.doc) props.onOpen(item.doc);
            else if (item.scope) changeScope(item.scope);
          }}
        />
      ) : !page.isPending && !page.error && (status === undefined || status === "complete") ? (
        <p className="px-4 py-6 text-center text-muted-foreground text-sm">
          <T>No matching files.</T>
        </p>
      ) : null}
    </>
  );
}

export function KnowledgeGraphPage(props: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossKnowledgeState;
  readonly onOpen: (doc: VibeBossKnowledgeDoc) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <VibeBossSubPage open={props.open} title={gt`Knowledge graph`} onClose={props.onClose}>
      <KnowledgeGraph
        environmentId={props.environmentId}
        state={props.state}
        onOpen={props.onOpen}
      />
    </VibeBossSubPage>
  );
}
