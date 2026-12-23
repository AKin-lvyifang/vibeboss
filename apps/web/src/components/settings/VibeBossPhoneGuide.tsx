import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { ShimmeringText } from "../animate-ui/primitives/texts/shimmering";
import { Badge } from "../ui/badge";

export function VibeBossPhoneBadge({ placement }: { placement: "nav" | "title" }) {
  const gt = useGT();
  const [replay, setReplay] = useState(0);
  const nav = placement === "nav";
  return (
    <Badge
      variant="error"
      size="sm"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setReplay((value) => value + 1);
      }}
    >
      <ShimmeringText
        text={nav ? gt({ context: "compact new feature badge" })`New!` : gt`New! Remote control`}
        duration={0.76}
        delay={nav ? 0.21 : 0.55}
        replay={replay}
      />
    </Badge>
  );
}

export function VibeBossSignInOffer({
  problem,
  children,
}: {
  problem: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="settings-row"
      className="grid grid-cols-[minmax(0,1fr)_fit-content(76%)] items-center gap-1.5 px-2 py-3 sm:gap-3 sm:px-4"
    >
      <div className="min-w-0">
        <h3 className="text-sm font-medium text-balance text-foreground wrap-anywhere">
          <T>
            <span className="text-destructive-foreground underline underline-offset-3">
              Sign in for free
            </span>{" "}
            to try remote control
          </T>
        </h3>
        {problem ? (
          <p role="status" className="mt-1 text-xs text-destructive wrap-anywhere">
            {problem}
          </p>
        ) : null}
      </div>
      {children}
    </div>
  );
}
