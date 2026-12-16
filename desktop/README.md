# Household Budget desktop app

The budget server (the same one the NAS runs) packaged as an app for Mac, Windows and Linux,
with its data in the app's own folder on that computer.

- Try it: `npm install && npm start` (set `HB_USER_DIR=/some/folder` to keep test data apart).
- Build everything: `npm run dist` (installers go in `dist/`).

## Releasing

1. Bump `version` in this `package.json`.
2. Mac, signed with the Developer ID and notarized by Apple. Needs the `household-budget` notarytool
   profile saved once with `xcrun notarytool store-credentials household-budget ...`:
   `APPLE_KEYCHAIN_PROFILE=household-budget npx electron-builder --mac --publish never`,
   then notarize and staple each `.dmg`:
   `xcrun notarytool submit dist/<file>.dmg --keychain-profile household-budget --wait && xcrun stapler staple dist/<file>.dmg`
3. Windows and Linux: `npx electron-builder --win --linux --publish never` (Linux .deb needs `--x64`).
4. Android: see `../android`.
5. Upload to a GitHub release with the names the main README links to
   (`Household-Budget-Mac-AppleChip.dmg`, `-Mac-Intel.dmg`, `-Windows-Setup.exe`, `-Linux.AppImage`,
   `-Linux.deb`, `-Android.apk`), so the "latest" download links keep working.
