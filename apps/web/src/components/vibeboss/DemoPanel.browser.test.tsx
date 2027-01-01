import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthFilesystemReadScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { VibeBossDemoSnapshot, VibeBossDemoVersion } from "@t3tools/contracts/vibebossDemo";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { environmentSession } from "~/state/session";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { DemoPanel } from "./DemoPanel";
import { DemoVersionsButton } from "./DemoVersionsButton";

const thread = scopeThreadRef(EnvironmentId.make("demo-library"), ThreadId.make("demo-library"));
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

const version = (id: string, agentKind: "claude" | "codex", title: string, seq: number) =>
  ({
    id,
    authorId: `${agentKind}-author`,
    agent: agentKind,
    agentKind,
    title,
    seq,
    submittedAt: `2026-12-15T10:0${seq}:00.000Z`,
  }) satisfies VibeBossDemoVersion;

const slotOf = (
  slot: 1 | 2 | 3,
  id: string,
  agentKind: "claude" | "codex",
  title: string,
  draftNumber: number,
) =>
  ({
    slot,
    versionId: id,
    seq: 1,
    authorId: `${agentKind}-author`,
    draftNumber,
    status: {
      agentKind,
      agent: agentKind,
      title,
      version: id,
      progress: 100,
      waiting: false,
      failed: false,
    },
  }) as const;

/** The panel beside its library toggle, over a host that streams `snapshot`. */
async function renderPanel(
  stack: DisposableStack,
  snapshot: VibeBossDemoSnapshot,
  versions: ReadonlyArray<VibeBossDemoVersion>,
  tenSlots: boolean,
  owner = thread,
) {
  const cwd = "/demo/library";
  stack.defer(() => localStorage.clear());
  const config = {
    environment: {
      capabilities: {
        vibebossDemoStatus: true,
        vibebossDemoVersions: true,
        vibebossDemoTenSlots: tenSlots,
      },
    },
  } as ServerConfig;
  const registry = stack.adopt(
    AtomRegistry.make({
      // This component test has no host. Supply its bootstrap config to the real config selector.
      initialValues: [
        Atom.initialValue(
          environmentSession.initialConfigAtom(thread.environmentId),
          AsyncResult.success(Option.some(config)),
          { skipInitialRun: true },
        ),
      ],
    }),
    (value) => value.dispose(),
  );
  stack.use(
    vi
      .spyOn(vibeBossEnvironment, "demoStatuses")
      .mockReturnValue(Atom.make(AsyncResult.success(snapshot))),
  );
  stack.use(
    vi.spyOn(vibeBossEnvironment, "demoVersions").mockImplementation(({ input }) =>
      Atom.make(
        AsyncResult.success({
          libraryRevision: 3,
          versions: input.threadId === thread.threadId ? versions : [],
        }),
      ),
    ),
  );
  for (const command of [vibeBossEnvironment.demoArrange, vibeBossEnvironment.demoAdopt]) {
    stack.use(vi.spyOn(command, "permissionAtom").mockReturnValue(Atom.make(true)));
  }
  stack.use(
    vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(
      Atom.make(
        AsyncResult.success<AuthSessionState>({
          authenticated: true,
          auth: {
            policy: "loopback-browser",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["browser-session-cookie"],
            sessionCookieName: "test",
          },
          permissions: [AuthFilesystemReadScope],
        }),
      ),
    ),
  );
  return render(
    <RegistryContext value={registry}>
      <ToastProvider>
        <DemoVersionsButton threadRef={owner} workspaceRoot={cwd} />
        <div style={{ height: 600 }}>
          <DemoPanel threadRef={owner} workspaceRoot={cwd} visible />
        </div>
      </ToastProvider>
    </RegistryContext>,
  );
}

