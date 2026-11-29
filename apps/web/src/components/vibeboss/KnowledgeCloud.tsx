// VibeBoss: the "Cloud" tab of the Knowledge page. A cloud source is a link the user pasted, or a
// library listed by an installed knowledge plugin. VibeBoss never reads them; agents reach them with
// their own MCP tools, and here the user only picks which ones conversations may search.
import type {
  EnvironmentId,
  VibeBossKnowledgeCloudLibrary,
  VibeBossKnowledgeCloudState,
  VibeBossKnowledgePlugin,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon, LinkIcon, PuzzleIcon, RouteIcon } from "lucide-react";
import { useState } from "react";

import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { VibeBossSubPage } from "./VibeBossShared";

type Library = VibeBossKnowledgeCloudLibrary;
type CloudState = VibeBossKnowledgeCloudState;
export type CloudPage = "add" | null;

const ROW = "flex w-full items-center gap-2.5 px-4 py-1.5 text-left text-sm";
const ROW_ICON =
  "flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-4";
const CARD = "flex flex-col overflow-hidden rounded-xl border";

const keyOf = (library: Library) => `${library.source ?? ""}\n${library.id}`;
const sameLibrary = (a: Library, b: Library) => keyOf(a) === keyOf(b);

function openExternal(url: string) {
  void readLocalApi()?.shell.openExternal(url);
}

function StatusBadge({ library }: { readonly library: Library }) {
  if (library.status === "ready") return null;
  return (
    <Badge variant="warning">
      {library.status === "building" ? <T>Building</T> : <T>No documents</T>}
    </Badge>
  );
}

