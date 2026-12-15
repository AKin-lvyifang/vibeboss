import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Electron from "electron";

import {
  VIBEBOSS_CONTEXT_MENU_EXTRA_ACCEPT_CHANNEL,
  VIBEBOSS_CONTEXT_MENU_EXTRA_QUERY_CHANNEL,
  VIBEBOSS_CONTEXT_MENU_EXTRA_REPLY_CHANNEL,
} from "../ipc/channels.ts";

// The renderer answers within a frame; a renderer that never answers must not hold the menu back.
const REPLY_TIMEOUT = Duration.millis(300);
const LABEL_MAX_CHARS = 200;

interface PendingQuery {
  readonly contents: Electron.WebContents;
  readonly resolve: (extra: { id: number; label: string } | null) => void;
}

const pending = new Map<number, PendingQuery>();
let nextRequestId = 1;
let listening = false;

function readExtra(value: unknown): { id: number; label: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, label } = value as { id?: unknown; label?: unknown };
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  if (typeof label !== "string" || label.trim().length === 0) return null;
  return { id, label: label.slice(0, LABEL_MAX_CHARS) };
}

function listen(): void {
  if (listening) return;
  listening = true;
  Electron.ipcMain.on(VIBEBOSS_CONTEXT_MENU_EXTRA_REPLY_CHANNEL, (event, payload: unknown) => {
    if (typeof payload !== "object" || payload === null) return;
    const { requestId, extra } = payload as { requestId?: unknown; extra?: unknown };
    if (typeof requestId !== "number") return;
    const query = pending.get(requestId);
    // Only the contents that was asked may answer, and only once.
    if (!query || query.contents !== event.sender) return;
    pending.delete(requestId);
    query.resolve(readExtra(extra));
  });
}

type ContextMenuExtra = { id: number; label: string } | null;

function extraItems(
  contents: Electron.WebContents,
  extra: ContextMenuExtra,
): Electron.MenuItemConstructorOptions[] {
  if (extra === null) return [];
  return [
    {
      label: extra.label,
      click: () => {
        if (!contents.isDestroyed()) {
          contents.send(VIBEBOSS_CONTEXT_MENU_EXTRA_ACCEPT_CHANNEL, extra.id);
        }
      },
    },
    { type: "separator" },
  ];
}

/**
 * Items the app renderer adds above the native context menu, such as Add to chat for selected
 * rendered Markdown. Each menu asks once and the renderer hands over its offer, so an offer from
 * an earlier right-click can never appear on a later menu.
 */
export function vibebossContextMenuExtraItems(
  contents: Electron.WebContents,
  params: Electron.ContextMenuParams,
  isBrowserContents: boolean,
): Effect.Effect<Electron.MenuItemConstructorOptions[]> {
  if (isBrowserContents || params.selectionText.trim().length === 0 || contents.isDestroyed()) {
    return Effect.succeed([]);
  }
  listen();
  const requestId = nextRequestId++;
  return Effect.callback<ContextMenuExtra>((resume) => {
    pending.set(requestId, { contents, resolve: (extra) => resume(Effect.succeed(extra)) });
    contents.send(VIBEBOSS_CONTEXT_MENU_EXTRA_QUERY_CHANNEL, requestId);
    return Effect.sync(() => {
      pending.delete(requestId);
    });
  }).pipe(
    Effect.timeoutOption(REPLY_TIMEOUT),
    Effect.map((extra) => extraItems(contents, Option.getOrNull(extra))),
  );
}
