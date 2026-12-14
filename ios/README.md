# iPhone app (receipts)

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

## Developing

`project.yml` describes the project; after adding files run `xcodegen generate`
(Homebrew: `brew install xcodegen`). Tests: ⌘U in Xcode. The server round-trip
test runs only when given a test server:

```sh
TEST_RUNNER_HF_SERVER=http://localhost:8091 TEST_RUNNER_HF_USER=test TEST_RUNNER_HF_PASSWORD=… \
  xcodebuild test -project HouseholdBudget.xcodeproj -scheme HouseholdBudget \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro'
```
