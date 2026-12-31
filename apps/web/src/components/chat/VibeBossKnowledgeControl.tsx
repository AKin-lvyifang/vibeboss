// VibeBoss: the composer chip that says whether this conversation loads the knowledge base.
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VibeBossKnowledgeSelectionState } from "@t3tools/contracts/vibebossKnowledge";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { LibraryIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { bumpKnowledgeUpdates } from "../../vibebossKnowledgeStore";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  useKnowledgeOverview,
  useOrganizeKnowledgeNow,
} from "../vibeboss/knowledge/KnowledgeUpdates";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { saveKnowledgeSelection } from "./knowledgeSelectionWrites";
import { useComposerMenuState } from "./useComposerMenuState";

/**
 * Short enough to sit beside the other composer chips. Both sides read "source + count"; with
 * cloud libraries added but none picked, "all local" keeps the label from implying they load.
 */
function knowledgeChipLabel(input: {
  readonly local: ReadonlyArray<string>;
  readonly allLocal: boolean;
  readonly cloud: number;
  readonly hasCloud: boolean;
  readonly text: {
    readonly everything: string;
    readonly allLocal: string;
    readonly local: string;
    readonly cloud: string;
  };
}): string {
  const { local, cloud, text } = input;
  const first = local[0] ?? "";
  if (cloud === 0) {
    if (local.length === 0) return "";
    if (input.allLocal) return input.hasCloud ? text.allLocal : text.everything;
    if (local.length === 1) return first;
    return [...first].length <= 5
      ? `${first} +${local.length - 1}`
      : `${text.local} ${local.length}`;
  }
  const cloudPart = `${text.cloud} ${cloud}`;
  if (local.length === 0) return cloudPart;
  const localPart = input.allLocal
    ? text.local
    : local.length === 1 && [...first].length <= 4
      ? first
      : `${text.local} ${local.length}`;
  return `${localPart} · ${cloudPart}`;
}

