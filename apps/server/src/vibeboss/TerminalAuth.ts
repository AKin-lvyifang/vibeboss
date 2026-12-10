import { agentEnvironment, leaseEgress } from "@t3tools/shared/VibeBossEgress";
import {
  ProviderSetupError,
  type ProviderAuthRespondInput,
  type ProviderAuthState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";

import type { ProviderAuthFlowContext } from "@t3tools/provider-core/server/providerAuthFlow";
import type { ProviderAuthController } from "../provider/ProviderAuthService.ts";

// Matches the contract's cap on terminal interaction output.
const MAX_OUTPUT = 16_000;

const API_KEY_METHOD = "api-key";
const API_KEY_FIELD = "apiKey";

interface Flow {
  readonly id: string;
  /** Terminal flows run the login command; API key flows wait for a pasted key. */
  readonly kind: "terminal" | "apiKey";
  readonly owner: string;
  readonly phase: ProviderAuthState["phase"];
  readonly output: string;
  readonly offset: number;
  readonly message: string | null;
}

/**
 * Sign-in through the providers' terminal interaction: the agent's own login command runs in a PTY
 * on the server and the settings page shows it, so it works from any client.
 */
export const makeTerminalAuth = Effect.fn("makeTerminalAuth")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  /** Shown in messages and flow ids, e.g. "Claude". */
  readonly agent: string;
  readonly loginArgs: ReadonlyArray<string>;
  readonly logoutArgs: ReadonlyArray<string>;
  readonly binaryPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  /** Re-checks the provider after the login changes. */
  readonly onCredentialsChanged: Effect.Effect<void>;
  /** Offers a second method that signs in with a pasted API key instead of the terminal. */
  readonly apiKey?: {
    /** Names the terminal method beside the API key one, e.g. "ChatGPT". */
    readonly terminalMethodName: string;
    readonly fieldLabel: string;
    readonly login: (apiKey: string) => Effect.Effect<void, ProviderSetupError>;
  };
}) {
  // Optional so hosts and tests without terminals keep working; they just offer no sign-in.
  const ptyOption = yield* Effect.serviceOption(PtyAdapter.PtyAdapter);
  if (Option.isNone(ptyOption)) return undefined;
  const pty = ptyOption.value;
  const services = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(services);
  const runFork = Effect.runForkWith(services);
  const flowRef = yield* SubscriptionRef.make<Flow | null>(null);
  let running: PtyAdapter.PtyProcess | undefined;
  let sequence = 0;

  const fail = (operation: string, detail: string) =>
    new ProviderSetupError({ instanceId: input.instanceId, operation, detail });

  const methods: ProviderAuthState["methods"] = input.apiKey
    ? [
        {
          id: "terminal",
          name: input.apiKey.terminalMethodName,
          description: null,
          type: "terminal",
        },
        { id: API_KEY_METHOD, name: "API key", description: null, type: "credentials" },
      ]
    : undefined;
  const toState = (flow: Flow | null, owner: string): ProviderAuthState => {
    const mine = flow !== null && flow.owner === owner;
    const waiting = mine && flow.phase === "waiting";
    return {
      instanceId: input.instanceId,
      phase: flow?.phase ?? "idle",
      flowId: mine ? flow.id : null,
      authorizationUrl: null,
      expiresAt: null,
      message: flow?.message ?? null,
      credentialOwner: "provider",
      ...(methods ? { methods } : {}),
      interaction: !waiting
        ? null
        : flow.kind === "apiKey"
          ? {
              type: "credentials",
              id: flow.id,
              fields: [{ name: API_KEY_FIELD, label: input.apiKey!.fieldLabel, secret: true }],
            }
          : { type: "terminal", id: flow.id, output: flow.output, outputOffset: flow.offset },
    };
  };
  const current = (owner: string) =>
    SubscriptionRef.get(flowRef).pipe(Effect.map((flow) => toState(flow, owner)));
  const update = (id: string, change: (flow: Flow) => Flow) =>
    runSync(SubscriptionRef.update(flowRef, (flow) => (flow?.id === id ? change(flow) : flow)));

  const stop = Effect.sync(() => {
    const process = running;
    running = undefined;
    process?.kill();
  });
  yield* Effect.addFinalizer(() => stop);

  const run = Effect.fn("TerminalAuth.spawn")(function* (args: ReadonlyArray<string>, id: string) {
    const route = yield* leaseEgress;
    return yield* pty
      .spawn({
        shell: input.binaryPath,
        args: [...args],
        cwd: input.cwd,
        cols: 100,
        rows: 24,
        env: agentEnvironment({ ...input.env, TERM: "xterm-256color" }, route),
      })
      .pipe(
        Effect.mapError(() =>
          fail("start", `Could not run ${input.binaryPath}. Check the executable path.`),
        ),
        Effect.tap((process) =>
          Effect.sync(() => {
            const release = route?.retain?.();
            if (release) process.onExit(release);
            running = process;
            process.onData((data) =>
              update(id, (flow) => {
                const output = (flow.output + data).slice(-MAX_OUTPUT);
                return { ...flow, output, offset: flow.offset + data.length };
              }),
            );
          }),
        ),
      );
  }, Effect.scoped);

  const flowPrefix = input.agent.toLowerCase();
  const start = Effect.fn("TerminalAuth.start")(function* (
    owner: string,
    _stopSessions?: Effect.Effect<void, ProviderSetupError>,
    methodId?: string,
  ) {
    yield* stop;
    const id = `${flowPrefix}-login-${++sequence}`;
    if (input.apiKey && methodId === API_KEY_METHOD) {
      yield* SubscriptionRef.set<Flow | null>(flowRef, {
        id,
        kind: "apiKey",
        owner,
        phase: "waiting",
        output: "",
        offset: 0,
        message: null,
      });
      return yield* current(owner);
    }
    yield* SubscriptionRef.set<Flow | null>(flowRef, {
      id,
      kind: "terminal",
      owner,
      phase: "waiting",
      output: "",
      offset: 0,
      message: null,
    });
    const process = yield* run(input.loginArgs, id).pipe(
      Effect.tapError((error) =>
        SubscriptionRef.set<Flow | null>(flowRef, {
          id,
          kind: "terminal",
          owner,
          phase: "failed",
          output: "",
          offset: 0,
          message: error.detail,
        }),
      ),
    );
    process.onExit(({ exitCode }) => {
      if (running === process) running = undefined;
      update(id, (flow) =>
        flow.phase !== "waiting"
          ? flow
          : exitCode === 0
            ? { ...flow, phase: "succeeded", message: null }
            : {
                ...flow,
                phase: "failed",
                message: `${input.agent} sign-in did not finish. Try again.`,
              },
      );
      if (exitCode === 0) runFork(input.onCredentialsChanged);
    });
    return yield* current(owner);
  });

  const cancel = Effect.fn("TerminalAuth.cancel")(function* (owner: string, flowId: string) {
    const flow = yield* SubscriptionRef.get(flowRef);
    if (flow?.id === flowId && flow.phase === "waiting") {
      yield* SubscriptionRef.set<Flow | null>(flowRef, { ...flow, phase: "cancelled" });
      yield* stop;
    }
    return yield* current(owner);
  });

  const respond = Effect.fn("TerminalAuth.respond")(function* (
    owner: string,
    request: ProviderAuthRespondInput,
  ) {
    const flow = yield* SubscriptionRef.get(flowRef);
    const response = request.response;
    if (
      input.apiKey &&
      flow?.kind === "apiKey" &&
      flow.id === request.flowId &&
      flow.owner === owner &&
      flow.phase === "waiting" &&
      response.type === "credentials"
    ) {
      const apiKey = response.values[API_KEY_FIELD]?.trim() ?? "";
      if (!apiKey) return yield* fail("respond", "Enter an API key.");
      const settle = (change: (flow: Flow) => Flow) =>
        SubscriptionRef.update(flowRef, (latest) =>
          latest?.id === flow.id ? change(latest) : latest,
        );
      yield* settle((latest) => ({ ...latest, phase: "verifying" }));
      const exit = yield* Effect.exit(input.apiKey.login(apiKey));
      yield* settle((latest) =>
        exit._tag === "Success"
          ? { ...latest, phase: "succeeded", message: null }
          : {
              ...latest,
              phase: "failed",
              message: `${input.agent} could not save the API key. Check it and try again.`,
            },
      );
      if (exit._tag === "Success") yield* input.onCredentialsChanged;
      return yield* current(owner);
    }
    if (flow?.id !== request.flowId || flow.owner !== owner || running === undefined) {
      return yield* fail("respond", "This sign-in has ended. Start it again.");
    }
    if (response.type === "terminal") {
      if (response.size) running.resize(response.size.cols, response.size.rows);
      if (response.data.length > 0)
        running.write(PtyAdapter.ptyInput(response.data, response.binary));
    }
    return yield* current(owner);
  });

  const logout = Effect.fn("TerminalAuth.logout")(function* (
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) {
    yield* stopSessions;
    yield* stop;
    const id = `${flowPrefix}-logout-${++sequence}`;
    const process = yield* run(input.logoutArgs, id);
    yield* Effect.callback<void>((resume) => {
      process.onExit(() => resume(Effect.void));
    });
    running = undefined;
    yield* SubscriptionRef.set(flowRef, null);
    yield* input.onCredentialsChanged;
    return toState(null, "");
  });

  return {
    start,
    cancel,
    respond,
    logout,
    complete: (owner) => current(owner),
    subscribe: (owner) =>
      SubscriptionRef.changes(flowRef).pipe(Stream.map((flow) => toState(flow, owner))),
  } satisfies ProviderAuthController;
});

