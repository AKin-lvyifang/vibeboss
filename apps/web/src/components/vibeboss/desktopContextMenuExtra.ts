/**
 * One item the app adds above the desktop's native context menu. A right-click makes an offer
 * while its `contextmenu` event runs; the desktop takes it once when it builds that menu. Every
 * `contextmenu` clears the offer first, so one right-click's offer never reaches another's menu.
 */
interface ContextMenuOffer {
  readonly id: number;
  readonly label: string;
  readonly run: () => void;
  readonly at: number;
}

// The desktop asks within a frame of the right-click; an older offer belongs to a menu that never asked.
const OFFER_TTL_MS = 1_000;

let offered: ContextMenuOffer | null = null;
let taken: ContextMenuOffer | null = null;
let nextOfferId = 1;
let installed = false;

/** True when `view` is the desktop app window whose native menu can take an offer. */
export function desktopContextMenuExtraAvailable(view: Window | null): boolean {
  return view === window && window.desktopBridge?.setVibeBossContextMenuExtra !== undefined;
}

function install(): boolean {
  if (installed) return true;
  const bridge = window.desktopBridge;
  if (!bridge?.setVibeBossContextMenuExtra) return false;
  installed = true;
  window.addEventListener(
    "contextmenu",
    () => {
      offered = null;
    },
    { capture: true },
  );
  bridge.setVibeBossContextMenuExtra({
    take: () => {
      taken = offered && performance.now() - offered.at <= OFFER_TTL_MS ? offered : null;
      offered = null;
      return taken ? { id: taken.id, label: taken.label } : null;
    },
    accept: (id) => {
      if (taken?.id !== id) return;
      const { run } = taken;
      taken = null;
      run();
    },
  });
  return true;
}

/** Offers `label` atop the native menu this right-click opens. Call during its `contextmenu`. */
export function offerDesktopContextMenuItem(label: string, run: () => void): boolean {
  if (!install()) return false;
  offered = { id: nextOfferId++, label, run, at: performance.now() };
  return true;
}
