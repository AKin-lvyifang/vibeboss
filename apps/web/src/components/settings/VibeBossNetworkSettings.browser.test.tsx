import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { VibeBossNetworkSettingsPanel } from "./VibeBossNetworkSettings";

const update = vi.hoisted(() => vi.fn());
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: () => DEFAULT_UNIFIED_SETTINGS as never,
  useUpdateScopedSettings: () => update,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsPageContainer: ({ children }) => <div>{children}</div>,
  SettingsRow: ({ control }) => <div>{control}</div>,
}));
vi.mock(import("./VibeBossClaudeEgressSettings"), () => ({ ClaudeEgressSettings: () => <></> }));

it("keeps an invalid custom address in the form and sends a single valid mode and address patch", async () => {
  await using screen = await render(<VibeBossNetworkSettingsPanel />);
  await screen.getByRole("combobox").click();
  await page.getByRole("option", { name: "Custom proxy" }).click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(update).not.toHaveBeenCalled();
  const address = page.getByRole("textbox", { name: "Proxy address" });
  await address.fill("invalid");
  await userEvent.keyboard("{Enter}");
  await expect.element(address).toHaveValue("invalid");
  expect(update).not.toHaveBeenCalled();
  await address.fill("http://127.0.0.1:8118");
  await userEvent.keyboard("{Enter}");
  expect(update.mock.calls).toEqual([
    [{ networkEgressMode: "proxy", networkEgressProxyUrl: "http://127.0.0.1:8118" }],
  ]);
});
