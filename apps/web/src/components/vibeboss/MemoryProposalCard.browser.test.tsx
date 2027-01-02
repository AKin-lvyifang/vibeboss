import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { VibeBossError } from "@t3tools/contracts/vibeboss";
import type { MemoryProposal, MemoryProposalItem } from "@t3tools/contracts/vibebossMemoryProposal";
import { memoryProposalExamples } from "@t3tools/contracts/vibebossMemoryProposal.examples";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useMemoryProposalPreviews } from "../../vibebossMemoryProposalPreview";
import { useMemoryProposalStore } from "../../vibebossMemoryProposalStore";
import { MemoryProposalCard } from "./MemoryProposalCard";
import { MemoryProposalPanel } from "./MemoryProposalPanel";

const { commands, preview, list } = vi.hoisted(() => ({
  list: vi.fn(),
  commands: {
    resolve: vi.fn(),
    resolveAll: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
  },
  preview: vi.fn(),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { label: keyof typeof commands }) => commands[command.label],
}));
vi.mock("../../state/vibeboss", async () => {
  const { Atom: A } = await import("effect/reactivity");
  const allowed = A.make(true);
  const command = (label: string) => ({ label, permissionAtom: () => allowed });
  return {
    vibeBossEnvironment: {
      memoryProposalResolve: command("resolve"),
      memoryProposalResolveAll: command("resolveAll"),
      memoryProposalUndo: command("undo"),
      memoryProposalRedo: command("redo"),
      // A guarded command, as in the app: runAtomCommand calls its run.
      memoryProposalPreview: {
        label: "preview",
        run: (_registry: unknown, target: unknown) => preview(target),
        permissionAtom: () => allowed,
      },
      memoryProposalList: () => listAtom,
    },
  };
});

let listAtom = Atom.make(() => list());
const environmentId = EnvironmentId.make("remote-box");
const threadRef = { environmentId, threadId: ThreadId.make("example-main") };

/** The card the server would send back after a click: the item moved on, revisions bumped. */
function answered(
  card: MemoryProposal,
  itemId: string,
  patch: Partial<MemoryProposalItem>,
): MemoryProposal {
  return {
    ...card,
    revision: card.revision + 1,
    items: card.items.map((item) =>
      item.itemId === itemId ? { ...item, revision: item.revision + 1, ...patch } : item,
    ),
  };
}
const rulePreview = {
  itemRevision: 1,
  destination: memoryProposalExamples.rules.items[0]!.destination,
  context: "",
  changes: {
    before: "授权后交 @backend（派给 Codex）。",
    after: "授权后交 @QA 跑发版脚本（派给 Codex）。",
  },
};
const success = (proposal: MemoryProposal) => AsyncResult.success({ proposal, results: [] });

/** Each test starts from clean mocks, atoms and store. */
function fresh() {
  listAtom = Atom.make(() => list());
  list.mockReset();
  list.mockReturnValue(AsyncResult.success([]));
  preview.mockReset();
  preview.mockReturnValue(Effect.never);
  useMemoryProposalPreviews.setState({ entries: {} });
  for (const command of Object.values(commands)) command.mockReset();
  useMemoryProposalStore.setState({ previews: {}, answered: {} });
}

const renderCard = (proposal: MemoryProposal, canOperate = true) =>
  render(
    <MemoryProposalCard
      environmentId={environmentId}
      threadRef={threadRef}
      proposal={proposal}
      canOperate={canOperate}
    />,
  );

const item = (id: string) => document.querySelector(`[data-memory-item="${id}"]`);

