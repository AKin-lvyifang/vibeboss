import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  VibeBossKnowledgeCloudLibrary,
  VibeBossKnowledgeDoc,
  VibeBossKnowledgeLogEntry,
  VibeBossKnowledgeState,
  VibeBossReviewModel,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ChevronDownIcon,
  CloudIcon,
  FolderOpenIcon,
  HardDriveIcon,
  LibraryIcon,
  PlusIcon,
  RefreshCwIcon,
  WaypointsIcon,
} from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState } from "react";

import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { vibeBossEnvironment } from "../../state/vibeboss";
import {
  bumpKnowledgeRecords,
  setKnowledgePage,
  useKnowledgePageStore,
} from "../../vibebossKnowledgeStore";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Group, GroupSeparator } from "../ui/group";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { type CloudPage, KnowledgeCloudPages, KnowledgeCloudTab } from "./KnowledgeCloud";
import { KnowledgeGraphPage } from "./KnowledgeGraph";
import { KnowledgeList } from "./KnowledgeList";
import { KnowledgeOverview } from "./KnowledgeOverview";
import { KnowledgePager, KnowledgePageStatus } from "./knowledge/KnowledgePageItems";
import {
  KnowledgeUpdateSheet,
  KnowledgeUpdatesTable,
  useKnowledgeOverview,
  useRefreshOnKnowledgeUpdates,
  useOrganizeKnowledgeNow,
} from "./knowledge/KnowledgeUpdates";
import { useKnowledgeDocuments, useKnowledgeOffset } from "./knowledge/useKnowledgeDocuments";
import { ReviewModelFields } from "./ReviewModelFields";
import { useKnowledgeConversation } from "./useKnowledgeConversation";
import { VibeBossPage } from "./VibeBossShared";

