import { expect, it, vi } from "vite-plus/test";
import { createPluginMounts } from "./pluginMounts";

it("holds new requests until reconnection without replaying an interrupted write", async () => {
  const mounts = createPluginMounts();
  const close = vi.fn();
  mounts.activate("old", "v1", close);
  const sent = await mounts.acquire("v1");
  mounts.suspend();
  const waiting = mounts.acquire("v1");
  sent?.release();
  mounts.suspend();
  expect(close).not.toHaveBeenCalled();
  mounts.activate("reconnected", "v1", close);
  const next = await waiting;
  expect(next?.mountId).toBe("reconnected");
  next?.release();
  mounts.clear();
  expect(close).toHaveBeenCalledTimes(1);
});

it("cancels offline requests on exit or plugin upgrade", async () => {
  const mounts = createPluginMounts();
  mounts.suspend();
  const leaving = mounts.acquire("v1");
  mounts.clear();
  mounts.activate("other", "v1", vi.fn());
  expect(await leaving).toBeUndefined();
  mounts.suspend();
  const updating = mounts.acquire("v1");
  mounts.activate("updated", "v2", vi.fn());
  expect(await updating).toBeUndefined();
  expect((await mounts.acquire("v2"))?.mountId).toBe("updated");
});

it("switches new requests immediately and drains calls before closing each plugin mount", async () => {
  const mounts = createPluginMounts();
  const closed: string[] = [];
  mounts.activate("first", "v1", () => closed.push("first"));
  const saving = await mounts.acquire("v1");
  const reading = await mounts.acquire("v1");
  mounts.activate("second", "v1", () => closed.push("second"));
  const next = await mounts.acquire("v1");
  expect(next?.mountId).toBe("second");
  reading?.release();
  expect(closed).toEqual([]);
  mounts.clear();
  expect(await mounts.acquire("v1")).toBeUndefined();
  next?.release();
  expect(closed).toEqual(["second"]);
  saving?.release();
  expect(closed).toEqual(["second", "first"]);
});

it("bounds hung calls only after exit and lets slow writes finish first", async () => {
  vi.useFakeTimers();
  try {
    const mounts = createPluginMounts();
    const closed: string[] = [];
    const calls = await Promise.all(
      ["old", "saving", "current"].map((id) => {
        mounts.activate(id, "v1", () => closed.push(id));
        return mounts.acquire("v1");
      }),
    );
    vi.advanceTimersByTime(10_000);
    expect(closed).toEqual([]);

    mounts.clear();
    vi.advanceTimersByTime(1_250);
    calls[1]?.release();
    expect(closed).toEqual(["saving"]);
    mounts.activate("reopened", "v1", () => closed.push("reopened"));
    vi.advanceTimersByTime(750);
    expect(closed).toEqual(["saving", "old", "current"]);
    calls[0]?.release();
    calls[2]?.release();
    mounts.clear();
    expect(closed).toEqual(["saving", "old", "current", "reopened"]);
  } finally {
    vi.useRealTimers();
  }
});