// The settings terminal shares the same credential lock and cancellation as the browser flow.
export const makeTerminalSignIn = Effect.fn("VibeBoss.makeTerminalSignIn")(function* (
  options: Pick<
    Parameters<typeof makeTerminalAuth>[0],
    "instanceId" | "agent" | "binaryPath" | "env" | "cwd" | "loginArgs"
  >,
) {
  const terminal = yield* makeTerminalAuth({
    ...options,
    logoutArgs: [],
    onCredentialsChanged: Effect.void,
  });
  if (!terminal) return undefined;
  return Effect.fn("VibeBoss.terminalSignIn")(function* (context: ProviderAuthFlowContext) {
    const owner = context.flowId;
    const started = yield* Effect.acquireRelease(
      terminal.start(owner, undefined, "terminal"),
      (state) =>
        state.flowId ? terminal.cancel(owner, state.flowId).pipe(Effect.asVoid) : Effect.void,
    );
    const flowId = started.flowId;
    if (!flowId)
      return yield* new ProviderSetupError({
        instanceId: options.instanceId,
        operation: "start",
        detail: "Could not open the sign-in terminal.",
      });
    yield* terminal.subscribe(owner).pipe(
      Stream.takeUntil(
        (state) =>
          state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled",
      ),
      Stream.runForEach((state) => {
        if (state.phase === "failed" || state.phase === "cancelled") {
          return Effect.fail(
            new ProviderSetupError({
              instanceId: options.instanceId,
              operation: "start",
              detail: state.message ?? "Terminal sign-in stopped.",
            }),
          );
        }
        const interaction = state.interaction;
        return interaction
          ? context.setInteraction(interaction, (response) =>
              terminal
                .respond(owner, {
                  instanceId: options.instanceId,
                  flowId,
                  interactionId: interaction.id,
                  response,
                })
                .pipe(Effect.asVoid),
            )
          : Effect.void;
      }),
    );
  });
});

export const terminalSignInMethod = {
  id: "terminal",
  name: "Terminal",
  description: null,
  type: "terminal",
} as const;
