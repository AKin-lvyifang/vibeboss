type Instances = Readonly<Record<string, unknown>> | undefined;

// Settings arrive on the config stream after a create returns; until then a retry must not add a
// second instance for the same preset. Once the stream shows the instance the config is the truth,
// so removing it in Settings lets the guide add it again without a reload.
const createdByPreset = new Map<string, string>();

export const createdPresetInstance = (key: string) => createdByPreset.get(key);

export function rememberCreatedPresetInstance(
  key: string,
  instanceId: string,
  watch: (onInstances: (instances: Instances) => void) => () => void,
) {
  createdByPreset.set(key, instanceId);
  let stop: (() => void) | undefined;
  let done = false;
  const onInstances = (instances: Instances) => {
    if (done || !instances || !Object.hasOwn(instances, instanceId)) return;
    done = true;
    if (createdByPreset.get(key) === instanceId) createdByPreset.delete(key);
    stop?.();
  };
  stop = watch(onInstances);
  if (done) stop();
}