describe("MemoryProposalCard", () => {
  it("asks item by item and shows each answer the server sends back", async () => {
    fresh();
    const card = memoryProposalExamples.standards;
    await using _ = await renderCard(card);
    await expect.element(page.getByRole("heading", { name: "3 to confirm" })).toBeVisible();
    await expect.element(page.getByText("This project only").first()).toBeVisible();
    await expect.element(page.getByText("All projects")).toBeVisible();

    commands.resolve.mockResolvedValueOnce(
      success(answered(card, "hud", { state: "saved", allowedActions: ["undo"] })),
    );
    const hud = page.elementLocator(item("hud") as Element);
    await userEvent.click(hud.getByRole("button", { name: "Save it" }));
    expect(commands.resolve).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({
        threadId: card.threadId,
        proposalId: "standards",
        itemId: "hud",
        expectedItemRevision: 1,
        decision: "accept",
      }),
    });
    await expect.element(page.getByRole("heading", { name: "2 to confirm" })).toBeVisible();
    await expect.element(page.getByText("Written to 项目评审要点")).toBeVisible();
    expect(item("hud")?.getAttribute("data-state")).toBe("saved");
  });

  it("saves every waiting item at once against the card's revision", async () => {
    fresh();
    const card = memoryProposalExamples.standards;
    await using _ = await renderCard(card);
    commands.resolveAll.mockResolvedValueOnce(
      success({
        ...card,
        revision: 2,
        items: card.items.map((row) => ({ ...row, state: "saved", allowedActions: ["undo"] })),
      }),
    );
    await userEvent.click(page.getByRole("button", { name: "Save all" }));
    expect(commands.resolveAll).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({ proposalId: "standards", expectedProposalRevision: 1 }),
    });
    await expect.element(page.getByRole("heading", { name: "Handled" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save all" })).not.toBeInTheDocument();
  });

  it("keeps a failed item answerable and says why it was not written", async () => {
    fresh();
    await using _ = await renderCard(memoryProposalExamples.partial);
    const failed = page.elementLocator(item("hud") as Element);
    await expect
      .element(failed.getByRole("alert"))
      .toHaveTextContent("Not written: 同名小节不唯一。");
    await expect.element(failed.getByRole("button", { name: "Save it" })).toBeVisible();
    await expect.element(failed.getByRole("button", { name: "Skip" })).toBeVisible();
    // One item left, so there is nothing to save all of.
    await expect.element(page.getByRole("button", { name: "Save all" })).not.toBeInTheDocument();
  });

  it("undoes a skipped item back to waiting", async () => {
    fresh();
    const card = answered(memoryProposalExamples.personal, "background", {
      state: "declined",
      allowedActions: ["undo"],
    });
    await using _ = await renderCard(card);
    await expect.element(page.getByText("Not saved")).toBeVisible();
    commands.undo.mockResolvedValueOnce(
      success(
        answered(card, "background", { state: "pending", allowedActions: ["accept", "decline"] }),
      ),
    );
    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    expect(commands.undo).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({ itemId: "background", expectedItemRevision: 2 }),
    });
    await expect.element(page.getByRole("button", { name: "Save it" })).toBeVisible();
  });

  it("asks to change a rule and offers the previous version once written", async () => {
    fresh();
    const card = memoryProposalExamples.rules;
    preview.mockReturnValue(Effect.succeed(rulePreview));
    await using screen = await renderCard(card);
    await expect.element(page.getByRole("heading", { name: "Change lead rules" })).toBeVisible();
    commands.resolve.mockResolvedValueOnce(
      success(answered(card, "release", { state: "saved", allowedActions: ["undo"] })),
    );
    await userEvent.click(page.getByRole("button", { name: "Change rule" }));
    await expect.element(page.getByRole("button", { name: "Restore previous" })).toBeVisible();

    // The rules it changed live on the card's machine, which may be a paired one.
    await userEvent.click(page.getByRole("button", { name: "View" }));
    expect(screen.router?.state.location.pathname).toBe("/agents");
    expect(screen.router?.state.location.search).toEqual({ machine: environmentId });
  });

  it("reads a change through the guarded preview and saves it only once it is shown", async () => {
    fresh();
    const card = memoryProposalExamples.rules;
    preview.mockReturnValueOnce(
      Effect.fail(new VibeBossError({ detail: "此连接需要 orchestration:read 权限" })),
    );
    await using _ = await renderCard(card);
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Could not read what this changes, so it cannot be saved yet: 此连接需要 orchestration:read 权限",
      );
    expect(preview).toHaveBeenCalledWith({
      environmentId,
      input: { threadId: card.threadId, proposalId: "rules", itemId: "release" },
    });
    await expect.element(page.getByRole("button", { name: "Change rule" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Skip" })).toBeEnabled();

    preview.mockReturnValueOnce(Effect.succeed(rulePreview));
    await userEvent.click(page.getByRole("button", { name: "Try again" }));
    await expect.element(page.getByRole("button", { name: "Change rule" })).toBeEnabled();
    expect([...document.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      "backend",
      "QA 跑发版脚本",
    ]);
  });

  it("holds Save all back while a change in the card cannot be shown", async () => {
    fresh();
    const card: MemoryProposal = {
      ...memoryProposalExamples.standards,
      items: [memoryProposalExamples.standards.items[0]!, memoryProposalExamples.rules.items[0]!],
    };
    await using _ = await renderCard(card);
    await expect.element(page.getByRole("button", { name: "Save all" })).toBeDisabled();
  });

  it("reads the whole of a long automatic trace on request", async () => {
    fresh();
    const base = memoryProposalExamples.pitfall;
    const card = answered(base, "button", { text: "很长的一条…", textTruncated: true });
    preview.mockReturnValue(
      Effect.succeed({ ...rulePreview, fullText: "很长的一条，完整的内容在这里。" }),
    );
    await using _ = await renderCard(card);
    await userEvent.click(page.getByRole("button", { name: "Show full text" }));
    await expect.element(page.getByText("很长的一条，完整的内容在这里。")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Show full text" }))
      .not.toBeInTheDocument();
  });

  it("marks the changed words of a rule edit and lists member changes", async () => {
    fresh();
    preview.mockReturnValue(
      Effect.succeed({
        itemRevision: 1,
        destination: memoryProposalExamples.members.items[0]!.destination,
        context: "",
        changes: { before: "授权后交 @backend。", after: "授权后交 @QA。" },
        memberChanges: { before: "@QA medium", after: "@QA high" },
      }),
    );
    await using _ = await renderCard(memoryProposalExamples.members);
    await expect.element(page.getByText("Member changes")).toBeVisible();
    const marks = [...document.querySelectorAll("mark")].map((mark) => mark.textContent);
    expect(marks).toEqual(["backend", "QA", "medium", "high"]);
  });

  it("shows a written memory without Markdown or diff marks", async () => {
    fresh();
    const base = memoryProposalExamples.pitfall;
    const card = answered(base, "button", {
      text: "- - 住在上海\n+ ## 住处\n+ - 住在杭州",
      changeKind: "edit",
      destination: { kind: "personal", label: "个人记忆", scope: "global" },
    });
    await using _ = await renderCard(card);
    await expect.element(page.getByText("住在杭州")).toBeVisible();
    expect(document.querySelector("del")?.textContent).toBe("住在上海");
    expect(item("button")?.textContent).not.toMatch(/##|[+−-] /u);
  });

  it("leaves an automatic write as a trace that undoes and restores", async () => {
    fresh();
    const card = memoryProposalExamples.pitfall;
    await using screen = await renderCard(card);
    await expect.element(page.getByText("Saved to")).toBeVisible();
    await expect.element(page.getByText(card.items[0]!.text)).toBeVisible();

    commands.undo.mockResolvedValueOnce(
      success(answered(card, "button", { state: "undone", allowedActions: ["redo"] })),
    );
    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    await expect.element(page.getByText("Undone, not saved")).toBeVisible();

    commands.redo.mockResolvedValueOnce(
      success(
        answered(answered(card, "button", {}), "button", {
          state: "saved",
          allowedActions: ["undo"],
        }),
      ),
    );
    await userEvent.click(page.getByRole("button", { name: "Restore" }));
    expect(commands.redo).toHaveBeenCalledOnce();
    await expect.element(page.getByText("Saved to")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "View" }));
    expect(screen.router?.state.location.search).toEqual({
      machine: environmentId,
      tab: "taste",
    });
  });

  it("sums up a pitfall correction in one line, each of the four results", async () => {
    fresh();
    const card = memoryProposalExamples.pitfall;
    const kinds = {
      new: "Pitfall memory · Added 详情放右侧面板",
      duplicate: "Pitfall memory · Already saved as 详情放右侧面板, source added",
      merge: "Pitfall memory · Merged into 详情放右侧面板",
      supersede: "Pitfall memory · Superseded by 详情放右侧面板",
    } as const;
    for (const kind of Object.keys(kinds) as Array<keyof typeof kinds>) {
      const line = kinds[kind];
      const tasteResult = { kind, entryId: "t1", title: "详情放右侧面板" };
      const items = card.items.map((row) => ({ ...row, tasteResult }));
      await using _ = await renderCard({ ...card, items });
      await expect.element(page.getByRole("button", { name: line })).toBeVisible();
      expect(page.getByText("Saved to").elements()).toHaveLength(0);
    }
  });

  it("undoes a pitfall line, marks it undone and opens its entry", async () => {
    fresh();
    const tasteResult = { kind: "merge", entryId: "t1", title: "详情放右侧面板" } as const;
    const card = {
      ...memoryProposalExamples.pitfall,
      items: memoryProposalExamples.pitfall.items.map((row) => ({ ...row, tasteResult })),
    };
    await using screen = await renderCard(card);
    await userEvent.click(page.getByRole("button", { name: /Merged into/ }));
    expect(screen.router?.state.location.search).toMatchObject({ tab: "taste", entry: "t1" });

    commands.undo.mockResolvedValueOnce(
      success(answered(card, "button", { state: "undone", allowedActions: ["redo"] })),
    );
    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    await expect.element(page.getByText("Undone", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Restore" })).toBeVisible();
  });

  it("shows no buttons where the session may only read", async () => {
    fresh();
    await using _ = await renderCard(memoryProposalExamples.standards, false);
    await expect
      .element(page.getByText(memoryProposalExamples.standards.items[0]!.text))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Save it" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Save all" }).elements()).toHaveLength(0);
  });
});

