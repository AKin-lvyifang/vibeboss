import type {
  CommunityCommand,
  CommunityReview,
  CommunityReviews,
} from "@t3tools/contracts/vibebossCommunity";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../../test/render";
import { FeedbackContext, type Feedback } from "./feedback";
import { Recommendation, SkillRepository } from "./Highlights";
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

it("distinguishes external references from ratings even when the same skill has both", async () => {
  const key = "skill:example";
  const voices = Array.from({ length: 6 }, (_, i) => ({
    source: "Forum",
    date: "2026-12-31",
    url: "https://example.org/posts/" + i,
    text: { zh: "留言 " + i, en: "Comment " + i },
  }));
  const read = async () => first;
  const reviews = (length: number) => (
    <FeedbackContext
      value={{
        stats: {},
        read,
        highlights: {
          format: 1,
          updatedAt: "2026-12-31T00:00:00.000Z",
          repos: {},
          items: { [key]: { voices: voices.slice(0, length) } },
        },
      }}
    >
      <Reviews item={key} name="Example" />
    </FeedbackContext>
  );
  await using screen = await render(reviews(2));
  await expect.element(screen.getByText("Useful tables")).toBeVisible();
  expect(screen.container.querySelectorAll("a")).toHaveLength(0);
  await screen.rerender(reviews(6));
  const links = screen.container.querySelectorAll("a");
  expect(links).toHaveLength(5);
  expect(links[0]?.href).toBe(voices[0]?.url);
  await expect.element(screen.getByText("VibeBoss user reviews")).toBeVisible();
  await expect.element(screen.getByText("4.0", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Useful tables")).toBeVisible();
});

it("shows a zero-star repository for a community submission without endorsing it", async () => {
  const key = "skill:example.table";
  const highlights = {
    format: 1 as const,
    updatedAt: "2026-12-31T00:00:00.000Z",
    repos: { "example/tools": { stars: 0 } },
    items: { [key]: { reason: { zh: "适合写报告", en: "For reports" } } },
  };
  const details = (label: "community" | "official" | "verified") => (
    <FeedbackContext value={{ stats: {}, highlights }}>
      <Recommendation item={key} label={label} />
      <SkillRepository
        skill={{ label, source: "https://github.com/Example/Tools/tree/main/tables" }}
        link
      />
    </FeedbackContext>
  );
  await using screen = await render(details("community"));
  expect(screen.container.textContent).not.toContain("For reports");
  await expect.element(screen.getByText("0", { exact: true })).toBeVisible();
  await screen.rerender(details("official"));
  await expect.element(screen.getByText("For reports")).toBeVisible();
  expect(screen.container.textContent).not.toContain("0");
  await screen.rerender(details("verified"));
  await expect.element(screen.getByText("For reports")).toBeVisible();
  await expect.element(screen.getByText("0", { exact: true })).toBeVisible();
});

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
