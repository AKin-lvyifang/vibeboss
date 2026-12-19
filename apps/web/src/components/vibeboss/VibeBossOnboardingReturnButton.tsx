import { Dialog as DialogPrimitive } from "@animate-ui/react/primitives/base-ui/dialog";
import { T } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";

import { Button } from "../ui/button";
import { returnToOnboarding, useOnboardingStore } from "./VibeBossOnboardingStore";

/** Shown in Settings while the quick start waits for a setting: closes Settings, reopens the guide where it was. */
export function VibeBossOnboardingReturnButton() {
  const waiting = useOnboardingStore((state) => state.returnTo !== null);
  if (!waiting) return null;
  return (
    <DialogPrimitive.Close
      render={<Button size="sm" variant="outline" />}
      onClick={() => returnToOnboarding()}
    >
      <ChevronLeftIcon />
      <T>Back to the quick start</T>
    </DialogPrimitive.Close>
  );
}
