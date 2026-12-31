interface Mount {
  id: string;
  digest: string;
  close: () => void;
  pending: number;
  exitTimer?: ReturnType<typeof setTimeout>;
}

const EXIT_GRACE_MS = 2_000;

export function createPluginMounts() {
  let current: Mount | undefined;
  let suspended: PromiseWithResolvers<boolean> | undefined;
  const retired = new Set<Mount>();

  function close(mount: Mount) {
    if (!retired.delete(mount)) return;
    clearTimeout(mount.exitTimer);
    mount.close();
  }

  function replace(next?: Mount) {
    const previous = current;
    current = next;
    if (!previous) return;
    if (previous.pending === 0) previous.close();
    else retired.add(previous);
  }

  return {
    suspend() {
      // The server releases the entire connection. Do not send close or
      // replay any calls already dispatched through that connection.
      current = undefined;
      suspended ??= Promise.withResolvers<boolean>();
    },
    activate(id: string, digest: string, close: () => void) {
      replace({ id, digest, close, pending: 0 });
      suspended?.resolve(true);
      suspended = undefined;
    },
    clear() {
      suspended?.resolve(false);
      suspended = undefined;
      replace();
      // A storage refresh may leave a native job running. Only leaving the page
      // starts the grace period for outstanding writes on all its mounts.
      for (const mount of retired) {
        mount.exitTimer ??= setTimeout(() => close(mount), EXIT_GRACE_MS);
      }
    },
    async acquire(digest: string) {
      while (suspended) {
        if (!(await suspended.promise)) return;
      }
      const mount = current;
      // A new version may already be active before the catalog remounts its iframe.
      if (!mount || mount.digest !== digest) return;
      mount.pending++;
      return {
        mountId: mount.id,
        release() {
          mount.pending--;
          if (mount.pending === 0) close(mount);
        },
      };
    },
  };
}
