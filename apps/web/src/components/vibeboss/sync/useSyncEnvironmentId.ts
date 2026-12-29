import { usePrimaryEnvironment, useEnvironments } from "../../../state/environments";

const canSync = (environment: ReturnType<typeof usePrimaryEnvironment>) =>
  environment?.serverConfig?.environment.capabilities.linkFileSync === true;

/** The environment whose sync group the page shows: this machine's own, or the first that has one when there is none here. */
export function useSyncEnvironmentId() {
  const primary = usePrimaryEnvironment();
  const { environments } = useEnvironments();
  if (primary !== null) return canSync(primary) ? primary.environmentId : null;
  return (
    environments.find(
      (environment) => environment.connection.phase === "connected" && canSync(environment),
    )?.environmentId ?? null
  );
}
