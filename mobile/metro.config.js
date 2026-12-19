// Metro config. Expo configures Metro for the npm workspace itself (SDK 52+), so this file only
// carries what the defaults can't know.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

// @powersync/adapter-sql-js's bundle imports `node:fs` and `node:crypto` from Emscripten code that
// only runs under Node. Upstream aliases `fs`/`crypto` to an empty module for exactly this reason,
// but the `node:` spellings slip past it (0.0.27+). Resolve them to nothing, for that one package.
const resolveDefault = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    (moduleName === 'node:fs' || moduleName === 'node:crypto') &&
    context.originModulePath.includes(`${path.sep}@powersync${path.sep}adapter-sql-js${path.sep}`)
  ) {
    return { type: 'empty' };
  }
  return (resolveDefault ?? context.resolveRequest)(context, moduleName, platform);
};
module.exports = config;
