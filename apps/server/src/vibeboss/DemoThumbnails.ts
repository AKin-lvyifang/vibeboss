import { demoVersionPagePath, demoVersionThumbnailPath } from "@t3tools/contracts/vibebossDemo";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { captureHtmlScreenshot } from "../htmlRender/headlessChrome.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import { sandboxDisabled } from "../preview/PreviewBrowserHost.ts";
import { forkParked } from "../serverActivation.ts";
import {
  directoryExists,
  readPage,
  refuse,
  thumbnailResource,
  usesColorScheme,
} from "./DemoFiles.ts";
import * as Library from "./DemoLibrary.ts";
import type { Panel } from "./DemoSlots.ts";

const DEMO_THUMBNAIL_WIDTH = 800;

export const captureInput = Effect.fn("DemoThumbnails.captureInput")(function* (
  p: Panel,
  id: string,
  mobile: boolean,
) {
  const page = p.path.join(p.root, demoVersionPagePath(p.threadId, id));
  const folder = p.path.dirname(page);
  if (!(yield* directoryExists(p, folder))) return yield* refuse("Missing Demo files.");
  const html = yield* readPage(p, page);
  return {
    html,
    width: mobile ? 390 : DEMO_THUMBNAIL_WIDTH,
    appearance: "light" as const,
    urlFragment: "",
    thumbnail: {
      captureDark: yield* usesColorScheme(p, folder, html),
      resource: (url: string) => thumbnailResource(p, folder, url),
    },
  };
});
export type CaptureInput = Effect.Success<ReturnType<typeof captureInput>>;

interface Job {
  panel: Panel;
  id: string;
  mobile: boolean;
  key: string;
}

const store = Effect.fn("DemoThumbnails.store")(function* (
  p: Panel,
  relativePath: string,
  png: string,
) {
  const file = p.path.join(p.root, relativePath);
  const temp = yield* p.fs.makeTempFileScoped({
    directory: p.path.dirname(file),
    prefix: ".thumb-",
  });
  yield* p.fs.writeFile(temp, Buffer.from(png, "base64"));
  yield* p.fs.rename(temp, file);
}, Effect.scoped);

export const startQueue = Effect.fn("DemoThumbnails.startQueue")(function* <E, R>(
  db: Panel["db"],
  capture: (input: CaptureInput) => Effect.Effect<{ png: string; darkPng?: string }, E, R>,
) {
  const queue = yield* Queue.unbounded<Job>();
  const pending = new Set<string>();
  Library.thumbnailWorkers.set(db, (panel, id, mobile) => {
    const key = panel.path.join(panel.folder, id);
    if (pending.has(key)) return;
    pending.add(key);
    Queue.offerUnsafe(queue, { panel, id, mobile, key });
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => Library.thumbnailWorkers.delete(db)));
  const run = Effect.fn("DemoThumbnails.run")(function* ({ panel: p, id, mobile }: Job) {
    // Chrome is slow. Hold the panel lock only while publishing the result.
    const result = yield* captureInput(p, id, mobile).pipe(
      Effect.flatMap(capture),
      // The first draft after an install or update can arrive before the browser. Each try waits.
      Effect.retry({ while: Schema.is(PreviewBrowser.PreviewBrowserInstallingError) }),
      Effect.result,
    );
    yield* Library.locked(
      p.folder,
      Effect.gen(function* () {
        const state = yield* Library.load(p);
        const meta = yield* Library.readMeta(p, id);
        const shot = result._tag === "Success" ? result.success : undefined;
        const thumbnailPath = demoVersionThumbnailPath(p.threadId, id);
        const darkThumbnailPath = demoVersionThumbnailPath(p.threadId, id, "dark");
        const ready = shot && (yield* Effect.isSuccess(store(p, thumbnailPath, shot.png)));
        const darkReady =
          ready &&
          shot.darkPng &&
          (yield* Effect.isSuccess(store(p, darkThumbnailPath, shot.darkPng)));
        yield* Library.updateMeta(p, {
          ...meta,
          thumbnail: ready ? "ready" : "failed",
          ...(ready ? { thumbnailPath } : {}),
          ...(darkReady ? { darkThumbnailPath } : {}),
        });
        yield* Library.save(p, { ...state, metadataRevision: (state.metadataRevision ?? 0) + 1 });
      }),
    );
  });
  yield* forkParked(
    Stream.fromQueue(queue).pipe(
      Stream.runForEach((job) =>
        run(job).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Could not save Demo thumbnail", cause)),
          Effect.ensuring(Effect.sync(() => pending.delete(job.key))),
        ),
      ),
    ),
  );
});

export const start = Effect.fn("DemoThumbnails.start")(function* (db: Panel["db"]) {
  const browser = Context.get(
    yield* Layer.build(PreviewBrowser.layer),
    PreviewBrowser.PreviewBrowser,
  );
  const noSandbox = sandboxDisabled(yield* HostProcess.Environment);
  yield* startQueue(
    db,
    Effect.fn("DemoThumbnails.capture")(function* (input: CaptureInput) {
      return yield* captureHtmlScreenshot({
        ...input,
        executable: yield* browser.executable,
        noSandbox,
      });
    }),
  );
});
