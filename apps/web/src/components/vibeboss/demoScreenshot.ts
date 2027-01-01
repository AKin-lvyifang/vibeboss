import { runAttachmentUploadCycle } from "@t3tools/client-runtime/state/attachments";
import { attachmentUploadError } from "@t3tools/client-runtime/state/attachment-uploads";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId, type ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { attachmentEnvironment } from "~/state/attachments";
import { readPreparedConnection } from "~/state/session";
import { useThreadPopoutStore } from "~/threadPopoutStore";

const UPLOAD_MS = 30_000;

/** Only the desktop app can take a picture of its own window. */
export const canCaptureDemo = () => window.desktopBridge?.captureVibeBossWindow !== undefined;

/** A picture of what `element` shows right now, in whichever window it is; null when that fails. */
export async function captureDemo(element: Element): Promise<Blob | null> {
  const view = element.ownerDocument.defaultView ?? window;
  const popout = useThreadPopoutStore.getState().popouts.find((entry) => entry.window === view);
  // A phone's page can reach past the part of the panel it scrolls in.
  const clip = element.closest("[data-demo-page]")?.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const left = Math.max(box.left, clip?.left ?? 0, 0);
  const top = Math.max(box.top, clip?.top ?? 0, 0);
  const right = Math.min(box.right, clip?.right ?? view.innerWidth, view.innerWidth);
  const bottom = Math.min(box.bottom, clip?.bottom ?? view.innerHeight, view.innerHeight);
  if (right <= left || bottom <= top) return null;
  try {
    const image = await window.desktopBridge?.captureVibeBossWindow?.({
      area: { x: left, y: top, width: right - left, height: bottom - top },
      ...(popout && { threadPopoutName: popout.name }),
    });
    return image ? new Blob([new Uint8Array(image)], { type: "image/png" }) : null;
  } catch {
    return null;
  }
}

async function postImage(url: string, image: Blob, signal: AbortSignal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": image.type },
    body: image,
    signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_MS)]),
  });
  if (!response.ok) throw new Error(String(response.status));
}

/** Uploads a picture to send with a note; nothing when it cannot be, since the note says enough. */
export async function uploadDemoScreenshot(
  environmentId: EnvironmentId,
  image: Blob,
  name: string,
): Promise<ChatImageAttachment | undefined> {
  const mimeType = "image/png";
  const result = await Effect.runPromise(
    runAttachmentUploadCycle({
      registry: appAtomRegistry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId,
      upload: { name, mimeType, sizeBytes: image.size },
      resolveUploadUrl: (relativeUrl) => {
        const connection = readPreparedConnection(environmentId);
        return connection ? resolveAssetUrl(connection.httpBaseUrl, relativeUrl) : null;
      },
      transport: (url) =>
        Effect.tryPromise({
          try: (signal) => postImage(url, image, signal),
          catch: attachmentUploadError,
        }),
    }),
  );
  return result.status === "uploaded"
    ? {
        type: "image",
        id: ChatAttachmentId.make(result.attachmentId),
        name,
        mimeType,
        sizeBytes: image.size,
      }
    : undefined;
}
