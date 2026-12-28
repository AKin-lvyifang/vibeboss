import { expect, it, vi } from "vite-plus/test";

import { scheduleStoreUpdateChecks } from "./storeUpdateChecks";

it("skips the launch check and does not subscribe to foreground checks when stores are disabled", async () => {
  const check = vi.fn(async () => {});
  const whenLaunchSettled = vi.fn(async () => {});
  const subscribeAppActive = vi.fn(() => () => {});

  const dispose = scheduleStoreUpdateChecks({ check, whenLaunchSettled, subscribeAppActive });
  await Promise.resolve();
  dispose();

  expect(whenLaunchSettled).not.toHaveBeenCalled();
  expect(subscribeAppActive).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
});
