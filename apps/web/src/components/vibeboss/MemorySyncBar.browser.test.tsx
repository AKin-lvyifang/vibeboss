import type { MergedProjectFolder } from "@t3tools/client-runtime/state/vibeboss-project-folders";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SyncHistory, SyncState } from "@t3tools/contracts/vibebossSync";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import { vibeBossEnvironment } from "~/state/vibeboss";
import { render } from "../../../test/render";
import { MemorySyncBar } from "./MemorySyncBar";

const here = EnvironmentId.make("here");
const record = {
  recordId: "one",
  at: "2026-12-29T10:00:00.000Z",
  action: "updated",
  source: here,
  restorable: false,
  item: { kind: "projectMemory", pairId: "notes", path: "current.md" },
} as const;
const folder = { name: "Notes", machine: "Laptop", key: "local" } as MergedProjectFolder;
const bar = (historyVersion: string, pairId = "notes", environmentId = here) => (
  <MemorySyncBar
    folders={[folder]}
    selected={folder}
    onSelect={() => {}}
    state={{ environmentId, historyVersion } as SyncState}
    sync={{ status: "synced", pairId, issue: null }}
  />
);

it("stops after three pages when other projects fill the recent history", async () => {
  const requests: number[] = [];
  const pages = Atom.family((index: number) =>
    Atom.make(() => {
      requests.push(index);
      return AsyncResult.success<SyncHistory>({
        entries: Array.from({ length: 100 }, (_, i) => ({
          ...record,
          recordId: `${index}-${i}`,
          item: { ...record.item, pairId: "other" },
        })),
        nextCursor: index < 4 ? String(index + 1) : null,
      });
    }),
  );
  using history = vi
    .spyOn(vibeBossEnvironment.sync, "history")
    .mockImplementation(({ input }) => pages(Number(input.cursor ?? 1)));

  await using screen = await render(bar("v1"));
  expect(requests).toEqual([1, 2, 3]);
  expect(history.mock.calls.every(([{ input }]) => input.limit === 100)).toBe(true);
  expect(screen.container.querySelector("time")).toBeNull();
});

it("holds the time while refreshing only the same environment and project pair", async () => {
  const loaded = Atom.make(
    AsyncResult.success<SyncHistory>({ entries: [record], nextCursor: null }),
  );
  const pending = Atom.make(AsyncResult.initial<SyncHistory>(true));
  const empty = Atom.make(AsyncResult.success<SyncHistory>({ entries: [], nextCursor: null }));
  using _history = vi
    .spyOn(vibeBossEnvironment.sync, "history")
    .mockImplementation(({ input }) =>
      input.version === "v1" ? loaded : input.version === "empty" ? empty : pending,
    );

  await using screen = await render(bar("v1"));
  const time = () => screen.container.querySelector("time")?.dateTime;
  expect(time()).toBe(record.at);
  await screen.rerender(bar("v2"));
  expect(time()).toBe(record.at);
  await screen.rerender(bar("v2", "different"));
  expect(time()).toBeUndefined();
  await screen.rerender(bar("v1"));
  await screen.rerender(bar("v2", "notes", EnvironmentId.make("away")));
  expect(time()).toBeUndefined();
  await screen.rerender(bar("v1"));
  await screen.rerender(bar("empty"));
  expect(time()).toBeUndefined();
});
