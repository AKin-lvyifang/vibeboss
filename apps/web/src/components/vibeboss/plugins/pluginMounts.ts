interface Mount {
  id: string;
  close: () => void;
  pending: number;
}

export function createPluginMounts() {
  let current: Mount | undefined;

  function replace(next?: Mount) {
    const previous = current;
    current = next;
    if (previous?.pending === 0) previous.close();
  }

  return {
    activate(id: string, close: () => void) {
      replace({ id, close, pending: 0 });
    },
    clear: () => replace(),
    acquire() {
      const mount = current;
      if (!mount) return;
      mount.pending++;
      return {
        mountId: mount.id,
        release() {
          mount.pending--;
          if (current !== mount && mount.pending === 0) mount.close();
        },
      };
    },
  };
}
