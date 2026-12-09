import type { DesktopBridge, VibeBossWhatsNew } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { VibeBossWhatsNewDialog } from "./VibeBossWhatsNewDialog";

const WHATS_NEW: VibeBossWhatsNew = {
  version: "0.1.60",
  releasedAt: "2026-12-09T10:33:29Z",
  notes: {
    zh: {
      title: "新建项目按 Enter 直接创建",
      items: ["**新建项目按 Enter 就能创建。** 输入名称按 Enter。"],
    },
    en: {
      title: "Press Enter to create a project",
      items: ["**Press Enter to create.** Type a name."],
    },
  },
};

function stubBridge(whatsNew: VibeBossWhatsNew | null) {
  const markSeen = vi.fn(async (_version: string) => undefined);
  window.desktopBridge = {
    getVibeBossWhatsNew: async () => whatsNew,
    markVibeBossWhatsNewSeen: markSeen,
  } as unknown as DesktopBridge;
  return {
    markSeen,
    [Symbol.dispose]: () => {
      delete (window as { desktopBridge?: DesktopBridge }).desktopBridge;
    },
  };
}

describe("VibeBossWhatsNewDialog", () => {
  it("shows only the UI language's notes and records the version on Enter", async () => {
    using bridge = stubBridge({ ...WHATS_NEW, skippedReleaseCount: 2 });
    await using _screen = await render(<VibeBossWhatsNewDialog />, { locale: "zh" });

    await expect
      .element(page.getByRole("heading", { name: "新建项目按 Enter 直接创建" }))
      .toBeVisible();
    await expect.element(page.getByText("新建项目按 Enter 就能创建。")).toBeVisible();
    await expect.element(page.getByText("Press Enter to create.")).not.toBeInTheDocument();
    await expect.element(page.getByText("另有 2 个版本的更新")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "知道了" })).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(bridge.markSeen).toHaveBeenCalledWith("0.1.60");
  });

  it("renders nothing when the desktop shell has nothing to show", async () => {
    using _bridge = stubBridge(null);
    await using _screen = await render(<VibeBossWhatsNewDialog />);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
});
