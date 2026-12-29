import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrganizeResult } from "@t3tools/contracts/vibeboss";
import { create } from "zustand";

export type OrganizeStep =
  | {
      readonly kind: "running";
      readonly startedAt: number;
      readonly model: string;
      readonly agents: ReadonlyArray<string>;
      readonly abort: AbortController;
    }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "preview";
      readonly result: OrganizeResult;
      /** The proposed common rules, as edited by the user. */
      readonly common: string;
      readonly error: string | null;
    };

interface RulesFlow {
  readonly step: OrganizeStep | null;
  /** The last organizing, which can be taken back while the config is still what it wrote. */
  readonly undo: {
    readonly id: string;
    readonly configVersion: string;
    readonly agents: number;
  } | null;
  /** Paths the last write could not reach; a later read of the state no longer tells. */
  readonly unwritten: ReadonlyArray<string>;
}

const EMPTY: RulesFlow = { step: null, undo: null, unwritten: [] };

/** Kept outside the page, so an organizing run survives leaving it. Gone after a reload. */
const useStore = create<Readonly<Record<string, RulesFlow>>>()(() => ({}));

export const useRulesFlow = (environmentId: EnvironmentId | null) =>
  useStore((flows) => flows[environmentId ?? ""] ?? EMPTY);

export const readRulesFlow = (environmentId: EnvironmentId) =>
  useStore.getState()[environmentId] ?? EMPTY;

export const setRulesFlow = (environmentId: EnvironmentId, next: Partial<RulesFlow>) =>
  useStore.setState({ [environmentId]: { ...readRulesFlow(environmentId), ...next } });
