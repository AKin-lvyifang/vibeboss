import type { ChatImageAttachment, EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  DownloadIcon,
  FolderOpenIcon,
  ImageIcon,
  SettingsIcon,
} from "lucide-react";
import { use, useState } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { useFileContextMenu } from "../../fileContextMenu";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { type GeneratedImageState } from "../../vibebossGeneratedImages";
import { formatElapsed, imageGenerationErrorMessage } from "../../vibebossImageGenerators";
import { useMediaActions, type MediaActionSource } from "../media/MediaActions";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { type TimelineRow, TimelineRowCtx } from "./timelineRowContext";

export function useGeneratedImageUrl(
  environmentId: EnvironmentId,
  attachment: ChatImageAttachment,
): string | null {
  const [url] = useAssetUrls(environmentId, [
    {
      _tag: "attachment",
      attachmentId: attachment.id,
      fileName: attachment.name,
      mimeType: attachment.mimeType,
    },
  ]);
  return url ?? null;
}

export interface GeneratedImageDetails {
  readonly attachment: ChatImageAttachment;
  readonly model: string;
  readonly width: number;
  readonly height: number;
  readonly elapsedMs: number;
  readonly generatorLabel?: string;
  readonly prompt?: string;
  readonly savedPath?: string;
}

/** The full image with what made it: prompt, model, and where the file lives. */
export function GeneratedImageDialog({
  environmentId,
  image,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly image: GeneratedImageDetails;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const src = useGeneratedImageUrl(environmentId, image.attachment);
  const source: MediaActionSource = {
    kind: "image",
    name: image.attachment.name,
    src,
    asset: {
      environmentId,
      resource: {
        _tag: "attachment",
        attachmentId: image.attachment.id,
        fileName: image.attachment.name,
        mimeType: image.attachment.mimeType,
      },
    },
  };
  const media = useMediaActions(source);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const fileMenu = useFileContextMenu(environmentId);
  const revealLabel = fileMenu.capabilities.revealLabel;
  const runAction = async (action: () => Promise<void>, failure: string) => {
    try {
      await action();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: failure,
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };
  const model = image.generatorLabel ? `${image.model} · ${image.generatorLabel}` : image.model;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{image.attachment.name}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            {src ? (
              <img
                src={src}
                alt={image.prompt ?? image.attachment.name}
                className="max-h-[60vh] w-full rounded-lg border object-contain"
              />
            ) : (
              <div className="grid aspect-video w-full place-items-center rounded-lg border bg-muted">
                <Spinner tone="muted" />
              </div>
            )}
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
              {image.prompt ? (
                <>
                  <dt className="text-muted-foreground">
                    <T>Prompt</T>
                  </dt>
                  <dd className="whitespace-pre-wrap break-words">{image.prompt}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">
                <T>Model</T>
              </dt>
              <dd className="break-words">{model}</dd>
              <dt className="text-muted-foreground">
                <T>Size</T>
              </dt>
              <dd className="tabular-nums">
                {image.width}×{image.height}
              </dd>
              <dt className="text-muted-foreground">
                <T>Time</T>
              </dt>
              <dd className="tabular-nums">
                {gt`${{ seconds: formatElapsed(image.elapsedMs) }} s`}
              </dd>
              {image.savedPath ? (
                <>
                  <dt className="text-muted-foreground">
                    <T>Location</T>
                  </dt>
                  <dd className="flex min-w-0 items-start gap-1.5">
                    <span className="min-w-0 break-all font-mono text-xs leading-5">
                      {image.savedPath}
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Copy path`}
                      onClick={() => copyToClipboard(image.savedPath ?? "", undefined)}
                    >
                      {isCopied ? <CheckIcon /> : <CopyIcon />}
                    </Button>
                  </dd>
                </>
              ) : null}
            </dl>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={!media.canReadMedia}
                onClick={() => void runAction(media.copyImage, gt`Could not copy image`)}
              >
                <CopyIcon />
                <T>Copy image</T>
              </Button>
              {revealLabel !== undefined && image.savedPath ? (
                <Button
                  onClick={() =>
                    void fileMenu.activate("reveal-in-folder", {
                      environmentId,
                      filePath: image.savedPath ?? "",
                      workspaceRoot: undefined,
                    })
                  }
                >
                  <FolderOpenIcon />
                  {revealLabel}
                </Button>
              ) : (
                <Button
                  disabled={!media.canReadMedia}
                  onClick={() => void runAction(media.save, gt`Could not save image`)}
                >
                  <DownloadIcon />
                  <T>Download</T>
                </Button>
              )}
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** A clickable preview of a generated image that opens {@link GeneratedImageDialog}. */
export function GeneratedImageButton({
  environmentId,
  image,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly image: GeneratedImageDetails;
  readonly className: string;
}) {
  const gt = useGT();
  const src = useGeneratedImageUrl(environmentId, image.attachment);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="block cursor-zoom-in rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-label={gt`View image`}
        onClick={() => setOpen(true)}
      >
        {src ? (
          <img
            src={src}
            alt={image.prompt ?? image.attachment.name}
            width={image.width}
            height={image.height}
            className={className}
          />
        ) : (
          <span className={`grid place-items-center bg-muted ${className}`}>
            <Spinner tone="muted" />
          </span>
        )}
      </button>
      {open ? (
        <GeneratedImageDialog
          environmentId={environmentId}
          image={image}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** The chat's card for one `generate_image` call: running, the image, or why it failed. */
export function ImageGenerationCard({
  environmentId,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: GeneratedImageState;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const model = state.status === "pending" ? undefined : state.model;
  const elapsedMs = state.status === "pending" ? undefined : state.elapsedMs;
  return (
    <div className="max-w-md overflow-hidden rounded-lg border bg-card">
      <div
        className={
          state.status === "failed"
            ? "flex h-9 items-center gap-2 px-3 text-sm text-destructive"
            : "flex h-9 items-center gap-2 px-3 text-sm text-muted-foreground"
        }
      >
        <ImageIcon className="size-4 shrink-0" aria-hidden />
        <span className="font-medium text-foreground">
          <T>Generate image</T>
        </span>
        {model ? <span className="min-w-0 truncate">{model}</span> : null}
        <span className="flex-1" />
        {state.status === "pending" ? (
          <span className="inline-flex items-center gap-1.5 text-xs">
            <Spinner tone="muted" />
            <T>Generating</T>
          </span>
        ) : elapsedMs !== undefined ? (
          <span className="text-xs tabular-nums">
            {gt`${{ seconds: formatElapsed(elapsedMs) }} s`}
          </span>
        ) : null}
      </div>
      <div className="px-3 pb-3">
        {state.status === "pending" ? (
          <div className="grid aspect-video w-full place-items-center rounded-lg bg-muted text-muted-foreground">
            <ImageIcon className="size-5" aria-hidden />
          </div>
        ) : state.status === "succeeded" ? (
          <GeneratedImageButton
            environmentId={environmentId}
            image={state}
            className="h-auto max-h-80 w-full rounded-lg border object-contain"
          />
        ) : (
          <div className="grid gap-2 text-sm">
            <p role="alert" className="flex items-start gap-1.5 text-destructive">
              <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{imageGenerationErrorMessage(state.code, messages)}</span>
            </p>
            <div>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void navigate({
                    to: "/settings/providers",
                    search: { environmentId },
                    hash: "image-generators",
                  })
                }
              >
                <SettingsIcon />
                <T>Image generator settings</T>
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function GeneratedImagesTimelineRow({
  row,
}: {
  readonly row: Extract<TimelineRow, { kind: "generated-images" }>;
}) {
  const { threadRef } = use(TimelineRowCtx);
  if (!threadRef) return null;
  return (
    <div className="grid gap-2 px-0.5">
      {row.images.map((image) => (
        <ImageGenerationCard
          key={image.id}
          environmentId={threadRef.environmentId}
          state={image.state}
        />
      ))}
    </div>
  );
}
