import { expect, it } from "vite-plus/test";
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
