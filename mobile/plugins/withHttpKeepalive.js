const { withMainApplication } = require('expo/config-plugins');

/**
 * Makes Android notice a dead HTTP connection within seconds instead of minutes.
 *
 * - React Native's Android HTTP client (OkHttp) has no timeouts and no keepalive ping. It sends
 *   every request to a host over one HTTP/2 connection.
 * - When the network drops and comes back, that connection can be dead without either end
 *   saying so. Every later request, sync uploads included, then waits on it for about five
 *   minutes, until the kernel gives up.
 * - A ping every 10 seconds fails on a dead connection, so OkHttp drops it and the next request
 *   opens a fresh one.
 *
 * iOS needs nothing: its networking times requests out on its own.
 *
 * Plain JavaScript because Expo compiles app.config.ts but not the files it imports.
 */
/** @type {import('expo/config-plugins').ConfigPlugin} */
const withHttpKeepalive = (config) =>
  withMainApplication(config, (mod) => {
    let src = mod.modResults.contents;
    if (src.includes('OkHttpClientProvider')) return mod;
    src = src
      .replace(
        'import android.app.Application\n',
        'import android.app.Application\n' +
          'import com.facebook.react.modules.network.OkHttpClientProvider\n' +
          'import java.util.concurrent.TimeUnit\n',
      )
      .replace(
        '    loadReactNative(this)\n',
        '    OkHttpClientProvider.setOkHttpClientFactory {\n' +
          '      OkHttpClientProvider.createClientBuilder(this).pingInterval(10, TimeUnit.SECONDS).build()\n' +
          '    }\n' +
          '    loadReactNative(this)\n',
      );
    if (!src.includes('pingInterval')) {
      throw new Error('withHttpKeepalive: MainApplication.kt no longer has the expected shape');
    }
    mod.modResults.contents = src;
    return mod;
  });

module.exports = withHttpKeepalive;
