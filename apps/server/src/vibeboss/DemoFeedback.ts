import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import {
  demoVersionPagePath,
  VIBEBOSS_DEMO_ALL_SLOTS,
  type DemoAdoption,
  type VibeBossDemoAdoptInput,
  type VibeBossDemoAnnotateInput,
  type VibeBossDemoVersion,
} from "@t3tools/contracts/vibebossDemo";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import {
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import * as Library from "./DemoLibrary.ts";
import type { Panel } from "./DemoSlots.ts";

export type AdoptTaskCard = (input: {
  taskCardId: string;
  threadId: ThreadId;
  adoption: DemoAdoption;
  message: string;
}) => Effect.Effect<void, VibeBossError>;

type Send = (
  text: string,
  attachments: readonly ChatImageAttachment[],
) => Effect.Effect<void, VibeBossError>;
const label = (version: VibeBossDemoVersion) => `第 ${version.draftNumber} 稿 v${version.seq}`;

export const record = Effect.fn("DemoFeedback.record")(
  function* (
    p: Panel,
    input: VibeBossDemoAdoptInput | VibeBossDemoAnnotateInput,
    send: Send,
    adoptTaskCard?: AdoptTaskCard,
  ) {
    const state = yield* Library.load(p);
    const { requestId, versionId, threadId } = input;
    const duplicate = (entry: { requestId: string }) => entry.requestId === requestId;
    if (state.adoptions.some(duplicate) || state.annotations.some(duplicate))
      return yield* Library.snapshot(p, state);
    const version = yield* Library.readMeta(p, versionId).pipe(
      Effect.mapError(
        (cause) => new VibeBossError({ detail: "在这个会话里找不到该 Demo 版本。", cause }),
      ),
    );
    const ids = Library.positions(state);
    const slot = input.slot ?? VIBEBOSS_DEMO_ALL_SLOTS[ids.indexOf(versionId)];
    if (!slot) return yield* new VibeBossError({ detail: "这版 Demo 已移出面板，请重新选择。" });
    const now = DateTime.formatIso(yield* DateTime.now);
    const source = `第 ${slot} 格　${version.agent} 的${label(version)}\n${demoVersionPagePath(threadId, versionId)}`;
    const next = { ...state, metadataRevision: (state.metadataRevision ?? 0) + 1 };
    if ("points" in input) {
      const { points, screenshot } = input;
      if (
        screenshot &&
        parseThreadSegmentFromAttachmentId(screenshot.id) !==
          toSafeThreadAttachmentSegment(threadId)
      )
        return yield* new VibeBossError({ detail: "请将标注截图上传到做这一稿的会话。" });
      const notes = points.map(({ x, y, text }, i) => `${i + 1}. (${x}%, ${y}%) ${text}`);
      yield* send(["Demo 标注", source, ...notes].join("\n"), screenshot ? [screenshot] : []);
      next.annotations = [
        ...state.annotations,
        { versionId, requestId, slot, points, count: points.length, createdAt: now },
      ];
    } else {
      const { taskCardId } = version;
      const others = (yield* Effect.forEach(
        ids.filter((id): id is string => id !== null && id !== versionId),
        (id) => Library.readMeta(p, id),
      )).filter((v) => v.taskCardId === taskCardId);
      const adoption: DemoAdoption = {
        versionId,
        requestId,
        slot,
        text: input.text ?? "",
        adoptedAt: now,
        rejectedVersionIds: others.map((v) => v.id),
        ...(taskCardId ? { taskCardId } : {}),
      };
      const previous = state.adoptions.findLast((a) => a.taskCardId === taskCardId);
      const action = previous && previous.versionId !== versionId ? "改为采用" : "采用";
      const message = [
        `${action}第 ${version.draftNumber} 稿。${adoption.text}`,
        source,
        `未采用：${others.map(label).join("，") || "无"}`,
      ].join("\n");
      if (taskCardId && adoptTaskCard)
        yield* adoptTaskCard({ taskCardId, threadId, adoption, message });
      else yield* send(message, []);
      next.adoptions = [...state.adoptions, adoption];
    }
    yield* Library.save(p, next);
    return yield* Library.snapshot(p, next);
  },
  (effect, p) => Library.locked(p.folder, effect),
);
