import { useAtomValue } from "@effect/atom-react";
import {
  getBrowseParentPath,
  inferProjectTitleFromPath,
  preferredPathSeparator,
} from "@t3tools/client-runtime/state/projects";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProjectEntry, ProjectListEntriesError } from "@t3tools/contracts/project";
import { joinPath } from "@t3tools/shared/fileLinks";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import { normalizeProjectPathForDispatch } from "@t3tools/shared/path";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { T, useGT, Var } from "gt-react";
import {
  ArrowUpIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  FileAudioIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderXIcon,
  HouseIcon,
  LaptopIcon,
  LockKeyholeIcon,
  MonitorIcon,
  SearchIcon,
  SmartphoneIcon,
  XIcon,
} from "lucide-react";
import { type ComponentProps, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useEnvironmentLabel } from "~/state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { ComposerAttachButton } from "../chat/ComposerAttachmentStrip";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { Button } from "../ui/button";
import { Dialog, DialogFooter, DialogPopup, DialogTitle } from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

type AttachProps = ComponentProps<typeof ComposerAttachButton> & {
  initialPath: string | null;
  draftKey: string;
  onReference: (path: string, draftKey: string) => boolean;
};

export function ComputerFileAttachButton({
  environmentId,
  ...props
}: AttachProps & { environmentId: EnvironmentId | null }) {
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  if (!environmentId || !canReadFiles) {
    return (
      <ComposerAttachButton
        onOpenPicker={props.onOpenPicker}
        onPickFolder={props.onPickFolder}
        onAddSecret={props.onAddSecret}
      />
    );
  }
  return <ComputerFilePicker key={environmentId} environmentId={environmentId} {...props} />;
}

type Folder =
  | { path: string; status: "loading" | "missing" | "denied" | "error" }
  | { path: string; status: "ready"; entries: readonly ProjectEntry[]; scrollTop: number };

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isListError = Schema.is(ProjectListEntriesError);

function folderFailure(error: unknown) {
  if (isAuthorizationError(error)) return "denied";
  if (!isListError(error)) return "error";
  if (
    error.failure === "workspace_root_not_found" ||
    error.failure === "workspace_root_not_directory"
  ) {
    return "missing";
  }
  // The RPC preserves nested Error messages but drops Node's errno properties.
  for (let cause = error.cause; cause instanceof Error; cause = cause.cause) {
    if (/^(EACCES|EPERM):/.test(cause.message)) return "denied";
    if (/^(ENOENT|ENOTDIR):/.test(cause.message)) return "missing";
  }
  return "error";
}

function entryIcon(entry: ProjectEntry) {
  if (entry.kind === "directory") return FolderIcon;
  const media = mediaKindFromPath(entry.path);
  if (media === "image") return FileImageIcon;
  if (media === "audio") return FileAudioIcon;
  if (media === "video") return FileVideoIcon;
  return /\.(xlsx?|csv|ods)$/i.test(entry.path) ? FileSpreadsheetIcon : FileTextIcon;
}

