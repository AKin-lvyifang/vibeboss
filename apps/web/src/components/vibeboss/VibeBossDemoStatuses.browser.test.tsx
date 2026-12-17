import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  type AuthSessionState,
  EnvironmentId,
  ThreadId,
  type ServerConfig,
  type VibeBossDemoSnapshot,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { useSurfaceVisible } from "~/lib/vibebossSurfaceVisibility";
import { environmentSession } from "~/state/session";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { useDemoSnapshot } from "./VibeBossDemoStatuses";

const thread = scopeThreadRef(EnvironmentId.make("demo-test"), ThreadId.make("demo-panel"));

function PanelProbe({
  cwd,
  hidden,
  covered = false,
}: {
  cwd: string;
  hidden?: boolean;
  covered?: boolean;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const visible = useSurfaceVisible(surface);
  const statuses = useDemoSnapshot(thread, cwd, visible);
  return (
    <>
      <div ref={surface} hidden={hidden}>
        {statuses === null ? "Initial" : "Loaded"}
      </div>
      <Dialog open={covered}>
        <DialogPopup>
          <DialogTitle>Settings</DialogTitle>
        </DialogPopup>
      </Dialog>
    </>
  );
}

it("opens a stream for the visible authorized workspace and releases it on hide", async () => {
  const opened: string[] = [];
  const closed: string[] = [];
  const config = {
    environment: { capabilities: { vibebossDemoStatus: true } },
  } as ServerConfig;
  // Match the live subscription’s grace period across a same-frame panel handoff.
  const snapshots = Atom.family((cwd: string) =>
    Atom.make((get) => {
      opened.push(cwd);
      get.addFinalizer(() => closed.push(cwd));
      return AsyncResult.success<VibeBossDemoSnapshot>({ slots: [] });
    }).pipe(Atom.setIdleTTL(50)),
  );
  using stack = new DisposableStack();
  const registry = stack.adopt(
    AtomRegistry.make({
      timeoutResolution: 10,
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
    .mockImplementation(({ input }) => snapshots(input.cwd));
  const session = (canRead: boolean) =>
    AsyncResult.success<AuthSessionState>({
      authenticated: true,
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "test",
      },
      permissions: canRead ? [AuthFilesystemReadScope] : [],
    });
  const access = Atom.make(session(false));
  using _scope = vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(access);
  const panel = (cwd: string, state?: { hidden?: boolean; covered?: boolean }) => (
    <RegistryContext value={registry}>
      <PanelProbe cwd={cwd} {...state} />
    </RegistryContext>
  );
  await using screen = await render(panel("/demo/a"), { router: false });
  expect(opened).toEqual([]);

  await act(() => registry.set(access, session(true)));
  await expect.element(screen.getByText("Loaded")).toBeInTheDocument();
  expect(opened).toEqual(["/demo/a"]);

  await screen.rerender(panel("/demo/a", { hidden: true }));
  await vi.waitFor(() => expect(closed).toEqual(["/demo/a"]));

  await screen.rerender(panel("/demo/b", { hidden: true }));
  expect(opened).toEqual(["/demo/a"]);
  await screen.rerender(panel("/demo/b"));
  await expect.element(screen.getByText("Loaded")).toBeInTheDocument();
  expect(opened).toEqual(["/demo/a", "/demo/b"]);

  await screen.rerender(panel("/demo/b", { covered: true }));
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  await vi.waitFor(() => expect(closed).toEqual(["/demo/a", "/demo/b"]));
  await screen.rerender(panel("/demo/b"));
  await vi.waitFor(() => expect(opened).toEqual(["/demo/a", "/demo/b", "/demo/b"]));

  await act(() => registry.set(access, session(false)));
  await expect.element(screen.getByText("Initial")).toBeInTheDocument();
  await vi.waitFor(() => expect(closed).toEqual(["/demo/a", "/demo/b", "/demo/b"]));
});
