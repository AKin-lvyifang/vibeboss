import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  type AuthSessionState,
  type KnowledgeChangeDetail,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import { environmentCatalog } from "../../../connection/catalog";
import { environmentPresentations } from "../../../state/presentation";
import { environmentSession } from "../../../state/session";
import { vibeBossEnvironment as api } from "../../../state/vibeboss";
import { KnowledgeOverviewRow } from "../../settings/VibeBossKnowledgeOverviewRow";
import { KnowledgeUpdateSheet } from "./KnowledgeUpdates";

const reader = EnvironmentId.make("reader");
const writer = EnvironmentId.make("writer");

type PointSources = NonNullable<KnowledgeChangeDetail["after"]>["sources"];

function setup(
  stack: DisposableStack,
  kind: "point" | "topic",
  origin: Pick<KnowledgeChangeDetail, "origin" | "confirmedAt"> & { sources?: PointSources } = {},
  truncatedReplies?: number,
) {
  const change = { updateId: "batch", entryId: kind };
  const { sources = [], ...originFields } = origin;
  const fields = {
    title: kind,
    body: "Current text",
    scope: "scope",
    revision: 1,
    aliases: [],
    sources,
  };
  const detail: KnowledgeChangeDetail = {
    ...change,
    ...originFields,
    kind,
    title: kind,
    path: kind + ".md",
    action: "add",
    current: true,
    reason: null,
    corrections: [],
    before: null,
    ...(kind === "topic"
      ? { after: null, topic: { before: null, after: { ...fields, type: "主题" } } }
      : { after: { ...fields, type: "规则" } }),
  };
  // Seed the two sessions and read results. UI and RPC commands use real permission atoms.
  const seeded = { skipInitialRun: true };
  // Keep the last read visible without starting a refetch on mount.
  const loading = { waiting: true };
  return stack.adopt(
    AtomRegistry.make({
      defaultIdleTTL: 60_000,
      initialValues: [
        Atom.initialValue(environmentPresentations.serverConfigsAtom, new Map(), seeded),
        Atom.initialValue(
          environmentCatalog.catalogValueAtom,
          { isReady: true, entries: new Map() },
          seeded,
        ),
        ...[reader, writer].flatMap((environmentId) => [
          Atom.initialValue(
            environmentSession.sessionStateAtom(environmentId),
            AsyncResult.success<AuthSessionState>({
              authenticated: true,
              auth: {
                policy: "remote-reachable",
                bootstrapMethods: ["one-time-token"],
                sessionMethods: ["bearer-access-token"],
                sessionCookieName: "t3_session",
              },
              scopes:
                environmentId === reader
                  ? ["orchestration:read"]
                  : ["orchestration:read", "settings:write"],
            }),
            seeded,
          ),
          Atom.initialValue(
            api.knowledgeOverview({ environmentId, input: {} }),
            AsyncResult.success(
              {
                enabled: true,
                pendingCount: 1,
                deferredCount: 0,
                running: false,
                lastUpdate: null,
                totals: { points: 1, topics: 1, updates: 1 },
              },
              loading,
            ),
            seeded,
          ),
          Atom.initialValue(
            api.knowledgeUpdates({ environmentId, input: { updateId: change.updateId } }),
            AsyncResult.success(
              {
                nextBefore: null,
                updates: [
                  {
                    id: change.updateId,
                    items: [detail],
                    source: "manual" as const,
                    createdAt: "2026-01-01T00:00:00Z",
                    projectId: null,
                    projectTitle: null,
                    threadId: null,
                    threadTitle: null,
                    notice: null,
                    reworded: false,
                    limits: [],
                    ...(truncatedReplies === undefined ? {} : { truncatedReplies }),
                    counts: { added: 1, revised: 0, conflicts: 0, skipped: 0, deferred: 0 },
                  },
                ],
              },
              loading,
            ),
            seeded,
          ),
          Atom.initialValue(
            api.knowledgeChange({ environmentId, input: change }),
            AsyncResult.success(detail, loading),
            seeded,
          ),
          Atom.initialValue(
            api.knowledge({ environmentId, input: { paged: true } }),
            AsyncResult.initial(),
            seeded,
          ),
        ]),
      ],
    }),
    (value) => value.dispose(),
  );
}

