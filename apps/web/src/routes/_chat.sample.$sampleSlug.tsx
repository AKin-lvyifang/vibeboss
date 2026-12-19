import { createFileRoute, notFound } from "@tanstack/react-router";

import { isSampleThreadSlug } from "../components/vibeboss/sampleProject/sampleProjectData";
import { VibeBossSampleThreadPage } from "../components/vibeboss/sampleProject/VibeBossSampleThreadPage";

// VibeBoss: a thread of the sidebar's sample project, bundled with the app.
export const Route = createFileRoute("/_chat/sample/$sampleSlug")({
  beforeLoad: ({ params }) => {
    if (!isSampleThreadSlug(params.sampleSlug)) throw notFound();
  },
  component: function SampleThreadRoute() {
    const { sampleSlug } = Route.useParams();
    return isSampleThreadSlug(sampleSlug) ? <VibeBossSampleThreadPage slug={sampleSlug} /> : null;
  },
});
