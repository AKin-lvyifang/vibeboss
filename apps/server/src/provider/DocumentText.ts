import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { ChatAttachment } from "@t3tools/contracts";
import { extractedTextPath, hasVersionedText } from "../attachmentPaths.ts";
import { attachmentFileExtension, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  makeDocumentParser,
  MAX_DOCUMENT_BYTES,
  withParserSlot,
} from "../vibeboss/DocumentParser.ts";

// VibeBoss 0.1.99 wrote RTF v20. New extracts use v21 for Word's inserted symbols.
export const findAttachmentText = Effect.fn("DocumentText.findAttachmentText")(function* (
  fs: FileSystem.FileSystem,
  path: string,
) {
  const current = extractedTextPath(path);
  if (yield* fs.exists(current)) return { path: current, version: undefined };
  if (attachmentFileExtension(path) === ".rtf") {
    const previous = extractedTextPath(path, 20);
    if (yield* fs.exists(previous)) return { path: previous, version: 20 };
  }
});

export const resolveExtractedTextPath = Effect.fn("DocumentText.resolveExtractedTextPath")(
  function* (path: string) {
    if (!hasVersionedText(attachmentFileExtension(path))) return;
    return (yield* findAttachmentText(yield* FileSystem.FileSystem, path))?.path;
  },
  Effect.orElseSucceed(() => undefined),
);

export class DocumentText extends Context.Service<
  DocumentText,
  {
    readonly ensure: (path: string) => Effect.Effect<string | undefined>;
  }
>()("t3/provider/DocumentText") {}

export const makeAttachmentTextPreparer = Effect.fn("DocumentText.makeAttachmentTextPreparer")(
  function* () {
    const storage = yield* Effect.all({
      config: Effect.serviceOption(ServerConfig.ServerConfig),
      documents: Effect.serviceOption(DocumentText),
    }).pipe(Effect.map(Option.all));
    return (attachments: readonly ChatAttachment[]) => {
      if (Option.isNone(storage)) return Effect.void;
      const { config, documents } = storage.value;
      return Effect.forEach(
        attachments,
        (attachment) => {
          if (
            attachment.type !== "file" ||
            !hasVersionedText(attachmentFileExtension(attachment.name))
          ) {
            return Effect.void;
          }
          const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
          return path ? documents.ensure(path) : Effect.void;
        },
        { discard: true },
      );
    };
  },
);

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const parse = yield* makeDocumentParser;
  const clock = yield* Clock.Clock;
  const failed = new Map<string, number>();
  // A cancelled extraction can still be publishing while its retry runs in the other slot.
  let attempt = 0;
  const extract = Effect.fn("DocumentText.extract")(function* (path: string) {
    const extension = path.split(".").at(-1)!.toLowerCase();
    const sidecar = extractedTextPath(path);
    const existing = yield* findAttachmentText(fs, path);
    if (existing) return existing.path;
    if ((failed.get(path) ?? 0) > clock.currentTimeMillisUnsafe()) return;
    const info = yield* fs.stat(path);
    if (Number(info.size) > MAX_DOCUMENT_BYTES) return;
    const content = yield* parse(path, extension).pipe(
      Effect.tapError(({ cause }) => {
        if (failed.size >= 1024) failed.delete(failed.keys().next().value!);
        failed.set(
          path,
          cause instanceof Error && "code" in cause && cause.code === 2
            ? Infinity
            : clock.currentTimeMillisUnsafe() + 1_000,
        );
        return Effect.logWarning("Document text extraction failed.", { extension });
      }),
    );
    const pending = `${sidecar}.${attempt++}.part`;
    yield* fs
      .writeFileString(pending, content)
      .pipe(
        Effect.andThen(fs.rename(pending, sidecar)),
        Effect.ensuring(fs.remove(pending, { force: true }).pipe(Effect.ignore)),
        Effect.uninterruptible,
      );
    return sidecar;
  }, withParserSlot);
  const extracting = yield* Cache.make({ capacity: Infinity, timeToLive: 0, lookup: extract });
  const ensure = Effect.fn("DocumentText.ensure")(
    function* (path: string) {
      if (!hasVersionedText(attachmentFileExtension(path))) return;
      const existing = yield* findAttachmentText(fs, path);
      if (existing) return existing.path;
      return yield* Cache.get(extracting, path);
    },
    Effect.orElseSucceed(() => undefined),
  );
  return DocumentText.of({ ensure });
});

export const layer = Layer.effect(DocumentText, make);
