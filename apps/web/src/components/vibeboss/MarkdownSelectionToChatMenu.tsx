import type { ContextMenuItem } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";
import { useRef, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { nextFileCommentId } from "~/components/files/fileCommentAnnotations";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { readLocalApi } from "~/localApi";
import {
  desktopContextMenuExtraAvailable,
  offerDesktopContextMenuItem,
} from "./desktopContextMenuExtra";
import {
  type AddMarkdownSelectionToChat,
  buildMarkdownSelectionExcerpt,
  readSelectionTextWithin,
} from "./markdownSelectionQuote";

/**
 * Right-click on selected rendered Markdown offers Add to chat. On desktop it joins the native
 * menu; a web page cannot add to the browser's menu, so web shows its own with Add to chat and Copy.
 */
export function MarkdownSelectionToChatMenu(props: {
  readonly path: string;
  readonly contents: string;
  readonly onAddSelectionToChat: AddMarkdownSelectionToChat | undefined;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const { path, contents, onAddSelectionToChat } = props;
  // macOS selects the word under a right-click on mousedown, so keep what was selected before it.
  const selectionBeforeRightClick = useRef<{ text: string | null } | null>(null);
  const onMouseDownCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    selectionBeforeRightClick.current =
      event.button === 2 ? { text: readSelectionTextWithin(event.currentTarget) } : null;
  };
  const onContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const before = selectionBeforeRightClick.current;
    selectionBeforeRightClick.current = null;
    if (!onAddSelectionToChat || event.defaultPrevented) return;
    const text = readSelectionTextWithin(event.currentTarget);
    if (text === null) return;
    const source = contextMenuSourceOf(event);
    // A click outside the selection can replace it with a different word on macOS.
    if (source === "mouse" && before !== null && before.text !== text) return;
    const addToChat = () => {
      const excerpt = buildMarkdownSelectionExcerpt({
        id: nextFileCommentId(),
        filePath: path,
        contents,
        selectedText: text,
      });
      if (excerpt) onAddSelectionToChat(excerpt);
    };
    const label = m(msg("Add to chat"));
    if (desktopContextMenuExtraAvailable(event.currentTarget.ownerDocument.defaultView)) {
      offerDesktopContextMenuItem(label, addToChat);
      return;
    }
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    const items: ContextMenuItem<"add-to-chat" | "copy">[] = [
      { id: "add-to-chat", label },
      { id: "copy", label: m(msg("Copy")) },
    ];
    void api.contextMenu
      .show(items, { x: event.clientX, y: event.clientY }, source)
      .then((clicked) => {
        if (clicked === "add-to-chat") addToChat();
        if (clicked === "copy") return writeTextToClipboard(text);
        return undefined;
      })
      .catch(() => undefined);
  };
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onMouseDownCapture={onMouseDownCapture}
      onContextMenu={onContextMenu}
    >
      {props.children}
    </div>
  );
}
