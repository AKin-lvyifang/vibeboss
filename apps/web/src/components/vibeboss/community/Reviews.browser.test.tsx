import type {
  DesktopCommunityCommand,
  CommunityReview,
  CommunityReviews,
} from "@t3tools/contracts/vibebossCommunity";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render, stubGlobal } from "../../../../test/render";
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
    <div className="@container/detail">
      <Reviews item={item} name="Tables" plugin />
    </div>
  </FeedbackContext>
);
const button = (name: string) => page.getByRole("button", { name, exact: true });

function skillReviews(length: number, desktop?: Feedback["desktop"]) {
  const key = "skill:example";
  const voices = Array.from({ length }, (_, i) => ({
    source: "Forum",
    date: "2026-12-31",
    url: "https://example.org/posts/" + i,
    text: { zh: "留言 " + i, en: "Comment " + i },
  }));
  return (
    <FeedbackContext
      value={{
        stats: {},
        desktop,
        read: async () => first,
        highlights: {
          format: 1,
          updatedAt: "2026-12-31T00:00:00.000Z",
          repos: {},
          items: { [key]: { voices } },
        },
      }}
    >
      <Reviews item={key} name="Example" />
    </FeedbackContext>
  );
}

it("keeps external comments visible while the desktop account loads and after sign-out", async () => {
  const status = Promise.withResolvers<{ account: { state: "signed-out" } }>();
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => true,
    mobileAccess: () => status.promise,
  });
  const calls: DesktopCommunityCommand[] = [];
  await using screen = await render(
    skillReviews(3, async (command) => {
      calls.push(command);
      return { type: "error", reason: "login" };
    }),
  );
  await expect.element(screen.getByText("What people are saying")).toBeVisible();
  await expect.element(screen.getByText("Comment 0")).toBeVisible();
  expect(screen.container.textContent).not.toContain("VibeBoss user reviews");

  status.resolve({ account: { state: "signed-out" } });
  await expect.element(button("Sign in to VibeBoss")).toBeVisible();
  await expect.element(screen.getByText("VibeBoss user reviews")).toBeVisible();
  await expect.element(screen.getByText("Comment 0")).toBeVisible();
  expect(screen.container.querySelectorAll("a")).toHaveLength(3);
  expect(calls).toHaveLength(0);
});

it("distinguishes external references from ratings even when the same skill has both", async () => {
  await using screen = await render(skillReviews(2));
  await expect.element(screen.getByText("Useful tables")).toBeVisible();
  expect(screen.container.querySelectorAll("a")).toHaveLength(0);
  await screen.rerender(skillReviews(6));
  const links = screen.container.querySelectorAll("a");
  expect(links).toHaveLength(5);
  expect(links[0]?.href).toBe("https://example.org/posts/0");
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
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    mobileAccess: async () => ({
      account: { state: "active", profile: { nickname: "Reader", avatarUrl: null, color: 1 } },
    }),
  });
  let me: CommunityReview | null = null;
  let revision = 0;
  const calls: DesktopCommunityCommand[] = [];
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
      if (command.type === "report" || command.type === "profile" || calls.length === 1)
        return { type: "error", reason: "offline" };
      revision++;
      me =
        command.type === "remove"
          ? null
          : {
              ...row,
              anonymous: command.anonymous ?? true,
              text: command.text,
              stars: command.stars,
              rev: revision,
            };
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
  expect(calls[1]).toMatchObject({ type: "review", anonymous: false });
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
  const calls: DesktopCommunityCommand[] = [];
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

