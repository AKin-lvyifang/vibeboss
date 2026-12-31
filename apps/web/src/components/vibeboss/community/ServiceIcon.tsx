import type { ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { useState } from "react";
import { cn } from "../../../lib/utils";
import { usePluginText } from "../plugins/usePlugins";
import css from "./Community.module.css";

/** The service's own icon, or the first letter of its name when it has none that loads. */
export function ServiceIcon({
  plugin,
  className,
}: {
  plugin: Pick<ServiceListing, "name" | "icon">;
  className?: string;
}) {
  const text = usePluginText();
  const [failed, setFailed] = useState<string>();
  const { icon } = plugin;
  if (icon && failed !== icon)
    return (
      <span className={cn(css.icon, className)}>
        <img
          alt=""
          src={icon}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(icon)}
        />
      </span>
    );
  return (
    <span aria-hidden className={cn(css.letter, className)}>
      <span>{Array.from(text(plugin.name))[0]}</span>
    </span>
  );
}
