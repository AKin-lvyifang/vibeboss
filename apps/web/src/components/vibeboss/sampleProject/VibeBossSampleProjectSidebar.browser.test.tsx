import "~/index.css";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ToastProvider } from "~/components/ui/toast";
import {
  __resetClientSettingsPersistenceForTests,
  persistClientSettingsUpdate,
} from "~/hooks/useSettings";
import { render } from "../../../../test/render";
import { VibeBossSampleProjectSidebar } from "./VibeBossSampleProjectSidebar";

it("removes the sample project from its row and brings it back with Undo", async () => {
  __resetClientSettingsPersistenceForTests();
  using _settings = { [Symbol.dispose]: __resetClientSettingsPersistenceForTests };
  await persistClientSettingsUpdate((current) => ({
    ...current,
    onboardingCompletedAt: "2026-12-29T00:00:00.000Z",
    sampleProjectHidden: false,
  }));
  await using _screen = await render(
    <ToastProvider>
      <div style={{ width: 280 }}>
        <VibeBossSampleProjectSidebar />
      </div>
    </ToastProvider>,
    { locale: "zh" },
  );
  const project = page.getByRole("button", { name: "新手示范项目", exact: true });
  await userEvent.hover(project);
  await userEvent.click(page.getByRole("button", { name: "删除示范项目" }));
  await expect.element(project).not.toBeInTheDocument();
  await expect.element(page.getByText("示范项目已删除")).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "撤销" }));
  await expect.element(project).toBeVisible();
});