it("retains the entire draft after a failed nickname save, then publishes under the saved name", async () => {
  const commands: DesktopCommunityCommand[] = [];
  let me: CommunityReview | null = null;
  let nickname: string | null = null;
  const profile = () => ({ nickname, color: 2 as const, avatarUrl: null });
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    mobileAccess: async () => ({
      account: { state: "active", email: "123456@example.test", profile: profile() },
    }),
  });
  await using screen = await render(
    view({
      stats: {},
      read: async () => ({ ...first, rows: me ? [me] : [] }),
      desktop: async (command) => {
        if (command.type === "mine")
          return {
            type: "mine",
            review: me,
            revision: me?.rev ?? 0,
            hidden: false,
            reportedItem: false,
            reportedReviews: [],
          };
        commands.push(command);
        if (command.type === "profile" && command.action === "nickname") {
          if (commands.length === 1) return { type: "error", reason: "offline" };
          nickname = command.nickname;
          window.dispatchEvent(new Event("vibeboss:account-changed"));
          return { type: "profile", profile: profile() };
        }
        if (command.type !== "review" || !nickname) throw Error();
        me = {
          ...row,
          anonymous: false,
          alias: nickname,
          text: command.text,
          stars: command.stars,
        };
        return { ...first, type: "review", review: me, revision: me.rev, hidden: false };
      },
    }),
  );
  await button("Write review").click();
  const field = page.getByRole("textbox", { name: "Your experience" });
  const name = page.getByRole("textbox", { name: "Nickname" });
  const anonymous = page.getByRole("checkbox", { name: "Post anonymously" });
  expect(document.body.textContent).not.toContain("123456");
  await field.fill("Easy to export");
  await button("5 stars").click();
  await button("Publish review").click();
  await expect.element(page.getByText("Enter a nickname or post anonymously.")).toBeVisible();
  expect(commands).toHaveLength(0);
  await name.fill(" 👩🏻‍💻 Alex ");
  await button("Publish review").click();
  await expect
    .element(
      page.getByText("Could not save your nickname. Your review was not published. Try again."),
    )
    .toBeVisible();
  expect(commands).toEqual([{ type: "profile", action: "nickname", nickname: "👩🏻‍💻 Alex" }]);
  await expect.element(field).toHaveValue("Easy to export");
  await expect.element(button("5 stars")).toHaveAttribute("aria-pressed", "true");
  await expect.element(anonymous).not.toBeChecked();
  await button("Publish review").click();
  await expect.element(screen.getByText("👩🏻‍💻 Alex", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("👩🏻‍💻", { exact: true })).toBeVisible();
  expect(commands.map((c) => c.type)).toEqual(["profile", "profile", "review"]);
  expect(commands[2]).toMatchObject({ text: "Easy to export", stars: 5, anonymous: false });
});

it("uses the replacement IDs after switching identities and refreshes only signed authors", async () => {
  let nickname = "River";
  let me: CommunityReview | null = null;
  const calls: DesktopCommunityCommand[] = [];
  const listed = () => (me && !me.anonymous ? { ...me, alias: nickname } : me);
  using _bridge = stubGlobal("desktopBridge", {
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => false,
    mobileAccess: async () => ({
      account: { state: "active", profile: { nickname, avatarUrl: null, color: 0 } },
    }),
  });
  await using screen = await render(
    view({
      stats: {},
      read: async () => ({ ...first, rows: me ? [listed()!] : [] }),
      desktop: async (command) => {
        if (command.type === "mine")
          return {
            type: "mine",
            review: listed(),
            revision: me?.rev ?? 0,
            hidden: false,
            reportedItem: false,
            reportedReviews: [],
          };
        calls.push(command);
        if (command.type !== "review") throw Error();
        const rev = command.expectedRevision + 1;
        me = {
          ...row,
          id: 100 + rev,
          rev,
          anonymous: !!command.anonymous,
          alias: command.anonymous ? "User-" + rev : nickname,
        };
        return { ...first, type: "review", review: me, revision: rev, hidden: false };
      },
    }),
  );
  const toggle = page.getByRole("checkbox", { name: "Post anonymously" });
  await button("Write review").click();
  await toggle.click();
  await button("4 stars").click();
  await page.getByRole("textbox").fill(row.text);
  await button("Publish review").click();
  await expect.element(screen.getByText("Me · Anonymous")).toBeVisible();
  await button("Edit review").click();
  await expect.element(toggle).toBeChecked();
  await toggle.click();
  await button("Save changes").click();
  await expect.element(screen.getByText("(Me)")).toBeVisible();
  nickname = "Brook";
  window.dispatchEvent(new Event("vibeboss:account-changed"));
  await expect.element(screen.getByText("Brook", { exact: true })).toBeVisible();
  await button("Edit review").click();
  await toggle.click();
  await button("Save changes").click();
  await expect.element(screen.getByText("User-3", { exact: true })).toBeVisible();
  nickname = "Lake";
  window.dispatchEvent(new Event("vibeboss:account-changed"));
  await button("Edit review").click();
  await expect.element(toggle).toBeChecked();
  await expect.element(page.getByRole("dialog").getByText("User-3")).toBeVisible();
  expect(calls).toMatchObject([
    { anonymous: true, expectedRevision: 0 },
    { anonymous: false, expectedRevision: 1 },
    { anonymous: true, expectedRevision: 2 },
  ]);
});
