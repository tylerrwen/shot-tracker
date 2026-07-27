// VisionCamera frame processors run as worklets, which need the
// react-native-worklets-core Babel plugin to compile the `'worklet'` functions.
// Keep this plugin LAST in the list.
module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: ['react-native-worklets-core/plugin'],
  };
};