const ALL = "\0all";
const UNORGANIZED = "\0unorganized";

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function OrganizeLog(props: {
  readonly log: ReadonlyArray<VibeBossKnowledgeLogEntry>;
  readonly disabled: boolean;
  readonly onUndo: (entry: VibeBossKnowledgeLogEntry) => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (props.log.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-1 text-muted-foreground text-xs">
        <T>Organizer history</T>
      </h2>
      <div className="overflow-hidden rounded-xl border">
        {props.log.slice(0, 8).map((entry) => (
          <div
            key={entry.id}
            className="flex items-start gap-3 border-b px-4 py-2.5 last:border-b-0"
          >
            <span className="w-36 shrink-0 pt-0.5 text-muted-foreground text-xs tabular-nums">
              {formatDateTimeTimestamp(entry.at, timestampFormat)}
            </span>
            <ul className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
              {entry.moves.map((move) => (
                <li key={move.to} className="truncate">
                  <span className="text-muted-foreground">{fileName(move.from)} → </span>
                  {move.to}
                </li>
              ))}
            </ul>
            {entry.undone ? (
              <span className="pt-0.5 text-muted-foreground text-xs">
                <T>Undone</T>
              </span>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={props.disabled}
                aria-label={gt`Undo this organizer run`}
                onClick={() => props.onUndo(entry)}
              >
                <T>Undo</T>
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function OrganizeButton(props: {
  readonly environmentId: EnvironmentId;
  readonly model: VibeBossReviewModel | undefined;
  readonly organizing: boolean;
  readonly disabled: boolean;
  readonly onOrganize: () => void;
  readonly onModelChange: (model: VibeBossReviewModel) => void;
}) {
  const gt = useGT();
  return (
    <Group>
      <Button size="sm" variant="outline" disabled={props.disabled} onClick={props.onOrganize}>
        {props.organizing ? <T>Organizing…</T> : <T>Organize</T>}
      </Button>
      <GroupSeparator />
      <Popover>
        <PopoverTrigger
          render={<Button size="icon-sm" variant="outline" aria-label={gt`Organizer model`} />}
        >
          <ChevronDownIcon />
        </PopoverTrigger>
        <PopoverPopup align="end" className="w-72">
          <div className="flex flex-col gap-2">
            <PopoverTitle>
              <T>Organizer model</T>
            </PopoverTitle>
            <ReviewModelFields
              environmentId={props.environmentId}
              value={props.model}
              onChange={props.onModelChange}
            />
          </div>
        </PopoverPopup>
      </Popover>
    </Group>
  );
}

/** Shown until a folder is set. Any folder works; the default is created on first use. */
function KnowledgeSetup(props: {
  readonly defaultFolder: string;
  readonly onPick: (folder: string) => void;
}) {
  const gt = useGT();
  const [typed, setTyped] = useState("");
  const pickFolder = async () => {
    const picked = await readLocalApi()?.dialogs.pickFolder();
    if (picked) props.onPick(picked);
  };
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LibraryIcon />
        </EmptyMedia>
        <EmptyTitle>
          <T>No knowledge base</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            The default location is <Var>{props.defaultFolder}</Var>.
          </T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button onClick={() => props.onPick(props.defaultFolder)}>
            <T>Use default location</T>
          </Button>
          {isElectron ? (
            <Button variant="outline" onClick={() => void pickFolder()}>
              <T>Choose folder</T>
            </Button>
          ) : null}
        </div>
        {isElectron ? null : (
          <form
            className="flex w-full max-w-md items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (typed.trim() !== "") props.onPick(typed.trim());
            }}
          >
            <Input
              value={typed}
              aria-label={gt`Folder path`}
              placeholder={props.defaultFolder}
              onChange={(event) => setTyped(event.target.value)}
            />
            <Button type="submit" variant="outline" disabled={typed.trim() === ""}>
              <T>Use this folder</T>
            </Button>
          </form>
        )}
      </EmptyContent>
    </Empty>
  );
}

function KnowledgeBody(props: {
  readonly environmentId: EnvironmentId;
  readonly state: VibeBossKnowledgeState;
  readonly folder: string;
  readonly notice: string | null;
  readonly organizing: boolean;
  readonly canUndo: boolean;
  readonly onUndo: (entry: VibeBossKnowledgeLogEntry) => void;
  readonly onOpenDoc: (doc: VibeBossKnowledgeDoc) => void;
  readonly onOpenGraph: () => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState(ALL);
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useKnowledgeOffset(props.state);
  const query = useDeferredValue(search.trim());
  const { docs, categories, summary } = props.state;
  const allCount = summary?.total ?? docs.length;
  const unorganized = summary?.unorganized ?? docs.filter((doc) => !doc.organized).length;
  const categoryCounts = new Map(summary?.categories.map(({ name, count }) => [name, count]));
  const page = useKnowledgeDocuments(props.environmentId, props.state, {
    query,
    offset,
    ...(filter === ALL ? {} : { category: filter === UNORGANIZED ? null : filter }),
  });
  const scanStatus = page.data?.scanStatus ?? props.state.scanStatus;
  const [view, setView] = useState<"docs" | "updates">("docs");
  const overview = useKnowledgeOverview(props.environmentId);
  const organizeNow = useOrganizeKnowledgeNow(props.environmentId);
  const [openUpdate, setOpenUpdate] = useState<string | null>(null);
  const organizingNow = organizeNow.busy || overview.data?.running === true;
  const runOrganizeNow = async () => {
    if (await organizeNow.run()) setView("updates");
  };
  const viewBar = (
    <div className="flex flex-wrap items-center gap-3">
      <ToggleGroup
        value={[view]}
        onValueChange={(value) => {
          const next = value[0] as "docs" | "updates" | undefined;
          if (next) setView(next);
        }}
      >
        <ToggleGroupItem value="docs">
          <T>Documents</T>
        </ToggleGroupItem>
        <ToggleGroupItem value="updates">
          <T>Update records</T>
          <span className="text-muted-foreground">{overview.data?.totals.updates ?? ""}</span>
        </ToggleGroupItem>
      </ToggleGroup>
      <span className="flex-1" />
      {overview.data ? (
        <span className="text-muted-foreground text-sm tabular-nums">
          {gt`${{ count: overview.data.pendingCount }} to organize`}
        </span>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={!organizeNow.allowed || organizingNow || overview.data?.enabled === false}
        onClick={() => void runOrganizeNow()}
      >
        {organizingNow ? <Spinner /> : null}
        <T>Organize now</T>
      </Button>
    </div>
  );
  if (view === "updates") {
    return (
      <>
        {viewBar}
        <KnowledgeUpdatesTable
          environmentId={props.environmentId}
          onOpen={(update) => setOpenUpdate(update.id)}
        />
        <KnowledgeUpdateSheet
          environmentId={props.environmentId}
          target={openUpdate === null ? null : { updateId: openUpdate }}
          onClose={() => setOpenUpdate(null)}
        />
      </>
    );
  }
  return (
    <>
      {viewBar}
      {allCount > 0 ? (
        <KnowledgeOverview
          docs={docs}
          summary={summary}
          {...(overview.data ? { topics: overview.data.totals.topics } : {})}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <ToggleGroup
          className="max-w-full flex-wrap"
          value={[filter]}
          onValueChange={(value) => {
            const next = value[0] as string | undefined;
            if (next) {
              setFilter(next);
              setOffset(0);
            }
          }}
        >
          <ToggleGroupItem value={ALL}>
            <T>All</T>
            <span className="text-muted-foreground">{allCount}</span>
          </ToggleGroupItem>
          {categories.map((category) => (
            <ToggleGroupItem key={category} value={category}>
              {category}
              <span className="text-muted-foreground">
                {categoryCounts.get(category) ??
                  docs.filter((doc) => doc.category === category).length}
              </span>
            </ToggleGroupItem>
          ))}
          {unorganized > 0 ? (
            <ToggleGroupItem value={UNORGANIZED}>
              <T>Unorganized</T>
              <span className="text-muted-foreground">{unorganized}</span>
            </ToggleGroupItem>
          ) : null}
        </ToggleGroup>
        <span className="flex-1" />
        <Button size="sm" variant="outline" onClick={props.onOpenGraph}>
          <WaypointsIcon />
          <T>Knowledge graph</T>
        </Button>
        <div className="w-56 max-w-full">
          <Input
            size="sm"
            type="search"
            value={search}
            aria-label={gt`Search knowledge`}
            placeholder={gt`Search`}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
            }}
          />
        </div>
      </div>
      {props.organizing ? (
        <p className="flex items-center gap-2 text-muted-foreground text-sm">
          <Spinner />
          <T>Naming and filing new files…</T>
        </p>
      ) : props.notice !== null ? (
        <p className="text-sm text-warning-foreground">{props.notice}</p>
      ) : null}
      <KnowledgePageStatus status={scanStatus} error={page.error} pending={page.isPending} />
      {page.data && page.data.docs.length > 0 ? (
        <>
          <KnowledgePager total={page.data.total} offset={page.data.offset} onChange={setOffset} />
          <KnowledgeList
            key={JSON.stringify([filter, query, page.data.offset])}
            docs={page.data.docs}
            onOpen={props.onOpenDoc}
          />
        </>
      ) : page.data && scanStatus === "complete" && !page.isPending && page.error === null ? (
        <p className="rounded-xl border px-4 py-6 text-center text-muted-foreground text-sm">
          {allCount === 0 ? (
            <T>Put files in the folder. VibeBoss names and files them.</T>
          ) : (
            <T>No matching files.</T>
          )}
        </p>
      ) : null}
      {filter === ALL && query === "" ? (
        <OrganizeLog
          log={props.state.log}
          disabled={!props.canUndo || props.organizing}
          onUndo={props.onUndo}
        />
      ) : null}
    </>
  );
}

export function KnowledgePage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const { data, error, isPending, refresh } = useEnvironmentQuery(
    environmentId === null
      ? null
      : vibeBossEnvironment.knowledge({ environmentId, input: { paged: true } }),
  );
  const saveConfig = useAtomCommand(vibeBossEnvironment.saveKnowledgeConfig);
  const canOrganize = useAtomValue(
    vibeBossEnvironment.organizeKnowledge.permissionAtom(environmentId),
  );
  const canUndo = useAtomValue(vibeBossEnvironment.undoKnowledge.permissionAtom(environmentId));
  const organize = useAtomCommand(vibeBossEnvironment.organizeKnowledge);
  const undo = useAtomCommand(vibeBossEnvironment.undoKnowledge);
  const prepareFeishuSync = useAtomCommand(vibeBossEnvironment.prepareKnowledgeFeishuSync);
  const prepareCatalog = useAtomCommand(vibeBossEnvironment.prepareKnowledgeCloudCatalog);
  const saveCloud = useAtomCommand(vibeBossEnvironment.saveKnowledgeCloud);
  const startConversation = useKnowledgeConversation(environmentId);
  const cloud = useEnvironmentQuery(
    environmentId === null
      ? null
      : vibeBossEnvironment.knowledgeCloud({ environmentId, input: {} }),
  );
  const [tab, setTab] = useState<"local" | "cloud">("local");
  const [cloudPage, setCloudPage] = useState<CloudPage>(null);
  const reveal = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const organizing = useKnowledgePageStore((state) => state.organizing);
  const notice = useKnowledgePageStore((state) => state.notice);
  const folder = data?.config.folder ?? null;
  const unorganized = (data?.docs ?? []).filter((doc) => !doc.organized);
  const automatic =
    data?.scanStatus && data.scanStatus !== "complete"
      ? ""
      : (data?.summary?.automaticKey ??
        unorganized
          .filter((doc) => !doc.held)
          .map((doc) => doc.path)
          .join("\n"));
  const automaticKey = automatic === "" ? "" : JSON.stringify([environmentId, folder, automatic]);

  const retryAfter = data?.summary?.splitRetryAfterMs;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh when the server retry delay elapses and cancel the timer on navigation
  useEffect(() => {
    if (retryAfter === undefined) return;
    const timer = setTimeout(refresh, retryAfter);
    return () => clearTimeout(timer);
  }, [retryAfter, refresh]);

  const runOrganize = async (includeHeld: boolean) => {
    if (environmentId === null || !canOrganize || useKnowledgePageStore.getState().organizing)
      return;
    setKnowledgePage({ organizing: true, notice: null });
    const result = await organize({ environmentId, input: { includeHeld, paged: true } });
    setKnowledgePage({
      organizing: false,
      notice: result._tag === "Success" ? result.value.modelError : null,
    });
    refresh();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- files that appeared in the folder start the organizer once
  useEffect(() => {
    const current = useKnowledgePageStore.getState();
    if (
      !canOrganize ||
      automaticKey === "" ||
      current.organizing ||
      current.attempted === automaticKey
    )
      return;
    setKnowledgePage({ attempted: automaticKey });
    void runOrganize(false);
  });

  const setFolder = async (next: string) => {
    if (environmentId === null || !data) return;
    await saveConfig({
      environmentId,
      input: { config: { ...data.config, folder: next }, paged: true },
    });
    refresh();
  };

  const setModel = async (organizerModel: VibeBossReviewModel) => {
    if (environmentId === null || !data) return;
    await saveConfig({
      environmentId,
      input: { config: { ...data.config, organizerModel }, paged: true },
    });
    refresh();
  };

  const [graphOpen, setGraphOpen] = useState(false);
  const [topicDoc, setTopicDoc] = useState<VibeBossKnowledgeDoc | null>(null);
  useRefreshOnKnowledgeUpdates(refresh);
  const seenState = useRef(data);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a fresh index can change which topics are visible in the overview
  useEffect(() => {
    if (seenState.current !== undefined && data !== seenState.current) bumpKnowledgeRecords();
    seenState.current = data;
  }, [data]);
  const openFile = (path: string) => {
    if (environmentId === null || folder === null) return;
    void reveal({
      environmentId,
      input: {
        cwd: `${folder.replace(/[\\/]+$/, "")}/${path}`,
        editor: "file-manager",
        reveal: true,
      },
    });
  };
  // A topic with an update record opens its record; one edited outside the app only has its file.
  const openDoc = (doc: VibeBossKnowledgeDoc) => {
    if (doc.generated?.updateId) setTopicDoc(doc);
    else openFile(doc.path);
  };
  const topicTarget =
    topicDoc?.generated?.updateId != null
      ? {
          updateId: topicDoc.generated.updateId,
          entryId: topicDoc.generated.id,
          points: topicDoc.generated.points,
        }
      : null;

  const unsynced =
    data?.summary?.unsynced ??
    (data?.docs ?? []).filter((doc) => doc.organized && doc.feishu !== "synced").length;
  const scanIncomplete = data?.scanStatus !== undefined && data.scanStatus !== "complete";
  // The upload runs as a conversation of its own, with an agent that has the Feishu tools.
  const startFeishuSync = async () => {
    if (environmentId === null) return;
    const task = await prepareFeishuSync({ environmentId, input: {} });
    if (task._tag !== "Success") return;
    await startConversation(task.value.prompt);
  };
  // A plugin's libraries are listed by an agent with that service's tools, in a conversation.
  const prepareCloudTask = async (input: {
    pluginId?: string;
    check?: VibeBossKnowledgeCloudLibrary;
  }) => {
    if (environmentId === null) return;
    const task = await prepareCatalog({ environmentId, input });
    if (task._tag === "Success") await startConversation(task.value.prompt);
  };
  const saveCloudLibraries = (libraries: ReadonlyArray<VibeBossKnowledgeCloudLibrary>) => {
    if (environmentId === null) return;
    void saveCloud({ environmentId, input: { libraries: [...libraries] } }).then(() =>
      cloud.refresh(),
    );
  };

  const runUndo = async (entry: VibeBossKnowledgeLogEntry) => {
    if (environmentId === null || !canUndo) return;
    await undo({ environmentId, input: { logId: entry.id, paged: true } });
    refresh();
  };

  return (
    <VibeBossPage
      title={gt`Knowledge`}
      wrapActions={tab === "local" && folder !== null}
      overlayOpen={cloudPage !== null || (graphOpen && environmentId !== null && folder !== null)}
      overlay={
        <>
          {environmentId !== null && data && folder !== null ? (
            <KnowledgeGraphPage
              key={JSON.stringify([environmentId, folder])}
              open={graphOpen}
              environmentId={environmentId}
              state={data}
              onOpen={openDoc}
              onClose={() => setGraphOpen(false)}
            />
          ) : null}
          {environmentId !== null ? (
            <KnowledgeUpdateSheet
              environmentId={environmentId}
              target={topicTarget}
              onClose={() => setTopicDoc(null)}
            />
          ) : null}
          <KnowledgeCloudPages
            environmentId={environmentId}
            page={cloudPage}
            state={cloud.data}
            onClose={() => setCloudPage(null)}
            onSave={saveCloudLibraries}
            onFetchCatalog={(plugin) => void prepareCloudTask({ pluginId: plugin.id })}
            onChanged={() => cloud.refresh()}
          />
        </>
      }
      actions={
        environmentId !== null && data && folder !== null && tab === "cloud" ? (
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Refresh`}
              onClick={() => cloud.refresh()}
            >
              <RefreshCwIcon />
            </Button>
            <Button size="sm" onClick={() => setCloudPage("add")}>
              <PlusIcon />
              <T>Add cloud sources</T>
            </Button>
          </>
        ) : environmentId !== null && data && folder !== null ? (
          <>
            <div className="flex items-center gap-3 @max-xl/vbpage:gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void reveal({
                    environmentId,
                    input: { cwd: folder, editor: "file-manager", reveal: false },
                  })
                }
              >
                <FolderOpenIcon />
                <span className="@max-[39rem]/vbpage:sr-only">
                  <T>Open folder</T>
                </span>
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Refresh`}
                onClick={() => refresh()}
              >
                <RefreshCwIcon />
              </Button>
            </div>
            <div className="flex items-center justify-end gap-3 @max-lg/vbpage:basis-full @max-xl/vbpage:gap-1">
              <Button
                size="sm"
                variant="outline"
                disabled={scanIncomplete || unsynced === 0}
                onClick={() => void startFeishuSync()}
              >
                <T>Sync to Feishu</T>
                {unsynced > 0 ? (
                  <span className="text-muted-foreground tabular-nums">{unsynced}</span>
                ) : null}
              </Button>
              <OrganizeButton
                environmentId={environmentId}
                model={data.config.organizerModel}
                organizing={organizing}
                disabled={
                  !canOrganize ||
                  organizing ||
                  scanIncomplete ||
                  ((data.summary?.unorganized ?? unorganized.length) === 0 &&
                    !automaticKey &&
                    retryAfter === undefined)
                }
                onOrganize={() => void runOrganize(true)}
                onModelChange={(model) => void setModel(model)}
              />
            </div>
          </>
        ) : null
      }
    >
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
      {data === null && isPending ? (
        <KnowledgePageStatus status={undefined} pending error={null} />
      ) : null}
      {environmentId === null || !data ? null : folder === null ? (
        <KnowledgeSetup
          defaultFolder={data.defaultFolder}
          onPick={(next) => void setFolder(next)}
        />
      ) : (
        <>
          <ToggleGroup
            value={[tab]}
            onValueChange={(value) => {
              const next = value[0] as "local" | "cloud" | undefined;
              if (next) setTab(next);
            }}
          >
            <ToggleGroupItem value="local">
              <HardDriveIcon />
              <T>Local</T>
              <span className="text-muted-foreground">
                {data.summary?.total ?? data.docs.length}
              </span>
            </ToggleGroupItem>
            <ToggleGroupItem value="cloud">
              <CloudIcon />
              <T>Cloud</T>
              <span className="text-muted-foreground">{cloud.data?.libraries.length ?? ""}</span>
            </ToggleGroupItem>
          </ToggleGroup>
          {tab === "local" ? (
            <KnowledgeBody
              key={JSON.stringify([environmentId, folder])}
              environmentId={environmentId}
              state={data}
              folder={folder}
              notice={notice}
              organizing={organizing}
              canUndo={canUndo}
              onUndo={(entry) => void runUndo(entry)}
              onOpenDoc={openDoc}
              onOpenGraph={() => setGraphOpen(true)}
            />
          ) : cloud.data ? (
            <KnowledgeCloudTab
              state={cloud.data}
              hasSyncedFiles={
                data.summary?.hasSynced ?? data.docs.some((doc) => doc.feishu === "synced")
              }
              onSave={saveCloudLibraries}
              onCheck={(library) => void prepareCloudTask({ check: library })}
              onSync={() => void startFeishuSync()}
            />
          ) : null}
        </>
      )}
    </VibeBossPage>
  );
}