export function VibeBossKnowledgeControl(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly size: ComposerControlSize;
  readonly hidden: boolean;
  /** Shows only the icon; what is loaded moves into its tooltip. */
  readonly iconOnly?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const menuProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const input = { threadId: props.threadId, projectId: props.projectId };
  const base = useEnvironmentQuery(
    vibeBossEnvironment.knowledgeSelection({
      environmentId: props.environmentId,
      input: { ...input, includeCategories: false },
    }),
  );
  const menu = useEnvironmentQuery(
    open &&
      base.data?.available &&
      !base.data.selection.enabled &&
      base.data.categories.length === 0
      ? vibeBossEnvironment.knowledgeSelection({ environmentId: props.environmentId, input })
      : null,
  );
  const key = scopedThreadKey(scopeThreadRef(props.environmentId, props.threadId));
  const [edit, setEdit] = useState<{
    key: string;
    saved: boolean;
    state: VibeBossKnowledgeSelectionState;
  } | null>(null);
  // An older refresh may finish between two writes. Only hand control back
  // once the query actually acknowledges the last saved selection.
  // The menu query only adds the category list; it may be cached from an older selection, so
  // the selection itself always comes from `base`, the query saves are acknowledged against.
  const data =
    edit?.key === key
      ? edit.state
      : base.data && menu.data
        ? { ...base.data, categories: menu.data.categories }
        : base.data;
  if (edit?.saved && edit.key === key && base.data) {
    const remote = base.data.selection;
    const local = edit.state.selection;
    if (
      remote.enabled === local.enabled &&
      JSON.stringify(remote.categories) === JSON.stringify(local.categories) &&
      JSON.stringify(remote.cloud ?? []) === JSON.stringify(local.cloud ?? [])
    )
      setEdit(null);
  }
  const needsCategories = open && data?.categories.length === 0;
  const setSelection = useAtomCommand(vibeBossEnvironment.setKnowledgeSelection);
  const overview = useKnowledgeOverview(open ? props.environmentId : null, props.threadId);
  const organizeNow = useOrganizeKnowledgeNow(props.environmentId, props.threadId);
  // Until a knowledge folder is set there is nothing to load, so the composer shows no chip.
  if (!data?.available) return null;

  const { selection, categories } = data;
  const selected =
    selection.categories === null
      ? categories
      : categories.filter((category) => selection.categories!.includes(category));
  const libraries = data.cloudLibraries;
  const chosenCloud = libraries.filter(
    (library) => library.status === "ready" && (selection.cloud ?? []).includes(library.id),
  );
  const activeCloud = chosenCloud.length;
  const loading = selection.enabled && (selected.length > 0 || activeCloud > 0);

  const save = async (
    next: { enabled: boolean; categories: ReadonlyArray<string>; cloud?: ReadonlyArray<string> },
    asProjectDefault = false,
  ) => {
    const nextSelection = {
      enabled: next.enabled,
      categories: next.categories.length === categories.length ? null : [...next.categories],
      cloud: [...(next.cloud ?? chosenCloud.map((library) => library.id))],
    };
    const snapshot = {
      key,
      saved: false,
      state: { ...data, selection: nextSelection, isProjectDefault: asProjectDefault },
    };
    setEdit(snapshot);
    const saved = await saveKnowledgeSelection(key, async () => {
      const result = await setSelection({
        environmentId: props.environmentId,
        input: { ...input, selection: nextSelection, asProjectDefault },
      });
      return result._tag === "Success";
    });
    if (saved === null) return;
    setEdit((current) =>
      current !== snapshot ? current : saved ? { ...snapshot, saved: true } : null,
    );
    if (!saved) {
      toastManager.add({ type: "error", title: gt`The environment request failed.` });
    }
    base.refresh();
    if (menu.data !== null) menu.refresh();
    if (saved) bumpKnowledgeUpdates();
  };

  const label = loading
    ? knowledgeChipLabel({
        local: selected,
        allLocal: selected.length === categories.length,
        cloud: activeCloud,
        hasCloud: libraries.length > 0,
        text: {
          everything: gt`All knowledge`,
          allLocal: gt`All local`,
          local: gt({ context: "knowledge kept on this computer" })`Local`,
          cloud: gt({ context: "knowledge kept in the cloud" })`Cloud`,
        },
      })
    : null;
  const trigger = (
    <MenuTrigger
      render={
        <ComposerControl
          size={props.size}
          className={props.iconOnly ? "w-7 px-0" : ""}
          aria-label={loading ? gt`Knowledge: loaded` : gt`Knowledge: not loaded`}
        />
      }
    >
      <ComposerControlIcon
        icon={LibraryIcon}
        size={props.size}
        {...(loading && !props.iconOnly ? { className: "text-primary" } : {})}
      />
      {label !== null && !props.iconOnly ? (
        <span data-composer-control-label className="max-w-32 truncate">
          {label}
        </span>
      ) : null}
    </MenuTrigger>
  );

  return (
    <Menu open={open} onOpenChange={setOpen}>
      {props.iconOnly ? (
        <Tooltip>
          <TooltipTrigger render={trigger} />
          <TooltipPopup>{label ?? gt`Knowledge: not loaded`}</TooltipPopup>
        </Tooltip>
      ) : (
        trigger
      )}
      <MenuPopup align="start" {...menuProps}>
        <MenuCheckboxItem
          variant="switch"
          checked={selection.enabled}
          disabled={needsCategories}
          onCheckedChange={(enabled) => void save({ enabled, categories: selected })}
        >
          <T>Load knowledge in this conversation</T>
        </MenuCheckboxItem>
        {selection.enabled ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              {libraries.length > 0 ? (
                <MenuGroupLabel>
                  <T>Local</T>
                </MenuGroupLabel>
              ) : null}
              {categories.map((category) => (
                <MenuCheckboxItem
                  key={category}
                  checked={selected.includes(category)}
                  onCheckedChange={(checked) =>
                    void save({
                      enabled: true,
                      categories: categories.filter((item) =>
                        item === category ? checked : selected.includes(item),
                      ),
                    })
                  }
                >
                  {category}
                </MenuCheckboxItem>
              ))}
            </MenuGroup>
            {libraries.length > 0 ? (
              <>
                <MenuSeparator />
                <MenuGroup>
                  <MenuGroupLabel>
                    <T>Cloud</T>
                  </MenuGroupLabel>
                  {libraries.map((library) => (
                    <MenuCheckboxItem
                      key={`${library.source ?? ""}:${library.id}`}
                      disabled={library.status !== "ready"}
                      checked={chosenCloud.some((item) => item.id === library.id)}
                      onCheckedChange={(checked) =>
                        void save({
                          enabled: true,
                          categories: selected,
                          cloud: libraries
                            .filter((item) =>
                              item.id === library.id
                                ? checked
                                : chosenCloud.some((chosen) => chosen.id === item.id),
                            )
                            .map((item) => item.id),
                        })
                      }
                    >
                      <span className="min-w-0 flex-1 truncate">{library.name}</span>
                      {library.status === "ready" ? null : (
                        <MenuItemDetail>
                          {library.status === "building" ? <T>Building</T> : <T>No documents</T>}
                        </MenuItemDetail>
                      )}
                    </MenuCheckboxItem>
                  ))}
                </MenuGroup>
              </>
            ) : null}
          </>
        ) : null}
        <MenuSeparator />
        {selection.enabled ? (
          <MenuItem
            closeOnClick={false}
            disabled={!organizeNow.allowed || organizeNow.busy || overview.data?.running === true}
            onClick={() => void organizeNow.run()}
          >
            <span className="min-w-0 flex-1">
              <T>Organize now</T>
            </span>
            {overview.data ? (
              <MenuItemDetail>
                {gt`${{ count: overview.data.pendingCount }} to organize`}
              </MenuItemDetail>
            ) : null}
          </MenuItem>
        ) : null}
        {props.projectId === null || (!selection.enabled && data.isProjectDefault) ? null : (
          <MenuItem
            disabled={data.isProjectDefault}
            closeOnClick={false}
            onClick={() => void save({ enabled: selection.enabled, categories: selected }, true)}
          >
            {data.isProjectDefault ? <T>Project default</T> : <T>Set as project default</T>}
          </MenuItem>
        )}
        <MenuItem onClick={() => void navigate({ to: "/knowledge" })}>
          <T>Manage knowledge</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
