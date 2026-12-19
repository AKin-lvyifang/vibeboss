import { lazy, Suspense } from "react";

import { useOnboardingStore } from "./VibeBossOnboardingStore";

// The comic and its styles load only when it opens; the drawings load per chapter from /onboarding.
const VibeBossOnboardingDialog = lazy(() =>
  import("./VibeBossOnboardingDialog").then((module) => ({
    default: module.VibeBossOnboardingDialog,
  })),
);

/** Mounted once above the routes. Shows the quick-start comic while the store says it is open. */
export function VibeBossOnboardingHost() {
  const open = useOnboardingStore((state) => state.open);
  const startChapter = useOnboardingStore((state) => state.startChapter);
  const session = useOnboardingStore((state) => state.session);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <VibeBossOnboardingDialog key={session} startChapter={startChapter} />
    </Suspense>
  );
}
