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
import { ImagePendingDots } from "./VibeBossImagePendingDots";
import { toastManager } from "../ui/toast";
import { type TimelineRow, TimelineRowCtx } from "./timelineRowContext";

function useGeneratedImageUrl(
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
function GeneratedImageDialog({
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
  const files = useGeneratedImageFiles(environmentId, image, src);
  const media = files.media;
  const { copyToClipboard, isCopied } = useCopyToClipboard();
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
                className="max-h-[50vh] w-full rounded-lg border object-contain"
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
                <T>Generation time</T>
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
                onClick={() => void files.run(media.copyImage, gt`Could not copy image`)}
              >
                <CopyIcon />
                <T>Copy image</T>
              </Button>
              {files.revealLabel !== undefined ? (
                <Button onClick={files.reveal}>
                  <FolderOpenIcon />
                  {files.revealLabel}
                </Button>
              ) : (
                <Button disabled={!media.canReadMedia} onClick={files.save}>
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

/**
 * Where the file can be opened: the host's file manager when this client runs on it, otherwise a
 * download through the asset URL, which also works over a remote connection.
 */
function useGeneratedImageFiles(
  environmentId: EnvironmentId,
  image: GeneratedImageDetails,
  src: string | null,
) {
  const gt = useGT();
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
  const fileMenu = useFileContextMenu(environmentId);
  const run = async (action: () => Promise<void>, failure: string) => {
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
  const savedPath = image.savedPath;
  return {
    media,
    run,
    revealLabel: savedPath === undefined ? undefined : fileMenu.capabilities.revealLabel,
    reveal: () => {
      if (savedPath === undefined) return;
      void fileMenu.activate("reveal-in-folder", {
        environmentId,
        filePath: savedPath,
        workspaceRoot: undefined,
      });
    },
    save: () => void run(media.save, gt`Could not save image`),
  };
}

function GeneratedImageFileButton({
  environmentId,
  image,
}: {
  readonly environmentId: EnvironmentId;
  readonly image: GeneratedImageDetails;
}) {
  const gt = useGT();
  const src = useGeneratedImageUrl(environmentId, image.attachment);
  const files = useGeneratedImageFiles(environmentId, image, src);
  return files.revealLabel !== undefined ? (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      aria-label={files.revealLabel}
      title={files.revealLabel}
      onClick={files.reveal}
    >
      <FolderOpenIcon />
    </Button>
  ) : (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      aria-label={gt`Download`}
      title={gt`Download`}
      disabled={!files.media.canReadMedia}
      onClick={files.save}
    >
      <DownloadIcon />
    </Button>
  );
}

/** A clickable preview of a generated image that opens {@link GeneratedImageDialog}. */
export function GeneratedImageButton({
  environmentId,
  image,
  className,
  fadeIn = false,
  onSettled,
}: {
  readonly environmentId: EnvironmentId;
  readonly image: GeneratedImageDetails;
  readonly className: string;
  /** Fade the image in once it has loaded or failed to load. */
  readonly fadeIn?: boolean;
  readonly onSettled?: () => void;
}) {
  const gt = useGT();
  const src = useGeneratedImageUrl(environmentId, image.attachment);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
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
            className={
              fadeIn
                ? `${className} transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`
                : className
            }
            onLoad={
              fadeIn
                ? () => {
                    setLoaded(true);
                    onSettled?.();
                  }
                : undefined
            }
            onError={
              fadeIn
                ? () => {
                    setLoaded(true);
                    onSettled?.();
                  }
                : undefined
            }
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
function ImageGenerationCard({
  environmentId,
  state,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: GeneratedImageState;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  // A card that was waiting keeps its whole pending look until the image settles, so the card
  // changes size once; one loaded from history shows the image at once.
  const [waited] = useState(state.status === "pending");
  const [imageSettled, setImageSettled] = useState(false);
  const holdingDots = state.status === "succeeded" && waited && !imageSettled;
  const showsPending = state.status === "pending" || holdingDots;
  const model = state.status === "pending" || holdingDots ? undefined : state.model;
  const elapsedMs = state.status === "pending" || holdingDots ? undefined : state.elapsedMs;
  return (
    <div className="w-fit min-w-72 max-w-md overflow-hidden rounded-lg border bg-card">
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
        {showsPending ? (
          <span className="inline-flex items-center gap-1.5 text-xs">
            <Spinner tone="muted" />
            <T>Generating</T>
          </span>
        ) : elapsedMs !== undefined ? (
          <span className="text-xs tabular-nums">
            {gt`${{ seconds: formatElapsed(elapsedMs) }} s`}
          </span>
        ) : null}
        {state.status === "succeeded" && !holdingDots ? (
          <GeneratedImageFileButton environmentId={environmentId} image={state} />
        ) : null}
      </div>
      <div className="relative px-3 pb-3">
        {showsPending ? (
          <ImagePendingDots
            environmentId={environmentId}
            startedAtMs={state.status === "pending" ? state.startedAtMs : undefined}
            still={holdingDots}
          />
        ) : null}
        {state.status === "pending" ? null : state.status === "succeeded" ? (
          <div
            className={
              holdingDots ? "pointer-events-none invisible absolute inset-x-3 top-0" : undefined
            }
          >
            <GeneratedImageButton
              environmentId={environmentId}
              image={state}
              className="h-auto max-h-80 w-auto max-w-full rounded-lg border object-contain"
              fadeIn={waited}
              onSettled={() => setImageSettled(true)}
            />
          </div>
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
