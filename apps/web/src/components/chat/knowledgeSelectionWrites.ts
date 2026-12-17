// One chain per environment + conversation. A write carries the entire latest choice,
// so a later successful write can also recover from a failed earlier one.
const pending = new Map<string, Promise<boolean>>();

export function saveKnowledgeSelection(key: string, write: () => Promise<boolean>) {
  const prior = pending.get(key);
  const request = (prior ? prior.then(write) : write()).catch(() => false);
  pending.set(key, request);
  return request.then((saved) => {
    if (pending.get(key) !== request) return null;
    pending.delete(key);
    return saved;
  });
}

/** Do not dispatch while a newer choice is queued behind the one we first observed. */
export function pendingKnowledgeSelection(key: string) {
  const current = pending.get(key);
  if (!current) return null;
  return (async () => {
    let saved = await current;
    for (let next = pending.get(key); next; next = pending.get(key)) saved = await next;
    return saved;
  })();
}
