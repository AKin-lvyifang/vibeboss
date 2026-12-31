interface Mount {
  id: string;
  close: () => void;
  pending: number;
  exitTimer?: ReturnType<typeof setTimeout>;
}

const EXIT_GRACE_MS = 2_000;

export function createPluginMounts() {
  let current: Mount | undefined;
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
    activate(id: string, close: () => void) {
      replace({ id, close, pending: 0 });
    },
    clear() {
      replace();
      // A storage refresh may leave a native job running. Only leaving the page
      // starts the grace period for outstanding writes on all its mounts.
      for (const mount of retired) {
        mount.exitTimer ??= setTimeout(() => close(mount), EXIT_GRACE_MS);
      }
    },
    acquire() {
      const mount = current;
      if (!mount) return;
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
