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
   Build the AppImage last (`npx electron-builder --linux AppImage --x64 --publish never`): each Linux
   build rewrites `latest-linux.yml`, and the updater needs it to point at the AppImage, not the .deb.
4. Android: see `../android`.
5. Upload to a GitHub release:
   - **For the in-app updater**, every file in `dist/` as built (names have no spaces, so GitHub keeps
     them): `latest-mac.yml`, `latest.yml`, `latest-linux.yml`, the Mac `.zip` files, the Windows `.exe`,
     the `.AppImage`, and their `.blockmap` files. The apps read `latest*.yml` from the newest release.
   - `latest-android.json`: `{"version": "<the APK's versionName>"}`. Phones offer the APK when it names
     a newer version than theirs; keep the previous value if the APK didn't change.
   - Copies under the names the main README links to (`Household-Budget-Mac-AppleChip.dmg`, `-Mac-Intel.dmg`,
     `-Windows-Setup.exe`, `-Linux.AppImage`, `-Linux.deb`, `-Android.apk`), so the "latest" download links keep working.

Updates: Mac, Windows and the Linux AppImage download a new release in the background and offer
"Restart now" (File or the app menu, Check for updates). The Linux .deb, and anything run from the
project folder, shows a "new version available" link instead. To test an update without publishing one,
serve a build folder and start the app with `HB_UPDATE_URL=http://127.0.0.1:<port>/` (and `HB_UPDATE_INSTALL=1`
to install as soon as it's downloaded).
