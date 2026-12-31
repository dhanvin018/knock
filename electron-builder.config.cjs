// Builds the Windows installer: npm run dist
module.exports = {
  appId: 'io.github.dhanvin018.knock',
  productName: 'Knock',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['package.json', 'LICENSE', 'src/**', 'public/**', 'hook/**', 'scripts/install-hook.js', 'popup/**', '!popup/smoke*'],
  // Claude Code runs the hook, and PowerShell the .ps1 files, straight from disk.
  asar: false,
  // The hooks need Node, which people may not have. This is the one running the build.
  extraResources: [
    { from: process.execPath, to: 'node.exe' },
    { from: 'build/node.LICENSE.txt', to: 'node.LICENSE.txt' },
  ],
  electronLanguages: ['en-US'],
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
  },
  win: { target: [{ target: 'nsis', arch: ['x64'] }], icon: 'build/icon.png' },
  nsis: {
    oneClick: true,
    perMachine: false, // no administrator rights needed
    include: 'build/installer.nsh',
    artifactName: 'Knock-Setup-${version}.${ext}',
    createDesktopShortcut: false,
    packElevateHelper: false,
  },
  publish: null,
};
