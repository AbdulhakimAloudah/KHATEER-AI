const { withProjectBuildGradle } = require('@expo/config-plugins');

const mirror = "maven { url 'https://maven.aliyun.com/repository/google' }";

module.exports = function withChinaMavenMirror(config) {
  return withProjectBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== 'groovy' || modConfig.modResults.contents.includes(mirror)) {
      return modConfig;
    }

    modConfig.modResults.contents = modConfig.modResults.contents.replace(
      /allprojects\s*\{\s*repositories\s*\{/,
      (repositories) => `${repositories}\n    ${mirror}`,
    );
    return modConfig;
  });
};