it("opens the library, marks shown versions and puts a version in the chosen slot", async () => {
  const arrangeCalls: unknown[] = [];
  using stack = new DisposableStack();
  const snapshot: VibeBossDemoSnapshot = {
    layoutRevision: 4,
    libraryRevision: 3,
    versionCount: 3,
    slots: [slotOf(1, A, "claude", "Timeline", 1)],
  };
  stack.use(
    vi.spyOn(vibeBossEnvironment.demoArrange, "run").mockImplementation((_registry, input) => {
      arrangeCalls.push(input);
      // Another window moved the slots before the undo arrives.
      if (arrangeCalls.length > 1) return Effect.succeed({ status: "conflict", snapshot });
      return Effect.succeed({
        status: "applied",
        snapshot: {
          ...snapshot,
          layoutRevision: 5,
          slots: [...snapshot.slots, slotOf(3, C, "codex", "Calendar compact", 2)],
        },
      });
    }),
  );
  await using screen = await renderPanel(
    stack,
    snapshot,
    [
      version(C, "codex", "Calendar compact", 2),
      version(B, "codex", "Calendar", 1),
      version(A, "claude", "Timeline", 1),
    ],
    false,
  );

  await screen.getByRole("button", { name: "Demo versions, 3 total, new versions" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Codex v2, put in slot 1" }))
    .toBeVisible();
  await expect.element(screen.getByText("In this slot")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Only Codex" })).toBeVisible();

  await screen.getByRole("button", { name: "Slot 3, empty, choose a version for it" }).click();
  await expect.element(screen.getByText("In slot 1")).toBeVisible();
  await screen.getByRole("button", { name: "Codex v2, put in slot 3" }).click();
  // A host without ten slots gets the three it knows, and nothing else.
  expect(arrangeCalls).toEqual([
    {
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, expectedLayoutRevision: 4, slots: [A, null, C] },
    },
  ]);

  // Placing goes back to the page and marks the library seen, so the new-version dot goes away.
  await expect.element(screen.getByText("In slot 1")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Demo versions, 3 total", exact: true }))
    .not.toHaveAttribute("data-pressed");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect
    .element(page.getByText("The demo slots changed elsewhere. Showing the latest layout."))
    .toBeVisible();
  expect(arrangeCalls[1]).toMatchObject({
    input: { expectedLayoutRevision: 5, slots: [A, null, null] },
  });
});

it("switches drafts by number and keeps the note when adopting fails", async () => {
  const adoptCalls: unknown[] = [];
  using stack = new DisposableStack();
  const snapshot: VibeBossDemoSnapshot = {
    layoutRevision: 4,
    libraryRevision: 2,
    metadataRevision: 1,
    versionCount: 2,
    slotCount: 4,
    slots: [slotOf(1, A, "claude", "Timeline", 1), slotOf(2, B, "codex", "Calendar", 2)],
  };
  stack.use(
    vi.spyOn(vibeBossEnvironment.demoAdopt, "run").mockImplementation((_registry, input) => {
      adoptCalls.push(input);
      return adoptCalls.length === 1
        ? Effect.die(new Error("offline"))
        : Effect.succeed({
            ...snapshot,
            metadataRevision: 2,
            adoptions: [
              {
                versionId: input.input.versionId,
                requestId: input.input.requestId,
                slot: 2,
                text: input.input.text ?? "",
                adoptedAt: "2026-12-15T11:00:00.000Z",
                rejectedVersionIds: [],
              },
            ],
          });
    }),
  );
  await using screen = await renderPanel(
    stack,
    snapshot,
    [
      { ...version(B, "codex", "Calendar", 1), draftNumber: 2 },
      { ...version(A, "claude", "Timeline", 1), draftNumber: 1 },
    ],
    true,
  );

  await expect
    .element(screen.getByRole("button", { name: "Slot 4, empty, choose a version for it" }))
    .toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Adopt draft 1" })).toBeVisible();
  await userEvent.keyboard("2");
  const adopt = screen.getByRole("button", { name: "Adopt draft 2" });
  await expect.element(adopt).toBeVisible();

  const note = screen.getByRole("textbox", { name: "Add a note" });
  await note.click();
  await userEvent.keyboard("Use 1");
  await expect.element(note).toHaveValue("Use 1");
  await adopt.click();
  await vi.waitFor(() => expect(adoptCalls).toHaveLength(1));
  await expect.element(note).toHaveValue("Use 1");

  await expect.element(adopt).toBeEnabled();
  await adopt.click();
  await expect.element(screen.getByText("Adopted", { exact: true })).toBeVisible();
  // The retry carries the first try's ID, so the thread hears it once.
  expect(adoptCalls[1]).toEqual(adoptCalls[0]);
  expect(adoptCalls[0]).toMatchObject({ input: { versionId: B, slot: 2, text: "Use 1" } });
  // On a phone the receipt lies over the drafts, which must stay within reach.
  const sent = (await vi.waitFor(() => {
    const element = document.querySelector('[data-slot="toast-viewport"] [data-type="success"]');
    expect(element).not.toBeNull();
    return element;
  })) as HTMLElement;
  for (const part of [sent, ...sent.querySelectorAll("*")])
    expect(getComputedStyle(part).pointerEvents).toBe("none");
});

it("keeps both versions from a displayed thread in the Super Agent library after adoption", async () => {
  using stack = new DisposableStack();
  const panel = scopeThreadRef(thread.environmentId, superAgentThreadId);
  await using screen = await renderPanel(
    stack,
    {
      layoutRevision: 2,
      libraryRevision: 0,
      versionCount: 0,
      slots: [],
      externalSlots: [
        { ...thread, versionId: A, slot: 1 },
        { ...thread, versionId: B, slot: 2 },
      ],
      adoptions: [
        {
          versionId: B,
          requestId: "choose",
          slot: 2,
          text: "",
          adoptedAt: "2026-12-15T11:00:00.000Z",
          rejectedVersionIds: [A],
        },
      ],
    },
    [version(A, "claude", "Red banner", 1), version(B, "codex", "Blue banner", 1)],
    true,
    panel,
  );
  await screen.getByRole("button", { name: "Demo versions, 2 total" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Claude v1, put in slot 1" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Codex v1, put in slot 1" }))
    .toBeVisible();
});
