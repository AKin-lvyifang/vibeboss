// Imported first: the app's stores read the language while they load.
import { initializeGT } from "gt-react";

import catalog from "../src/i18n/translations/zh.json";
import draftCatalog from "./super-agent-chat.zh.json";
import settingsCatalog from "./super-agent-settings.zh.json";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) =>
    locale === "en" ? {} : { ...catalog, ...settingsCatalog, ...draftCatalog },
});