/** One added source: a row that opens to what it is and what can be done with it. */
function LibraryRow(props: {
  readonly library: Library;
  readonly plugin: VibeBossKnowledgePlugin | undefined;
  readonly onCheck: () => void;
  readonly onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { library, plugin } = props;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(ROW, "outline-none hover:bg-accent/50 focus-visible:bg-accent/50")}
      >
        <span className="min-w-0 flex-1 truncate">{library.name}</span>
        <StatusBadge library={library} />
      </button>
      {open ? (
        <div className="flex flex-col gap-2 bg-muted/50 px-4 py-3 text-sm">
          {library.description !== "" ? <p>{library.description}</p> : null}
          <p className="break-all font-mono text-muted-foreground text-xs">
            {library.url ?? library.id}
          </p>
          <div className="flex flex-wrap gap-2">
            {library.url ? (
              <Button size="xs" variant="outline" onClick={() => openExternal(library.url!)}>
                <ExternalLinkIcon />
                <T>Open link</T>
              </Button>
            ) : null}
            {plugin?.consoleUrl ? (
              <Button size="xs" variant="outline" onClick={() => openExternal(plugin.consoleUrl!)}>
                <ExternalLinkIcon />
                <T>Open console</T>
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={props.onCheck}>
              <T>Check access</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={props.onRemove}>
              <T>Remove</T>
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function KnowledgeCloudTab(props: {
  readonly state: CloudState;
  readonly hasSyncedFiles: boolean;
  readonly onSave: (libraries: ReadonlyArray<Library>) => void;
  readonly onCheck: (library: Library) => void;
  readonly onSync: () => void;
}) {
  const gt = useGT();
  const { state } = props;
  const folderUrl = state.feishuFolderUrl;
  const folderAdded = folderUrl !== null && state.libraries.some((item) => item.url === folderUrl);
  const groups = [
    ...state.plugins.map((plugin) => ({
      key: plugin.id,
      title: plugin.name,
      plugin,
      libraries: state.libraries.filter((library) => library.source === plugin.id),
    })),
    {
      key: "",
      title: gt("Links", { $context: "cloud knowledge sources added as links" }),
      plugin: undefined,
      libraries: state.libraries.filter((library) => !library.source),
    },
  ].filter((group) => group.libraries.length > 0);
  return (
    <>
      {folderAdded ? null : (
        <div className="flex w-full items-center gap-2.5 rounded-xl border px-4 py-2.5 text-sm">
          <span className={ROW_ICON}>
            <RouteIcon />
          </span>
          <span className="min-w-0 flex-1">
            {folderUrl === null ? (
              <T>Sync the local knowledge base to a Feishu folder to use it as a cloud source.</T>
            ) : (
              <T>The local knowledge base is synced to a Feishu folder.</T>
            )}
          </span>
          {folderUrl === null ? (
            <Button size="xs" variant="outline" onClick={props.onSync}>
              <T>Sync to Feishu</T>
            </Button>
          ) : (
            <Button
              size="xs"
              onClick={() =>
                props.onSave([
                  ...state.libraries,
                  {
                    id: folderUrl,
                    name: gt("Local knowledge base (Feishu)"),
                    description: "",
                    url: folderUrl,
                    status: props.hasSyncedFiles ? "ready" : "empty",
                  },
                ])
              }
            >
              <T>Add as cloud source</T>
            </Button>
          )}
        </div>
      )}
      {groups.length === 0 ? (
        <p className="rounded-xl border px-4 py-6 text-center text-muted-foreground text-sm">
          <T>No cloud sources</T>
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {groups.map((group) => (
            <div key={group.key} className={cn(CARD, "pb-2")}>
              <h3 className="flex items-baseline gap-2 px-4 pt-3 pb-1.5 font-medium text-sm">
                {group.title}
                <span className="font-normal text-muted-foreground text-xs tabular-nums">
                  {group.libraries.length}
                </span>
              </h3>
              {group.libraries.map((library) => (
                <LibraryRow
                  key={keyOf(library)}
                  library={library}
                  plugin={group.plugin}
                  onCheck={() => props.onCheck(library)}
                  onRemove={() =>
                    props.onSave(state.libraries.filter((item) => !sameLibrary(item, library)))
                  }
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function LinkForm(props: { readonly onAdd: (library: Library) => void }) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const valid = name.trim() !== "" && /^https?:\/\/\S+$/.test(url.trim());
  return (
    <form
      className={cn(CARD, "gap-2 p-4")}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        const link = url.trim();
        props.onAdd({ id: link, name: name.trim(), description: "", url: link, status: "ready" });
        setName("");
        setUrl("");
      }}
    >
      <h3 className="flex items-center gap-2 font-medium text-sm">
        <LinkIcon className="size-4 text-muted-foreground" />
        <T>Add a link</T>
      </h3>
      <div className="flex flex-wrap gap-2">
        <Input
          className="min-w-40 flex-1"
          value={name}
          aria-label={gt("Name")}
          placeholder={gt("Name")}
          onChange={(event) => setName(event.target.value)}
        />
        <Input
          className="min-w-64 flex-[2]"
          value={url}
          aria-label={gt("Link")}
          placeholder={gt("Feishu folder or wiki link")}
          onChange={(event) => setUrl(event.target.value)}
        />
        <Button type="submit" disabled={!valid}>
          <T>Add</T>
        </Button>
      </div>
    </form>
  );
}

function PluginPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly plugin: VibeBossKnowledgePlugin;
  readonly added: ReadonlyArray<Library>;
  readonly onToggle: (library: Library) => void;
  readonly onFetch: () => void;
  readonly onRemovePlugin: () => void;
}) {
  const gt = useGT();
  const { plugin } = props;
  const [query, setQuery] = useState("");
  const [onlyReady, setOnlyReady] = useState(false);
  const { data } = useEnvironmentQuery(
    vibeBossEnvironment.knowledgeCloudCatalog({
      environmentId: props.environmentId,
      input: { pluginId: plugin.id, query, onlyReady },
    }),
  );
  const fetched = plugin.catalogUpdatedAt !== null;
  return (
    <div className={cn(CARD, "gap-3 p-4")}>
      <h3 className="flex items-center gap-2 font-medium text-sm">
        <PuzzleIcon className="size-4 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{plugin.name}</span>
        {plugin.consoleUrl ? (
          <Button size="xs" variant="ghost" onClick={() => openExternal(plugin.consoleUrl!)}>
            <ExternalLinkIcon />
            <T>Open console</T>
          </Button>
        ) : null}
        <Button size="xs" variant={fetched ? "ghost" : "default"} onClick={props.onFetch}>
          {fetched ? <T>Refresh list</T> : <T>Fetch list</T>}
        </Button>
        <Button size="xs" variant="ghost" onClick={props.onRemovePlugin}>
          <T>Uninstall</T>
        </Button>
      </h3>
      {plugin.description !== "" ? (
        <p className="text-muted-foreground text-sm">{plugin.description}</p>
      ) : null}
      {fetched ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              className="min-w-48 flex-1"
              value={query}
              aria-label={gt("Search libraries")}
              placeholder={gt("Search name or description")}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              aria-pressed={onlyReady}
              onClick={() => setOnlyReady(!onlyReady)}
            >
              <T>Searchable only</T>
            </Button>
            <span className="text-muted-foreground text-xs tabular-nums">
              {data === null ? null : (
                <T>
                  <Var>{data.matched}</Var> / <Var>{data.total}</Var>
                </T>
              )}
            </span>
          </div>
          {data !== null && data.items.length === 0 ? (
            <p className="py-4 text-center text-muted-foreground text-sm">
              <T>No matching libraries</T>
            </p>
          ) : (
            <div className="-mx-4">
              {(data?.items ?? []).map((library) => {
                const isAdded = props.added.some((item) => sameLibrary(item, library));
                return (
                  <div key={library.id} className={ROW}>
                    <span className="min-w-0 flex-1 truncate">{library.name}</span>
                    <StatusBadge library={library} />
                    <Button
                      size="xs"
                      variant={isAdded ? "outline" : "default"}
                      onClick={() => props.onToggle(library)}
                    >
                      {isAdded ? <T>Remove</T> : <T>Add</T>}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

/** The cloud tab's second-level page: adding links, picking plugin libraries, managing plugins. */
export function KnowledgeCloudPages(props: {
  readonly environmentId: EnvironmentId | null;
  readonly page: CloudPage;
  readonly state: CloudState | null;
  readonly onClose: () => void;
  readonly onSave: (libraries: ReadonlyArray<Library>) => void;
  readonly onFetchCatalog: (plugin: VibeBossKnowledgePlugin) => void;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const install = useAtomCommand(vibeBossEnvironment.installKnowledgePlugin);
  const uninstall = useAtomCommand(vibeBossEnvironment.removeKnowledgePlugin);
  const { environmentId, state } = props;
  const installPlugin = async () => {
    if (environmentId === null) return;
    const folder = await readLocalApi()?.dialogs.pickFolder();
    if (!folder) return;
    await install({ environmentId, input: { folder } });
    props.onChanged();
  };
  return (
    <VibeBossSubPage
      open={props.page === "add"}
      title={gt("Add cloud sources")}
      onClose={props.onClose}
      actions={
        <Button size="sm" variant="ghost" onClick={() => void installPlugin()}>
          <PuzzleIcon />
          <T>Install plugin</T>
        </Button>
      }
    >
      {environmentId !== null && state !== null ? (
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-6">
            <LinkForm onAdd={(library) => props.onSave([...state.libraries, library])} />
            {state.plugins.map((plugin) => (
              <PluginPicker
                key={plugin.id}
                environmentId={environmentId}
                plugin={plugin}
                added={state.libraries}
                onFetch={() => props.onFetchCatalog(plugin)}
                onToggle={(library) =>
                  props.onSave(
                    state.libraries.some((item) => sameLibrary(item, library))
                      ? state.libraries.filter((item) => !sameLibrary(item, library))
                      : [...state.libraries, library],
                  )
                }
                onRemovePlugin={() =>
                  void uninstall({ environmentId, input: { id: plugin.id } }).then(props.onChanged)
                }
              />
            ))}
          </div>
        </div>
      ) : null}
    </VibeBossSubPage>
  );
}
