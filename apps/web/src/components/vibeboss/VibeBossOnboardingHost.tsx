import { lazy, Suspense } from "react";

import { VibeBossOnboardingInstallDock } from "./VibeBossOnboardingInstallDock";
import { useOnboardingStore } from "./VibeBossOnboardingStore";

// The comic and its styles load only when it opens; the drawings load per chapter from /onboarding.
const VibeBossOnboardingDialog = lazy(() =>
  import("./VibeBossOnboardingDialog").then((module) => ({
    default: module.VibeBossOnboardingDialog,
  })),
);

/** Mounted once above the routes: the quick-start comic while it is open, and its install progress. */
export function VibeBossOnboardingHost() {
  const open = useOnboardingStore((state) => state.open);
  const startChapter = useOnboardingStore((state) => state.startChapter);
  const session = useOnboardingStore((state) => state.session);
  return (
    <>
      {open ? (
        <Suspense fallback={null}>
          <VibeBossOnboardingDialog key={session} startChapter={startChapter} />
        </Suspense>
      ) : null}
      <VibeBossOnboardingInstallDock />
    </>
  );
}