function ComputerFilePicker({
  environmentId,
  initialPath,
  draftKey,
  onReference,
  onOpenPicker,
  onAddSecret,
}: AttachProps & { environmentId: EnvironmentId }) {
  const gt = useGT();
  const phone = useMediaQuery("max-sm");
  const config = serverEnvironment.configValueAtom(environmentId);
  const home = useAtomValue(config, (value) => value?.homeDirectory);
  const hostname = useAtomValue(config, (value) => value?.hostname);
  const label = useEnvironmentLabel(environmentId);
  const computer = hostname || label;
  const list = useAtomQueryRunner(projectEnvironment.listEntries, {
    refresh: true,
    reportFailure: false,
  });
  const browse = useAtomQueryRunner(filesystemEnvironment.browse, { reportFailure: false });
  const [folder, setFolder] = useState<Folder | null>(null);
  const [filter, setFilter] = useState("");
  const pending = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const history = useRef(new Map<string, { filter: string; top: number }>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the outstanding directory read when the draft or connection goes away
  useEffect(() => () => pending.current?.abort(), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore the list's scroll position after its folder rows reach the DOM
  useLayoutEffect(() => {
    listRef.current?.scrollTo(0, folder?.status === "ready" ? folder.scrollTop : 0);
  }, [folder]);

  const close = () => {
    pending.current?.abort();
    history.current.clear();
    setFolder(null);
  };

  const navigate = async (path: string | null, back = false) => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const { signal } = request;
    if (folder?.status === "ready") {
      history.current.set(folder.path, { filter, top: listRef.current?.scrollTop ?? 0 });
    }
    const previous = back && path ? history.current.get(path) : undefined;
    setFilter(previous?.filter ?? "");
    let cwd = path || home;
    setFolder({ path: cwd ?? "", status: "loading" });
    if (!cwd) {
      const result = await browse({ environmentId, input: { partialPath: "~" } }, { signal });
      if (signal.aborted) return;
      if (result._tag === "Failure") {
        setFolder({ path: "", status: "error" });
        return;
      }
      cwd = result.value.parentPath;
    }
    const result = await list({ environmentId, input: { cwd, directoryPath: "" } }, { signal });
    if (signal.aborted) return;
    if (result._tag === "Failure") {
      setFolder({ path: cwd, status: folderFailure(Cause.squash(result.cause)) });
      return;
    }
    const entries = result.value.entries.toSorted(
      (a, b) => Number(b.kind === "directory") - Number(a.kind === "directory"),
    );
    setFolder({ path: cwd, status: "ready", entries, scrollTop: previous?.top ?? 0 });
  };

  const reference = (path: string) => {
    if (onReference(path, draftKey)) {
      close();
    } else {
      toastManager.add({
        type: "error",
        title: gt`The composer is busy; try again once it is ready.`,
      });
    }
  };

  const path = folder?.path ?? "";
  const parentPath = getBrowseParentPath(path);
  const parent = parentPath ? normalizeProjectPathForDispatch(parentPath) : null;
  const query = filter.trim().toLowerCase();
  const entries = folder?.status === "ready" ? folder.entries : [];
  const matches = query
    ? entries.filter((entry) => entry.path.toLowerCase().includes(query))
    : entries;
  const goUp = () => {
    if (parent) void navigate(parent, true);
  };
  const filterLabel = gt`Filter by name`;
  const upLabel = gt`Go to parent folder`;
  const homeLabel = gt`Home folder`;
  const density = phone ? "touch" : "default";

  return (
    <>
      <ComposerAttachButton
        onOpenPicker={onOpenPicker}
        onAddSecret={onAddSecret}
        fileSources={
          <>
            <MenuItem density={density} onClick={onOpenPicker}>
              {phone ? <SmartphoneIcon /> : <LaptopIcon />}
              {phone ? gt`Files on this phone…` : gt`Files on this computer…`}
            </MenuItem>
            <MenuItem density={density} onClick={() => void navigate(initialPath)}>
              <MonitorIcon />
              <span className="shrink-0">
                {phone ? gt`Files on the computer…` : gt`Files on the remote computer…`}
              </span>
              <bdi className="ms-auto max-w-36 truncate ps-2 text-muted-foreground text-xs">
                {computer}
              </bdi>
            </MenuItem>
            {onAddSecret && <MenuSeparator />}
          </>
        }
      />
      <Dialog
        open={folder !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {folder && (
          <DialogPopup
            className="h-[min(43rem,calc(100dvh-3rem))] sm:h-[min(35rem,calc(100dvh-2rem))]"
            closeButtonSize={phone ? "icon-xl" : "icon"}
            {...composerFloatingLayerProps}
          >
            <div className="px-5 pt-4 pe-14 pb-1 sm:px-6 sm:pt-5 sm:pe-12">
              <DialogTitle>
                {computer ? (
                  <T>
                    Files on <Var>{computer}</Var>
                  </T>
                ) : (
                  <T>Computer files</T>
                )}
              </DialogTitle>
            </div>
            <nav
              className="flex shrink-0 items-center gap-1 px-2.5 sm:px-4"
              aria-label={gt`Current location`}
            >
              <Button
                type="button"
                size={phone ? "icon-xl" : "icon"}
                variant="ghost"
                disabled={!parent}
                onClick={goUp}
                aria-label={upLabel}
              >
                <ArrowUpIcon />
              </Button>
              {parent && !phone && (
                <>
                  <button
                    type="button"
                    dir="auto"
                    className="max-w-24 shrink-0 truncate rounded-md p-1 text-muted-foreground text-sm hover:bg-accent"
                    onClick={goUp}
                  >
                    {inferProjectTitleFromPath(parent)}
                  </button>
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </>
              )}
              <strong
                dir="auto"
                aria-current="location"
                className="max-h-[20dvh] min-w-0 flex-1 overflow-y-auto wrap-anywhere p-1 font-medium text-base sm:text-sm"
              >
                {path ? inferProjectTitleFromPath(path) : homeLabel}
              </strong>
              {path && path !== home && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm-touch"
                  onClick={() => void navigate(null)}
                >
                  <HouseIcon />
                  {homeLabel}
                </Button>
              )}
            </nav>
            <div className="shrink-0 px-5 pt-1 pb-2 sm:px-6 sm:pt-2">
              <InputGroup>
                <InputGroupAddon>
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="lg"
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={filterLabel}
                  placeholder={filterLabel}
                  disabled={!entries.length}
                  value={filter}
                  onChange={(event) => {
                    setFilter(event.target.value);
                    listRef.current?.scrollTo(0, 0);
                  }}
                />
                {filter && (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={gt`Clear filter`}
                      onClick={() => setFilter("")}
                    >
                      <XIcon />
                    </Button>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </div>
            <div
              ref={listRef}
              aria-label={gt`Files and folders`}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2 sm:px-3"
            >
              {matches.length ? (
                matches.map((entry) => {
                  const name = entry.path;
                  const directory = entry.kind === "directory";
                  const Icon = entryIcon(entry);
                  const index = name.toLowerCase().indexOf(query);
                  const target = joinPath(path, name, preferredPathSeparator(path));
                  return (
                    <button
                      type="button"
                      key={name}
                      aria-label={
                        directory ? gt`Open folder ${{ name }}` : gt`Reference ${{ name }}`
                      }
                      className="flex min-h-12 w-full items-center gap-3 rounded-md px-3 py-2 text-start text-base hover:bg-accent focus-visible:bg-accent sm:min-h-9 sm:gap-2.5 sm:py-1.5 sm:text-sm"
                      onClick={() => (directory ? void navigate(target) : reference(target))}
                    >
                      <Icon className="size-4.5 shrink-0 text-muted-foreground sm:size-4" />
                      <span dir="auto" className="min-w-0 flex-1 wrap-anywhere">
                        {query ? (
                          <>
                            {name.slice(0, index)}
                            <strong>{name.slice(index, index + query.length)}</strong>
                            {name.slice(index + query.length)}
                          </>
                        ) : (
                          name
                        )}
                      </span>
                      {directory && (
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                      )}
                    </button>
                  );
                })
              ) : (
                <div
                  role="status"
                  className="flex min-h-full flex-col items-center justify-center gap-2.5 text-center text-muted-foreground sm:text-sm [&>svg]:size-5"
                >
                  {folder.status === "loading" ? (
                    <>
                      <Spinner />
                      <T>Reading files…</T>
                    </>
                  ) : folder.status === "denied" ? (
                    <>
                      <LockKeyholeIcon />
                      <T>You don’t have permission to read this folder.</T>
                    </>
                  ) : folder.status === "missing" ? (
                    <>
                      <FolderXIcon />
                      <T>Folder not found.</T>
                    </>
                  ) : folder.status === "error" ? (
                    <>
                      <CircleAlertIcon className="text-destructive-foreground" />
                      <T>Couldn’t read this folder.</T>
                      <Button type="button" variant="outline" onClick={() => void navigate(path)}>
                        <T>Retry</T>
                      </Button>
                    </>
                  ) : query ? (
                    <>
                      <SearchIcon />
                      <T>No matching files or folders</T>
                    </>
                  ) : (
                    <>
                      <FolderOpenIcon />
                      <T>This folder is empty</T>
                    </>
                  )}
                  {parent && (folder.status === "denied" || folder.status === "missing") && (
                    <Button type="button" variant="outline" onClick={goUp}>
                      {upLabel}
                    </Button>
                  )}
                </div>
              )}
            </div>
            {folder.status === "ready" && !query && (
              <DialogFooter>
                <Button
                  type="button"
                  size={phone ? "sm-touch" : "default"}
                  variant="outline"
                  onClick={() => reference(path)}
                >
                  <FolderInputIcon />
                  <T>Reference this folder</T>
                </Button>
              </DialogFooter>
            )}
          </DialogPopup>
        )}
      </Dialog>
    </>
  );
}
