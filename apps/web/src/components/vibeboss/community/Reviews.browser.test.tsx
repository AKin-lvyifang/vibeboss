import type {
  CommunityCommand,
  CommunityReview,
  CommunityReviews,
} from "@t3tools/contracts/vibebossCommunity";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../../test/render";
import { FeedbackContext, type Feedback } from "./feedback";
import { Reviews } from "./Reviews";

const item = "plugin:example.table";
const digest = "a".repeat(64);
const row: CommunityReview = {
  id: 14,
  alias: "Reader",
  stars: 4,
  text: "Useful tables",
  updated: 1700000000000,
  rev: 7,
};
const first: CommunityReviews = {
  score: 4,
  count: 1,
  stars: [0, 0, 0, 1, 0],
  rows: [row],
  nextCursor: null,
};
const view = (api: Feedback) => (
  <FeedbackContext value={api}>
    <Reviews item={item} name="Tables" plugin />
  </FeedbackContext>
);
const button = (name: string) => page.getByRole("button", { name, exact: true });

it("paginates without a desktop bridge and never exposes account actions", async () => {
  await using screen = await render(
    view({
      stats: {},
      read: async ({ cursor }) =>
        cursor
          ? { ...first, rows: [{ ...row, id: 15, text: "Second page" }] }
          : { ...first, nextCursor: "older" },
    }),
  );
  await expect.element(screen.getByText("Useful tables")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Write review");
  expect(screen.container.textContent).not.toContain("Report");
  await button("Next page").click();
  await expect.element(screen.getByText("Second page")).toBeVisible();
  await button("Previous page").click();
  await expect.element(screen.getByText("Useful tables")).toBeVisible();
});

it("keeps a rejected draft, edits the saved revision and removes only the author's review", async () => {
  let me: CommunityReview | null = null;
  let revision = 0;
  const calls: CommunityCommand[] = [];
  const api: Feedback = {
    stats: {},
    read: async () => ({
      ...first,
      rows: me ? [me] : [],
      score: me?.stars ?? null,
      count: me ? 1 : 0,
    }),
    desktop: async (command) => {
      if (command.type === "mine")
        return {
          type: "mine",
          review: me,
          revision,
          hidden: false,
          reportedItem: false,
          reportedReviews: [],
        };
      calls.push(command);
      if (command.type === "report" || calls.length === 1)
        return { type: "error", reason: "offline" };
      revision++;
      me =
        command.type === "remove"
          ? null
          : { ...row, text: command.text, stars: command.stars, rev: revision };
      return { ...first, type: command.type, review: me, revision, hidden: false };
    },
  };
  await using screen = await render(view(api));
  await expect.element(screen.getByText("No reviews yet.")).toBeVisible();
  await button("Write review").click();
  await button("4 stars").click();
  const field = page.getByRole("textbox");
  await field.fill("Handles CSV");
  await button("Publish review").click();
  await expect
    .element(page.getByText("Unable to connect to the community right now."))
    .toBeVisible();
  await expect.element(field).toHaveValue("Handles CSV");
  await button("Publish review").click();
  await button("Edit review").click();
  await expect.element(field).toHaveValue("Handles CSV");
  await field.fill("Handles CSV and Excel");
  await button("Save changes").click();
  await expect.element(screen.getByText("Handles CSV and Excel")).toBeVisible();
  await button("Delete review").click();
  await button("Delete").click();
  await expect.element(screen.getByText("No reviews yet.")).toBeVisible();
  expect(calls.map((c) => ["expectedRevision" in c ? c.expectedRevision : null, c.type])).toEqual([
    [0, "review"],
    [0, "review"],
    [1, "review"],
    [2, "remove"],
  ]);
});

it("binds reports to the visible review revision or package digest", async () => {
  const calls: CommunityCommand[] = [];
  const api: Feedback = {
    stats: { [item]: { digest, version: "1", total: 4, week: 1, score: 4, count: 1 } },
    read: async () => first,
    desktop: async (command) => {
      if (command.type === "mine")
        return {
          type: "mine",
          review: null,
          revision: 0,
          hidden: false,
          reportedItem: calls.length === 2,
          reportedReviews: calls.length ? [14] : [],
        };
      calls.push(command);
      return { type: "report", status: "pending" };
    },
  };
  await using screen = await render(view(api));
  await button("Report").click();
  await page.getByRole("textbox").fill("Spam in the review");
  await button("Submit report").click();
  await expect.element(screen.getByText("Reported", { exact: true })).toBeVisible();
  await button("Report item").click();
  await page.getByRole("textbox").fill("Misleading description");
  await button("Submit report").click();
  await expect.element(screen.getByText("Report submitted for review.")).toBeVisible();
  expect(calls[0]).toMatchObject({ item, targetType: "review", reviewId: 14, revision: 7 });
  expect(calls[1]).toMatchObject({ item, targetType: "item", revision: digest });
});
