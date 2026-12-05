import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PersonalMemoryEntryLink } from "./PersonalMemoryEntryLink";
import { TasteInjectionLine } from "./TasteInjectionLine";

const REMOTE = EnvironmentId.make("remote-box");

const run = {
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  latencyMs: 1200,
  entries: [
    { id: "kept", title: "详情放右面板" },
    { id: "gone", title: null },
  ],
};

describe("TasteInjectionLine", () => {
  it("opens an entry it brought in on the Memory page of the thread's environment", async () => {
    await using screen = await render(<TasteInjectionLine environmentId={REMOTE} run={run} />);

    await userEvent.click(page.getByRole("button", { name: "Brought in 2 pitfall memories" }));
    const kept = page.getByRole("button", { name: "详情放右面板" });
    await expect.element(kept).toHaveAttribute("data-slot", "inline-button");
    await userEvent.click(kept);
    expect(screen.router?.state.location.pathname).toBe("/settings/memory");
    expect(screen.router?.state.location.search).toEqual({
      machine: REMOTE,
      tab: "taste",
      entry: "kept",
    });

    await userEvent.click(page.getByRole("button", { name: "Deleted memory" }));
    expect(screen.router?.state.location.search).toEqual({
      machine: REMOTE,
      tab: "taste",
      entry: "gone",
    });
  });
});

describe("PersonalMemoryEntryLink", () => {
  it("opens personal memory on the Memory page of the thread's environment", async () => {
    await using screen = await render(<PersonalMemoryEntryLink environmentId={REMOTE} />);

    await userEvent.click(page.getByRole("button", { name: "View" }));
    expect(screen.router?.state.location.pathname).toBe("/settings/memory");
    expect(screen.router?.state.location.search).toEqual({ machine: REMOTE, tab: "personal" });
  });
});
