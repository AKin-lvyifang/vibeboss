import { createFileRoute, notFound } from "@tanstack/react-router";
import { VIBEBOSS_WRAPPED } from "../vibeboss";

import { WrappedPage } from "../components/wrapped/WrappedPage";
import { markWrappedOpened } from "../state/wrappedNotice";

export const Route = createFileRoute("/wrapped")({
  beforeLoad: () => {
    if (!VIBEBOSS_WRAPPED) throw notFound();
  },
  onEnter: markWrappedOpened,
  component: WrappedPage,
});
