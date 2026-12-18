# iPhone app

Scan a receipt, have it read **on the phone** (Apple's text recognition, nothing
sent anywhere else), check it, and send it to your Household Budget server,
which matches it to the expense and sorts the items into sub-categories.

## Put it on your iPhone (once a year)

1. Open `ios/HouseholdBudget.xcodeproj` in Xcode.
2. Xcode must be signed in to your Apple developer account (Settings →
   Accounts). Copy `Local.example.xcconfig` to `Local.xcconfig` and fill in
   your team ID and a bundle ID prefix (it stays on your Mac; git ignores it).
   Then run `xcodegen generate`.
3. On the iPhone: **Settings** → **Privacy & Security** → **Developer Mode** →
   on (it restarts). Plug the phone into the Mac and tap **Trust**.
4. In Xcode's top bar, choose your iPhone as the destination and press **Run** (⌘R).

With a paid developer account the install lasts a year. To renew, plug in and
press Run again. Your sign-in and data aren't affected.

## Using it

- First launch: server address `http://nas:30080` (the same one you use in the
  browser), your username and password. Tailscale must be on when away from home.
- **Scan a receipt**: hold the phone over it; the camera finds the edges. Long
  receipts can be scanned in several pages.
- Check the store, date, total and items, then **Send**. If one expense clearly
  matches (same amount, a few days either side, similar store name) it's linked
  automatically; otherwise pick it from the list, or match it later in the
  website's **Receipts** tab (the bank may not have posted it yet).
- Change an item's kind (e.g. "Pantry" to "Snacks") on the website once and
  that item is sorted that way from then on.
- **Tax instalment reminders**: if you need to pay instalments, the app asks to
  send notifications and schedules one for 9 am a week before each due date,
  with the amounts. They're refreshed each time the app opens (and now and then
  in the background), and removed when you sign out. Record payments on the
  website (Business, Personal tax items) so the amounts stay right.

## The demo

**Try the demo** on the first screen opens a made-up household's budget that's built into the app
(the website's files are copied in when the app is built, and the numbers come from
`HouseholdBudget/Demo/demo.json`). Its dates move forward when it opens, so it always looks recent.
Nothing done in the demo is saved. To rebuild it after the website's data changes shape:
`node scripts/ios-demo.mjs` (from the repo folder).

## App Store

The listing text, review notes, screenshots and submission steps are in [APP_STORE.md](APP_STORE.md).
The privacy policy and support pages are [PRIVACY.md](../PRIVACY.md) and [SUPPORT.md](../SUPPORT.md).

## Developing

`project.yml` describes the project; after adding files run `xcodegen generate`
(Homebrew: `brew install xcodegen`). Run `npm install` in the repo folder once first: building copies
the website (and its chart library) into the app for the demo.

The UI tests (`HouseholdBudgetUITests`) walk through the demo, run Apple's accessibility audit on each
screen, check the largest text size, and save screenshots:

```sh
xcodebuild test -project HouseholdBudget.xcodeproj -scheme HouseholdBudget \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro Max' -only-testing:HouseholdBudgetUITests
```
 Tests: ⌘U in Xcode. The server round-trip
test runs only when given a test server:

```sh
TEST_RUNNER_HF_SERVER=http://localhost:8091 TEST_RUNNER_HF_USER=test TEST_RUNNER_HF_PASSWORD=… \
  xcodebuild test -project HouseholdBudget.xcodeproj -scheme HouseholdBudget \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro'
```

With a test server that has someone with a business (e.g. `node scripts/demo-data.mjs`, user `alex`), the
reminder tests check the whole path: `RemindersUITests` signs in and taps Allow on the notifications
question, then `RemindersServerTests` (run it after, as its own `-only-testing`) checks the reminders were
scheduled for 9 am a week before each due date and that signing out removes them.
