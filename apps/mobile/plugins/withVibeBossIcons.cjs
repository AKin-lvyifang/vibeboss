"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { withXcodeProject, IOSConfig } = require("expo/config-plugins");

module.exports = function withVibeBossIcons(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const { projectRoot, platformProjectRoot, projectName } = cfg.modRequest;
    const directory = path.join(
      platformProjectRoot,
      projectName,
      "Images.xcassets",
      "Portrait.appiconset",
    );
    fs.mkdirSync(directory, { recursive: true });
    fs.copyFileSync(
      path.join(projectRoot, "assets/vibeboss-portrait.png"),
      path.join(directory, "Portrait.png"),
    );
    fs.writeFileSync(
      path.join(directory, "Contents.json"),
      JSON.stringify({
        images: [
          { filename: "Portrait.png", idiom: "universal", platform: "ios", size: "1024x1024" },
        ],
        info: { author: "expo", version: 1 },
      }),
    );
    const target = IOSConfig.XcodeUtils.getApplicationNativeTarget({ project, projectName });
    for (const [, configuration] of IOSConfig.XcodeUtils.getBuildConfigurationsForListId(
      project,
      target.target.buildConfigurationList,
    )) {
      configuration.buildSettings.ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES = "Portrait";
    }
    return cfg;
  });
};
