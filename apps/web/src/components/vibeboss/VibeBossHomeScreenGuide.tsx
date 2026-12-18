import { Dialog as DialogPrimitive } from "@animate-ui/react/primitives/base-ui/dialog";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  CircleCheckIcon,
  DownloadIcon,
  EllipsisVerticalIcon,
  ShareIcon,
  SquarePlusIcon,
} from "lucide-react";
import { createContext, use, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { usePrimaryEnvironment } from "~/state/environments";
import { Button, InlineButton } from "../ui/button";
import { Dialog, DialogClose, DialogPortal } from "../ui/dialog";
import { SidebarMenuButton, useSidebar } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { useSetupGuideStore } from "./VibeBossSetupGuideStore";
import {
  homeScreenBrowser,
  readInstallState,
  requestHomeScreenInstall,
  subscribeToInstallState,
} from "./homeScreenInstall";

const Entry = createContext<ReactNode>(null);

export function VibeBossHomeScreenEntry() {
  return use(Entry);
}

export function VibeBossHomeScreenGuide({ children }: { children: ReactNode }) {
  if (!homeScreenBrowser) return children;
  return <PhoneGuide>{children}</PhoneGuide>;
}

function PhoneGuide({ children }: { children: ReactNode }) {
  const gt = useGT();
  const environment = usePrimaryEnvironment();
  const setupGuideOpen = useSetupGuideStore((state) => state.open);
  const standalone = useMediaQuery("(display-mode: standalone)");
  const { setOpenMobile, isMobile, mobileSheetMounted, setOpen: setSidebarOpen } = useSidebar();
  const popupRef = useRef<HTMLDivElement>(null);
  const install = useSyncExternalStore(subscribeToInstallState, readInstallState);
  const [dismissed, setDismissed] = useLocalStorage(
    "vibeboss:home-screen-dismissed",
    false,
    Schema.Boolean,
  );
  const [open, setOpen] = useState(!dismissed);
  const [prompting, setPrompting] = useState(false);
  const safari = homeScreenBrowser === "safari";

  function dismiss() {
    setOpen(false);
    if (dismissed) return;
    setDismissed(true);
    const id = toastManager.add({
      title: safari
        ? gt`You can add to the Home Screen from the sidebar.`
        : gt`You can install from the sidebar.`,
      data: { hideProgressBar: true, actionVariant: "link" },
      timeout: 4600,
      actionProps: {
        children: gt`Open sidebar`,
        onClick: () => {
          toastManager.close(id);
          if (isMobile) setOpenMobile(true);
          else setSidebarOpen(true);
        },
      },
    });
  }

  async function installApp() {
    setPrompting(true);
    const choice = await requestHomeScreenInstall();
    setPrompting(false);
    if (choice === "dismissed") dismiss();
    if (choice === "accepted") setDismissed(true);
  }

  const visible =
    !standalone && install !== "installed" && environment?.connection.phase === "connected";
  const entry = visible ? (
    <SidebarMenuButton
      size="lg"
      onClick={() => {
        setOpenMobile(false);
        setOpen(true);
      }}
    >
      <span className="flex items-center gap-2.5 text-info-foreground">
        {safari ? <SquarePlusIcon className="size-5" /> : <DownloadIcon className="size-5" />}
        {safari ? gt`Add to Home Screen` : gt`Add to home screen`}
      </span>
    </SidebarMenuButton>
  ) : null;

  return (
    <Entry value={entry}>
      {children}
      {visible && !setupGuideOpen && (
        <Dialog
          open={open && !(isMobile && mobileSheetMounted)}
          onOpenChange={(next) => {
            if (!next) dismiss();
          }}
        >
          <DialogPortal>
            <DialogPrimitive.Backdrop
              forceRender
              className="fixed inset-0 z-50 bg-black/25 dark:bg-black/50"
            />
            <DialogPrimitive.Viewport className="fixed inset-0 z-50 flex items-end justify-center px-3.5 pb-safe">
              <DialogPrimitive.Popup
                ref={popupRef}
                initialFocus={popupRef}
                data-side="bottom"
                className="relative mb-4 w-full max-w-sm rounded-2xl border bg-card p-4.5 text-card-foreground shadow-xl outline-none data-[safari=true]:mb-7"
                data-safari={safari}
              >
                <div className="flex items-center gap-3">
                  <img
                    src="/apple-touch-icon.png"
                    alt=""
                    className="size-12 shrink-0 rounded-xl shadow-sm ring-1 ring-border"
                  />
                  <div className="min-w-0 flex-1">
                    <DialogPrimitive.Title className="text-lg leading-snug font-semibold text-balance">
                      {safari ? gt`Home Screen shortcut` : gt`Home screen shortcut`}
                    </DialogPrimitive.Title>
                    <DialogPrimitive.Description className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
                      <CircleCheckIcon className="size-4 shrink-0 text-success-foreground" />
                      <span className="line-clamp-2 wrap-anywhere">{gt`Connected to ${{ label: environment.label }}`}</span>
                    </DialogPrimitive.Description>
                  </div>
                  <div className="-mt-2 -mr-2 self-start">
                    <DialogClose render={<Button variant="ghost-muted" size="sm-touch" />}>
                      {gt({ context: "dismiss the home screen guide" })`Maybe later`}
                    </DialogClose>
                  </div>
                </div>
                {safari ? (
                  <SafariSteps />
                ) : install || prompting ? (
                  <div className="mt-4 grid">
                    <Button size="xl" disabled={prompting} onClick={installApp}>
                      <DownloadIcon />
                      {gt`Add to home screen`}
                    </Button>
                  </div>
                ) : (
                  <div className="mt-4 flex items-center justify-center gap-2 border-t pt-4 text-sm font-medium">
                    <EllipsisVerticalIcon className="size-5 shrink-0" />
                    <T>Chrome menu</T>
                    <ArrowRightIcon className="size-4 shrink-0 text-muted-foreground" />
                    {gt`Add to Home Screen`}
                  </div>
                )}
              </DialogPrimitive.Popup>
            </DialogPrimitive.Viewport>
          </DialogPortal>
        </Dialog>
      )}
    </Entry>
  );
}

function pointToShare(arrow: SVGSVGElement | null) {
  if (!arrow || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  arrow.animate([{ translate: "0 -3px" }, { translate: "0 2px" }, { translate: "0 -3px" }], {
    duration: 600,
    iterations: 2,
    easing: "ease-in-out",
  });
}

function SafariSteps() {
  const gt = useGT();
  const [point, setPoint] = useState(0);
  return (
    <div className="mt-4 flex items-center justify-evenly gap-1.5 border-t pt-4 text-sm font-medium">
      <InlineButton
        tone="picker"
        aria-label={gt`Show where to tap Share in Safari`}
        onClick={() => setPoint(point + 1)}
      >
        <span className="flex items-center gap-1 text-info-foreground">
          <T>
            Tap <ShareIcon className="size-5 shrink-0" /> Share
          </T>
        </span>
      </InlineButton>
      <ArrowRightIcon className="size-4.5 shrink-0 text-muted-foreground" />
      <span className="flex items-center gap-1">
        <T>
          <SquarePlusIcon className="size-5 shrink-0" /> Add to Home Screen
        </T>
      </span>
      <span className="pointer-events-none absolute top-full left-1/2 mt-1 -translate-x-1/2 text-info-foreground">
        <ArrowDownIcon key={point} ref={pointToShare} className="size-6" />
      </span>
    </div>
  );
}
