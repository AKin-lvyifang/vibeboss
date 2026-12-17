import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  type AuthSessionState,
  EnvironmentId,
  ThreadId,
  type ServerConfig,
  type VibeBossDemoSnapshot,
  type VibeBossDemoVersion,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { environmentSession } from "~/state/session";
import { vibeBossEnvironment } from "~/state/vibeboss";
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

it("opens the library, marks shown versions and places a version in a slot", async () => {
  const arrangeCalls: unknown[] = [];
  const cwd = "/demo/library";
  using stack = new DisposableStack();
  stack.defer(() => localStorage.clear());
  const config = {
    environment: { capabilities: { vibebossDemoStatus: true, vibebossDemoVersions: true } },
  } as ServerConfig;
  const ready = { agentKind: "claude", progress: 100, waiting: false, failed: false } as const;
  const snapshot: VibeBossDemoSnapshot = {
    layoutRevision: 4,
    libraryRevision: 3,
    versionCount: 3,
    slots: [
      {
        slot: 1,
        versionId: A,
        seq: 1,
        authorId: "claude-author",
        status: { ...ready, agent: "claude", title: "Timeline", version: A },
      },
    ],
  };
  const versions = [
    version(C, "codex", "Calendar compact", 2),
    version(B, "codex", "Calendar", 1),
    version(A, "claude", "Timeline", 1),
  ];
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
  using _stream = vi
    .spyOn(vibeBossEnvironment, "demoStatuses")
    .mockReturnValue(Atom.make(AsyncResult.success(snapshot)));
  using _versions = vi
    .spyOn(vibeBossEnvironment, "demoVersions")
    .mockReturnValue(Atom.make(AsyncResult.success({ libraryRevision: 3, versions })));
  using _arrange = vi
    .spyOn(vibeBossEnvironment.demoArrange, "run")
    .mockImplementation((_registry, input) => {
      arrangeCalls.push(input);
      return Effect.succeed({ status: "applied", snapshot: { slots: [] } });
    });
  using _permission = vi
    .spyOn(vibeBossEnvironment.demoArrange, "permissionAtom")
    .mockReturnValue(Atom.make(true));
  using _scope = vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(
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
  );

  await using screen = await render(
    <RegistryContext value={registry}>
      <DemoVersionsButton threadRef={thread} workspaceRoot={cwd} />
      <div style={{ height: 600 }}>
        <DemoPanel threadRef={thread} workspaceRoot={cwd} visible />
      </div>
    </RegistryContext>,
    { router: false },
  );

  const toggle = screen.getByRole("button", { name: "Demo versions, 3 total, new versions" });
  await expect.element(toggle).toBeVisible();
  await toggle.click();

  await expect.element(screen.getByText("Calendar compact")).toBeVisible();
  await expect.element(screen.getByText("Slot 1")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Codex" })).toBeVisible();

  await userEvent.hover(screen.getByText("Calendar compact"));
  await screen.getByRole("button", { name: "Show in slot 3" }).first().click();
  expect(arrangeCalls).toEqual([
    {
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, expectedLayoutRevision: 4, slots: [A, null, C] },
    },
  ]);

  // Closing marks the library seen, so the new-version dot goes away.
  await screen.getByRole("button", { name: "Demo versions, 3 total" }).click();
  await expect.element(screen.getByText("Calendar compact")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Demo versions, 3 total", exact: true }))
    .not.toHaveAttribute("data-pressed");
});
