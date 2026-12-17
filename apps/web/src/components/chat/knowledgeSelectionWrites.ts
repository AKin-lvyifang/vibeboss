// One chain per environment + conversation. A write carries the entire latest choice,
// so a later successful write can also recover from a failed earlier one.
const pending = new Map<string, Promise<boolean>>();

export function saveKnowledgeSelection(key: string, write: () => Promise<boolean>) {
  const prior = pending.get(key);
  const request = (prior ? prior.then(write) : write()).catch(() => false);
  pending.set(key, request);
  return request.then((saved) => {
    if (pending.get(key) !== request) return null;
    // A fast failure must still veto the next send after the control rolls back.
    if (saved) pending.delete(key);
    return saved;
  });
}

/** Do not dispatch while a newer choice is queued behind the one we first observed. */
export function pendingKnowledgeSelection(key: string) {
  const current = pending.get(key);
  if (!current) return null;
  return (async () => {
    let observed = current;
    while (true) {
      const saved = await observed;
      const next = pending.get(key);
      if (!next) return saved;
      if (next === observed) {
        pending.delete(key);
        return saved;
      }
      observed = next;
    }
  })();
}
