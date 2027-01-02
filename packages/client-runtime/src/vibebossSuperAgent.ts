import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  SuperAgentAutoStart,
  SuperAgentError,
  SuperAgentHost,
  SuperAgentState,
} from "@t3tools/contracts/vibebossSuperAgent";
import {
  TASK_CARD_GATES,
  type TaskCardGate,
  type TaskCardSettings,
  type TaskCardSettingsPatch,
  type TaskCardSize,
} from "@t3tools/contracts/vibebossTaskCards";
import { type M, mSource, msg, type Msg } from "gt-i18n";

import type { EnvironmentConnectionPhase } from "./connection/presentation.ts";

export interface SuperAgentMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** connecting is a first try whose outcome is open, so it must not read as offline. */
  readonly status: "online" | "connecting" | "offline";
  /** The last state it reported. Kept while it is offline. */
  readonly state: SuperAgentState | null;
}

export const superAgentMachineStatus = (
  phase: EnvironmentConnectionPhase,
): SuperAgentMachine["status"] =>
  phase === "connected" ? "online" : phase === "connecting" ? "connecting" : "offline";

/** The host every client agrees on. Null until the Super Agent is first opened. */
export function chooseSuperAgentHost(
  machines: ReadonlyArray<Pick<SuperAgentMachine, "state">>,
): SuperAgentHost | null {
  return machines.reduce<SuperAgentHost | null>((best, { state }) => {
    const host = state?.host;
    if (!host) return best;
    if (best === null || host.epoch > best.epoch) return host;
    return host.epoch === best.epoch && host.environmentId < best.environmentId ? host : best;
  }, null);
}

export interface SuperAgentTakeover {
  readonly from: SuperAgentMachine;
  /** Null when no connected machine could run it. */
  readonly to: SuperAgentMachine | null;
}

/** Set while the host is offline: `to` carries on, the machine in use before any other. */
export function superAgentTakeover(
  machines: ReadonlyArray<SuperAgentMachine>,
  here: EnvironmentId | null,
): SuperAgentTakeover | null {
  const host = chooseSuperAgentHost(machines);
  const from = machines.find((machine) => machine.environmentId === host?.environmentId);
  if (from?.status !== "offline") return null;
  const ready = machines.filter((machine) => machine.status === "online");
  return {
    from,
    to: ready.find((machine) => machine.environmentId === here) ?? ready[0] ?? null,
  };
}

const FIND_HOST_ATTEMPTS = 2;
/** The plan allows 25 seconds for both tries together. */
const FIND_HOST_ATTEMPT_MS = 12_500;

/** Looks for an offline host before another machine takes over: it may only have blinked. */
export async function findSuperAgentHost(input: {
  readonly retry: () => void;
  readonly isOnline: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  readonly signal: AbortSignal;
}): Promise<"found" | "lost" | "stopped"> {
  const { signal } = input;
  for (let attempt = 0; attempt < FIND_HOST_ATTEMPTS; attempt += 1) {
    if (signal.aborted) return "stopped";
    if (input.isOnline()) return "found";
    input.retry();
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        unsubscribe();
        signal.removeEventListener("abort", finish);
        resolve();
      };
      // oxlint-disable-next-line effecttsgo/global-timers -- Clients call this outside an Effect runtime.
      const timer = setTimeout(finish, FIND_HOST_ATTEMPT_MS);
      const unsubscribe = input.subscribe(() => {
        if (input.isOnline()) finish();
      });
      signal.addEventListener("abort", finish);
    });
  }
  return signal.aborted ? "stopped" : input.isOnline() ? "found" : "lost";
}

/**
 * Finds the computer to talk to while the host is away. Whoever asks meanwhile shares the same
 * search, so the host is taken over at most once.
 */
export function createSuperAgentReach() {
  let running: { stop: AbortController; result: Promise<EnvironmentId | null> } | null = null;
  return {
    reach(input: {
      readonly host: EnvironmentId;
      readonly find: (signal: AbortSignal) => ReturnType<typeof findSuperAgentHost>;
      /** Resolves to the new host, or to null when it did not move. */
      readonly takeOver: () => Promise<EnvironmentId | null>;
    }): Promise<EnvironmentId | null> {
      if (running) return running.result;
      const stop = new AbortController();
      const look = async () => {
        const outcome = await input.find(stop.signal);
        if (outcome === "found") return input.host;
        return outcome === "lost" ? input.takeOver() : null;
      };
      const result = look().finally(() => {
        running = null;
      });
      running = { stop, result };
      return result;
    },
    stop: () => running?.stop.abort(),
  };
}

