import { requireNativeModule } from "expo";
import { File } from "expo-file-system";
import { Image } from "expo-image";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { launchImageLibraryAsync } from "expo-image-picker";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import * as Dialog from "../components/ui/Dialog";
import { ListActionRow } from "../components/ui/ListActionRow";
import { ListChoiceRow } from "../components/ui/ListChoiceRow";
import { SettingsSection } from "../features/settings/components/SettingsSection";
import { SettingsSwitchRow } from "../features/settings/components/SettingsSwitchRow";
import { uuidv4 } from "../lib/uuid";
import { saveMobilePreferences } from "../state/preferences";
import { useAtomCommand } from "../state/use-atom-command";
import { imageFile, savedImage, useBrandPreferences } from "./appearance";
import { VibeBossAvatar } from "./VibeBossAvatar";

const appIcons = requireNativeModule<{
  currentAppIcon(): Promise<string | null>;
  setAppIcon(name: string | null): Promise<void>;
}>("T3NativeControls");

function AppIcons() {
  const gt = useGT();
  const [selected, setSelected] = useState<string | null>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- iOS owns the installed icon, including changes made before this launch
  useEffect(() => {
    void appIcons.currentAppIcon().then(setSelected, () => setSelected(null));
  }, []);
  const presets = [
    { name: null, label: gt`Default`, source: require("../../assets/vibeboss.png") },
    {
      name: "Portrait",
      label: gt`Portrait`,
      source: require("../../assets/vibeboss-portrait.png"),
    },
  ];
  return (
    <SettingsSection title={gt`App icon`}>
      {presets.map(({ name, label, source }) => (
        <ListChoiceRow
          key={label}
          label={label}
          leading={<Image source={source} style={{ width: 28, height: 28, borderRadius: 6 }} />}
          selected={selected === name}
          disabled={selected === undefined}
          onPress={() => {
            if (selected === name) return;
            void appIcons.setAppIcon(name).then(
              () => setSelected(name),
              () => Dialog.alert(gt`Could not change the app icon. Please try again later.`),
            );
          }}
        />
      ))}
    </SettingsSection>
  );
}

function AppearanceSwitchRow(props: {
  readonly label: string;
  readonly value: boolean;
  readonly onValueChange: (value: boolean) => void;
}) {
  const row = <SettingsSwitchRow {...props} />;
  if (Platform.OS !== "ios") return row;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.value }}
      onPress={() => props.onValueChange(!props.value)}
      style={{ minHeight: 44, justifyContent: "center" }}
    >
      <View accessibilityElementsHidden>{row}</View>
    </Pressable>
  );
}

type ImageSetting = "avatarImage" | "splashImage";

export function VibeBossAppearanceSection() {
  const gt = useGT();
  const preferences = useBrandPreferences();
  const save = useAtomCommand(saveMobilePreferences);
  const [busy, setBusy] = useState<ImageSetting | null>(null);

  function changeImage(key: ImageSetting, reset = false) {
    if (busy) return;
    setBusy(key);
    void persistImage(key, reset)
      .catch(() => Dialog.alert(gt`Could not save the image. Please try again later.`))
      .finally(() => setBusy(null));
  }

  async function persistImage(key: ImageSetting, reset: boolean) {
    const previous = preferences?.[key];
    let name = null;
    if (!reset) {
      const avatar = key === "avatarImage";
      const result = await launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: avatar,
        aspect: [1, 1],
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      const limit = avatar ? 512 : 1024;
      const context = ImageManipulator.manipulate(asset.uri);
      if (Math.max(asset.width, asset.height) > limit)
        context.resize(asset.width > asset.height ? { width: limit } : { height: limit });
      const image = await context.renderAsync();
      const output = await image.saveAsync({ format: SaveFormat.PNG });
      name = `vibeboss-${key}-${uuidv4()}.png`;
      await new File(output.uri).move(imageFile(name));
    }
    const result = await save({ [key]: name });
    if (result._tag === "Failure") {
      if (name) imageFile(name).delete();
      Dialog.alert(gt`Could not save the image. Please try again later.`);
    } else if (previous && imageFile(previous).exists) {
      imageFile(previous).delete();
    }
  }

  return (
    <>
      {Platform.OS === "ios" ? <AppIcons /> : null}
      <SettingsSection title={gt`Mascot`}>
        <ListActionRow
          leading={<VibeBossAvatar size={28} />}
          label={gt`Change mascot image`}
          onPress={() => void changeImage("avatarImage")}
          loading={busy === "avatarImage"}
        />
        <AppearanceSwitchRow
          label={gt`Circular avatar`}
          value={preferences?.roundAvatar === true}
          onValueChange={(roundAvatar) => void save({ roundAvatar })}
        />
        {preferences?.avatarImage ? (
          <ListActionRow
            label={gt`Reset mascot`}
            onPress={() => void changeImage("avatarImage", true)}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection title={gt`Splash screen`}>
        <AppearanceSwitchRow
          label={gt`Splash animation`}
          value={preferences?.splashAnimation !== false}
          onValueChange={(splashAnimation) => void save({ splashAnimation })}
        />
        <ListActionRow
          leading={
            <Image
              source={
                savedImage(preferences?.splashImage) ?? require("../../assets/vibeboss-launch.png")
              }
              contentFit="contain"
              style={{ width: 28, height: 32 }}
            />
          }
          label={gt`Change splash image`}
          loading={busy === "splashImage"}
          onPress={() => void changeImage("splashImage")}
        />
        {preferences?.splashImage ? (
          <ListActionRow
            label={gt`Reset splash screen`}
            onPress={() => void changeImage("splashImage", true)}
          />
        ) : null}
      </SettingsSection>
    </>
  );
}
