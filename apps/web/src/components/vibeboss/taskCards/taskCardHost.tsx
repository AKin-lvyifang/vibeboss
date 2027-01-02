import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  TaskCardGate,
  TaskCardPrAction,
  TaskCardPriority,
  TaskCardPullRequest,
  TaskCardRole,
  TaskCardSize,
} from "@t3tools/contracts/vibebossTaskCards";
import type {
  TaskCardEntry,
  TaskCardViewTarget,
} from "@t3tools/client-runtime/vibeboss-task-cards";
import { createContext, type ReactNode, use } from "react";

export interface TaskCardMachine {
  readonly label: string;
  readonly kind: EnvironmentMachineKind;
  readonly online: boolean;
}

/** Something the user does to one card. */
export type TaskCardCommand =
  | { readonly kind: "dispatch" }
  | { readonly kind: "answer"; readonly askId: string; readonly optionId: string }
  | {
      readonly kind: "pullRequest";
      readonly pullRequest: TaskCardPullRequest;
      readonly action: TaskCardPrAction;
    }
  | { readonly kind: "rework"; readonly text: string }
  | { readonly kind: "move"; readonly to: "later" | "start" | "resume" | "recall" }
  | {
      readonly kind: "saveIdea";
      readonly change: {
        /** Null puts it under no project. */
        readonly projectId?: ProjectId | null;
        readonly size?: TaskCardSize;
        readonly priority?: TaskCardPriority;
      };
    }
  | { readonly kind: "removeIdea" }
  | { readonly kind: "settle"; readonly settled: boolean }
  | {
      readonly kind: "setAsk";
      readonly target: { readonly stepId: string } | { readonly gate: TaskCardGate };
      readonly ask: boolean;
    }
  | { readonly kind: "follow"; readonly followed: boolean };

/** An agent as drawn beside a name: its own logo and the model it runs. */
export type TaskCardAgent = Pick<TaskCardRole, "driver" | "providerInstanceId" | "model">;

/**
 * Everything the cards need from the app around them. The cards draw what they are given, so the
 * same ones show live tasks, sample data and a card in a conversation.
 */
export interface TaskCardHost {
  readonly machine: (environmentId: EnvironmentId) => TaskCardMachine;
  readonly projectIcon: (entry: TaskCardEntry, className: string) => ReactNode;
  /** Projects an idea can go to: those of the computer it is kept on. */
  readonly projectsOf: (
    entry: TaskCardEntry,
  ) => ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly agentIcon: (entry: TaskCardEntry, agent: TaskCardAgent) => ReactNode;
  readonly modelName: (entry: TaskCardEntry, agent: TaskCardAgent) => string | null;
  /** A time of day the reader's own way, such as "Friday 9:00". */
  readonly formatWhen: (iso: string) => string;
  /** False when this client may not do it on the card's machine. */
  readonly may: (entry: TaskCardEntry, kind: TaskCardCommand["kind"]) => boolean;
  /** True from the click until the machine answered. */
  readonly isBusy: (entry: TaskCardEntry) => boolean;
  /** Says itself what went wrong. Resolves to whether it worked. */
  readonly run: (entry: TaskCardEntry, command: TaskCardCommand) => Promise<boolean>;
  /** Writing what is wrong with a card, one card at a time. */
  readonly rework: { readonly key: string; readonly text: string } | null;
  readonly setRework: (rework: { readonly key: string; readonly text: string } | null) => void;
  /** Takes the user to where they write what is wrong. */
  readonly startRework: (entry: TaskCardEntry) => void;
  /** In the task's own conversation, writing to the lead is all it takes to send work back. */
  readonly isHere: (entry: TaskCardEntry) => boolean;
  readonly openThread: (entry: TaskCardEntry, threadId: ThreadId) => void;
  readonly openPullRequest: (entry: TaskCardEntry, pullRequest: TaskCardPullRequest) => void;
  /** The plan or the designs a question is about. */
  readonly openView: (
    entry: TaskCardEntry,
    target: Exclude<TaskCardViewTarget, "pullRequest" | "report" | "details">,
  ) => void;
  readonly openDetails: (entry: TaskCardEntry, options?: { readonly report?: boolean }) => void;
}

const Host = createContext<TaskCardHost | null>(null);

export const TaskCardHostProvider = Host.Provider;

export function useTaskCardHost(): TaskCardHost {
  const host = use(Host);
  if (host === null) throw new Error("Task cards need a TaskCardHostProvider around them");
  return host;
}
