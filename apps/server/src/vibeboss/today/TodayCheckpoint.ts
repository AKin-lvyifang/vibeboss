// oxlint-disable effecttsgo/node-builtin-import -- detect changed snapshots and progress before resuming.
import * as NodeCrypto from "node:crypto";

export function fingerprint(...parts: readonly unknown[]): string {
  return NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function validPosition(next: number, step: number, count: number) {
  return (
    Number.isSafeInteger(next) &&
    next >= 0 &&
    next <= count &&
    Number.isSafeInteger(step) &&
    step >= 0 &&
    step <= next &&
    (next === 0) === (step === 0)
  );
}

export function validWindow(start: string, end: string) {
  const localIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;
  return localIso.test(start) && localIso.test(end) && Date.parse(start) <= Date.parse(end);
}