/** Whether a step asks first. Null when tasks of that size have no such step. */
export function taskCardGate(
  settings: TaskCardSettings,
  projectId: ProjectId | null,
  gate: TaskCardGate,
  size: TaskCardSize,
): boolean | null {
  const shared = settings.gates[gate][size];
  if (projectId === null || shared === null) return shared;
  const cells = settings.projects.find((project) => project.projectId === projectId)?.cells;
  return cells?.find((cell) => cell.gate === gate && cell.size === size)?.ask ?? shared;
}

export const taskCardGateDiffers = (
  settings: TaskCardSettings,
  projectId: ProjectId | null,
  gate: TaskCardGate,
  size: TaskCardSize,
) => taskCardGate(settings, projectId, gate, size) !== settings.gates[gate][size];

export const taskCardGateDifferences = (settings: TaskCardSettings, projectId: ProjectId) =>
  settings.projects
    .find((project) => project.projectId === projectId)
    ?.cells.filter((cell) => taskCardGateDiffers(settings, projectId, cell.gate, cell.size))
    .length ?? 0;

/** How many times a task of this size stops for the user at most. */
export const taskCardGateStops = (
  settings: TaskCardSettings,
  projectId: ProjectId | null,
  size: TaskCardSize,
) =>
  TASK_CARD_GATES.filter((gate) => taskCardGate(settings, projectId, gate, size) === true).length;

/** What the server will make of a patch, to show it before the answer. */
export function patchTaskCardSettings(
  settings: TaskCardSettings,
  patch: TaskCardSettingsPatch,
): TaskCardSettings {
  if (patch.kind === "directCards") return { ...settings, directCards: patch.directCards };
  if (patch.kind === "retries") return { ...settings, retries: patch.retries };
  const others = settings.projects.filter((project) => project.projectId !== patch.projectId);
  if (patch.kind === "resetProject") return { ...settings, projects: others };
  const { gate, size, ask, projectId } = patch;
  if (settings.gates[gate][size] === null) return settings;
  const gates =
    projectId === null
      ? { ...settings.gates, [gate]: { ...settings.gates[gate], [size]: ask } }
      : settings.gates;
  const own = settings.projects.find((project) => project.projectId === projectId)?.cells ?? [];
  const projects =
    projectId === null
      ? settings.projects
      : [
          ...others,
          {
            projectId,
            cells: [
              ...own.filter((cell) => cell.gate !== gate || cell.size !== size),
              { gate, size, ask },
            ],
          },
        ];
  return {
    ...settings,
    gates,
    projects: projects.flatMap((project) => {
      const cells = project.cells.filter((cell) => gates[cell.gate][cell.size] !== cell.ask);
      return cells.length > 0 ? [{ ...project, cells }] : [];
    }),
  };
}

export const clockHour = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
export const autoStartHours = ({
  fromHour,
  toHour,
}: Pick<SuperAgentAutoStart, "fromHour" | "toHour">) =>
  `${clockHour(fromHour)}–${clockHour(toHour)}`;

/** The number on the Super Agent's icon. Nothing waiting shows nothing, not a zero. */
export const waitingCountLabel = (count: number) =>
  count <= 0 ? null : count > 99 ? "99+" : String(count);

const ERRORS: Readonly<Record<SuperAgentError["code"], string | Msg>> = {
  not_host: msg`The Super Agent runs on another computer now. Try again`,
  conflict: msg`This was just changed elsewhere. The latest is shown now`,
  not_found: msg`This is gone. The latest is shown now`,
  unavailable: msg`This computer does not support that yet. Update it and try again`,
  failed: msg`That did not work. Try again`,
};
/** The server's own detail is for logs; people get a sentence in their language. */
export const superAgentErrorText = (code: SuperAgentError["code"], resolve: M = mSource) =>
  resolve(ERRORS[code]);

/**
 * Opens the Super Agent now, and again each time `subscribe` calls: right after a start no agent
 * has been checked yet, so the first try is refused. Returns how to stop.
 */
export function openSuperAgent<Result>(io: {
  readonly open: () => Promise<Result>;
  readonly subscribe: ((retry: () => void) => () => void) | undefined;
  readonly onResult: (result: Result) => void;
}) {
  let latest = 0;
  const attempt = () => {
    const mine = ++latest;
    void io.open().then((result) => {
      if (mine === latest) io.onResult(result);
    });
  };
  attempt();
  const unsubscribe = io.subscribe?.(attempt);
  return () => {
    latest = 0;
    unsubscribe?.();
  };
}
