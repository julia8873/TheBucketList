/* eslint-env node */
// Ajustes de R8 que expo-build-properties no permite configurar. R8 se activa allí, con
// `enableMinifyInReleaseBuilds`. Google Play exige desde el 15-02-2027 un 25 % de optimización,
// reducción y ofuscación: https://developer.android.com/google/play/vitals/code-optimization
const { withAppBuildGradle, withProjectBuildGradle } = require('expo/config-plugins');

// AGP 8.11.0 (el de React Native 0.81) trae un R8 cuyas estadísticas Google Play ignora por un fallo;
// está corregido desde 8.11.23. Se puede quitar cuando React Native traiga AGP 8.11.2 o posterior.
const R8_VERSION = '8.11.32';

function replaceOnce(contents, search, replacement, file) {
    if (contents.includes(replacement)) return contents;
    if (contents.split(search).length !== 2) {
        throw new Error(`[withR8Optimization] No se encuentra una única vez «${search}» en ${file}: ¿ha cambiado la plantilla de Expo?`);
    }
    return contents.replace(search, replacement);
}

module.exports = (config) => {
    config = withProjectBuildGradle(config, (cfg) => {
        const agp = "classpath('com.android.tools.build:gradle')";
        cfg.modResults.contents = replaceOnce(
            cfg.modResults.contents,
            agp,
            `classpath('com.android.tools:r8:${R8_VERSION}')\n    ${agp}`,
            'android/build.gradle',
        );
        return cfg;
    });

    return withAppBuildGradle(config, (cfg) => {
        // proguard-android.txt incluye -dontoptimize, que deja la categoría «optimización» al 0 %
        cfg.modResults.contents = replaceOnce(
            cfg.modResults.contents,
            'getDefaultProguardFile("proguard-android.txt")',
            'getDefaultProguardFile("proguard-android-optimize.txt")',
            'android/app/build.gradle',
        );
        return cfg;
    });
};