describe("opening a memory", () => {
  it("opens a written personal memory at its version on the Memory page", async () => {
    fresh();
    const card = answered(memoryProposalExamples.personal, "background", {
      state: "saved",
      allowedActions: ["undo"],
      viewTarget: { id: "log-7" },
    });
    await using screen = await renderCard(card);
    await userEvent.click(page.getByRole("button", { name: "View" }));
    expect(screen.router?.state.location.pathname).toBe("/settings/memory");
    expect(screen.router?.state.location.search).toEqual({
      machine: environmentId,
      tab: "personal",
      entry: "log-7",
    });
  });

  it("previews where an item lands in the panel and answers it there", async () => {
    fresh();
    const card = memoryProposalExamples.standards;
    const target = card.items[0]!;
    list.mockReturnValue(AsyncResult.success([card]));
    preview.mockReturnValue(
      Effect.succeed({
        itemRevision: 1,
        destination: target.destination,
        displayPath: "~/.fdesign/projects/vibeboss/review-notes.md",
        context: "## 系统替用户做决定的界面\n\n1. 已有的一条要点。\n",
        changes: { before: "", after: `2. ${target.text}` },
      }),
    );
    await using _ = await renderCard(card);
    const row = page.elementLocator(item("undo") as Element);
    await userEvent.click(row.getByRole("button", { name: /项目评审要点/ }));
    expect(useMemoryProposalStore.getState().previews["remote-box:example-main"]).toEqual({
      environmentId,
      threadId: card.threadId,
      proposalId: "standards",
      itemId: "undo",
    });

    await using panel = await render(<MemoryProposalPanel threadRef={threadRef} />);
    const view = page.elementLocator(panel.container);
    await expect
      .element(view.getByText("~/.fdesign/projects/vibeboss/review-notes.md"))
      .toBeVisible();
    await expect
      .element(view.getByText("Green is what will be added. Not written yet."))
      .toBeVisible();
    commands.resolve.mockResolvedValueOnce(
      success(
        answered(card, "undo", {
          state: "saved",
          allowedActions: ["undo"],
          savedAt: "2026-12-06T08:42:00.000Z",
        }),
      ),
    );
    await userEvent.click(view.getByRole("button", { name: "Save it" }));
    await expect.element(view.getByText(/^Written · /u)).toBeVisible();
    commands.undo.mockResolvedValueOnce(
      success(
        answered(answered(card, "undo", {}), "undo", {
          state: "pending",
          allowedActions: ["accept", "decline"],
        }),
      ),
    );
    await userEvent.click(view.getByRole("button", { name: "Undo" }));
    commands.resolve.mockResolvedValueOnce(
      success(
        answered(answered(answered(card, "undo", {}), "undo", {}), "undo", {
          state: "declined",
          allowedActions: ["undo"],
        }),
      ),
    );
    await userEvent.click(view.getByRole("button", { name: "Skip" }));
    await expect.element(view.getByText("Not saved")).toBeVisible();
    await expect.element(view.getByRole("button", { name: "Undo" })).toBeVisible();
  });
});