it("requires settings:write to organize from the knowledge overview", async () => {
  using stack = new DisposableStack();
  const registry = setup(stack, "point");
  const row = (environmentId: EnvironmentId) => (
    <RegistryContext value={registry}>
      <KnowledgeOverviewRow
        environmentId={environmentId}
        readOnly={false}
        name={(name) => name}
        controls={(controls) => controls}
        modelBadge={null}
      />
    </RegistryContext>
  );
  await using screen = await render(row(writer));
  const organize = screen.getByRole("button", { name: "Organize now" });
  await expect.element(organize).toBeEnabled();
  await screen.rerender(row(reader));
  expect(organize.element()).toHaveProperty("disabled", true);
});

it.each(["point", "topic"] as const)(
  "allows viewing a %s but revokes editing and undo on a read-only session",
  async (entryId) => {
    using stack = new DisposableStack();
    const registry = setup(stack, entryId);
    const sheet = (environmentId: EnvironmentId, detail: boolean) => (
      <RegistryContext value={registry}>
        <KnowledgeUpdateSheet
          environmentId={environmentId}
          target={{ updateId: "batch", points: [], ...(detail ? { entryId } : {}) }}
          onClose={vi.fn()}
        />
      </RegistryContext>
    );
    await using screen = await render(sheet(reader, false));
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await expect.element(button("View").first()).toBeEnabled();
    expect.soft(button("Edit").all()).toHaveLength(0);
    await screen.rerender(sheet(writer, true));
    await expect.element(button("Undo")).toBeEnabled();
    await expect.element(button("Edit")).toBeEnabled();
    await screen.rerender(sheet(reader, true));
    await expect.element(page.getByText("Current text")).toBeVisible();
    expect.soft(button("Edit").all()).toHaveLength(0);
    expect.soft(button("Undo").all()).toHaveLength(0);

    await screen.rerender(sheet(writer, true));
    await button("Edit").click();
    await expect.element(button("Save")).toBeVisible();
    await screen.rerender(sheet(reader, true));
    expect(button("Save").all()).toHaveLength(0);
  },
);

it("labels a confirmed AI conclusion with both quotations and treats roleless sources as the owner's", async () => {
  const quote = (messageId: string, text: string, role?: "user" | "assistant") => ({
    kind: "conversation" as const,
    threadId: "thread",
    messageId,
    quote: text,
    ...(role ? { role } : {}),
    ...(role === "assistant" ? { confirmedBy: "owner", confirmedAt: "2026-12-18T02:30:00Z" } : {}),
  });
  const sheet = (registry: AtomRegistry.AtomRegistry, entryId?: string) => (
    <RegistryContext value={registry}>
      <KnowledgeUpdateSheet
        environmentId={reader}
        target={{ updateId: "batch", points: [], ...(entryId ? { entryId } : {}) }}
        onClose={vi.fn()}
      />
    </RegistryContext>
  );
  using stack = new DisposableStack();
  const confirmed = setup(
    stack,
    "point",
    {
      origin: "confirmed_ai",
      confirmedAt: "2026-12-18T02:30:00Z",
      sources: [
        quote("ai", "Refunds settle in three days.", "assistant"),
        quote("owner", "Yes, three days.", "user"),
      ],
    },
    2,
  );
  await using screen = await render(sheet(confirmed));
  await expect.element(page.getByText("AI replies kept only in part: 2")).toBeVisible();
  await expect.element(page.getByText("Added · AI conclusion, confirmed")).toBeVisible();
  await screen.rerender(sheet(confirmed, "point"));
  await expect.element(page.getByText("AI said")).toBeVisible();
  await expect.element(page.getByText("Refunds settle in three days.")).toBeVisible();
  await expect.element(page.getByText("You confirmed")).toBeVisible();
  await expect.element(page.getByText("Yes, three days.")).toBeVisible();

  const legacy = setup(stack, "point", { sources: [quote("old", "Deposits are half a night.")] });
  await screen.rerender(sheet(legacy, "point"));
  await expect.element(page.getByText("Deposits are half a night.")).toBeVisible();
  expect(page.getByText("You said").all()).toHaveLength(1);
  expect(page.getByText("AI said").all()).toHaveLength(0);
});
