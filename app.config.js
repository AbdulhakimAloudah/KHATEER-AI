const staticConfig = require('./app.json').expo;

module.exports = ({ config }) => {
  if (process.env.KHATEER_SPEECH_TEST !== '1') {
    return { ...config, ...staticConfig };
  }

  return {
    ...config,
    ...staticConfig,
    name: 'KHATEER Speech Test',
    slug: 'khateer-speech-test',
    version: '0.1.3',
    android: {
      ...staticConfig.android,
      package: 'com.khateerai.speechtest',
      versionCode: 2,
    },
    ios: {
      ...staticConfig.ios,
      bundleIdentifier: 'com.khateerai.speechtest',
    },
  };
};
