// electron-builder afterPack: lock down the macOS release binary before it is signed.
// Without these, any process could run Plenum as Node or inject code into it and read the
// secrets key the app unwraps (see electron/entry.mjs). Other platforms keep Node mode for now.
const path = require('node:path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
const { Arch } = require('electron-builder');

exports.MAC_FUSES = {
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
};

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  await flipFuses(app, {
    version: FuseVersion.V1,
    // Unsigned local arm64 builds would not launch with the old ad-hoc signature.
    resetAdHocDarwinSignature: context.arch === Arch.arm64,
    ...exports.MAC_FUSES,
  });
};
