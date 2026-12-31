import { expect, it, vi } from "vite-plus/test";
import { createPluginMounts } from "./pluginMounts";

it("switches new requests immediately and drains calls before closing each plugin mount", () => {
  const mounts = createPluginMounts();
  const closed: string[] = [];
  mounts.activate("first", () => closed.push("first"));
  const saving = mounts.acquire();
  const reading = mounts.acquire();
  mounts.activate("second", () => closed.push("second"));
  const next = mounts.acquire();
  expect(next?.mountId).toBe("second");
  reading?.release();
  expect(closed).toEqual([]);
  mounts.clear();
  expect(mounts.acquire()).toBeUndefined();
  next?.release();
  expect(closed).toEqual(["second"]);
  saving?.release();
  expect(closed).toEqual(["second", "first"]);
});

it("bounds hung calls only after exit and lets slow writes finish first", () => {
  vi.useFakeTimers();
  try {
    const mounts = createPluginMounts();
    const closed: string[] = [];
    const calls = ["old", "saving", "current"].map((id) => {
      mounts.activate(id, () => closed.push(id));
      return mounts.acquire();
    });
    vi.advanceTimersByTime(10_000);
    expect(closed).toEqual([]);

    mounts.clear();
    vi.advanceTimersByTime(1_250);
    calls[1]?.release();
    expect(closed).toEqual(["saving"]);
    mounts.activate("reopened", () => closed.push("reopened"));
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
