# App Store listing

Everything App Store Connect asks for, ready to paste. Character limits are Apple's.

## App information

| Field | Value |
|---|---|
| Name (30) | Household Budget: Tithe & Tax |
| Subtitle (30) | Private budget and receipts |
| Category | Finance (secondary: Productivity) |
| Price | Free |
| Age rating | 4+ (answer "None" to every question) |
| Privacy policy URL | https://github.com/Sparklysparkspark/Household-Budget-Tracking/blob/main/PRIVACY.md |
| Support URL | https://github.com/Sparklysparkspark/Household-Budget-Tracking/blob/main/SUPPORT.md |
| Marketing URL (optional) | https://github.com/Sparklysparkspark/Household-Budget-Tracking |
| Copyright | 2026 Household Budget |

**App Privacy:** "Data Not Collected". (The app has no analytics, no ads and no accounts with us;
everything goes to the person's own computer or server. See PRIVACY.md.)

**Encryption:** already answered in the app (`ITSAppUsesNonExemptEncryption = NO`: standard HTTPS only).

## Keywords (100)

```
budget,tithe,receipt scanner,expenses,self-employed,canada,tax,loans,spending,household,private,fhsa
```

## Promotional text (170)

Your budget, kept on your own computer, not someone's cloud. Scan receipts, see where the money goes, track tithing and set aside tax. Try the demo, no setup needed.

## Description (4000)

```
A household budget that stays private: your numbers live on your own computer or home server, and this app is how you see them and add to them from your phone.

SEE WHERE THE MONEY GOES
Earned income, your own spending, giving and savings, month by month. Spending by category, budgets that match how you really spend, and suggestions with the biggest yearly payoff.

SCAN RECEIPTS
Point the camera at a receipt (or pick a screenshot of an emailed one). It's read right on the phone, matched to the purchase from your bank, and its items sorted so you can see what the grocery money really goes on. No signal? It's kept and sent when you're home.

TITHE ON WHAT YOU EARNED
Set a percentage and the app works out what's owed from earned income only, leaving out reimbursements and tax refunds, and tracks what you've given.

PAID BACK, NOT SPENT
Mark purchases someone pays you back for. They stay out of your spending and income, and a ledger shows who still owes what.

LOANS
See when each loan is paid off, and how much sooner (and how much interest you save) by paying a little more each month.

SELF-EMPLOYED IN CANADA
An estimate of the year's tax and CPP as you go, how much of each payment to set aside, and a filing checklist with the box number for each figure. Alberta and British Columbia.

YOUR YEAR, WRAPPED
A look back at the year: top shops, busiest days, biggest month, no-spend days and more.

PRIVATE BY DESIGN
No account with us, no ads, no analytics. The app talks only to your own budget, on your home network or your private Tailscale network.

The phone app works with the free Household Budget app for Mac, Windows or Linux, or a home server. Download it from the support page. Just curious? Tap "Try the demo" to look around a made-up household's budget.

Tax figures are estimates to help you plan, not tax advice.
```

## What's new (first version)

```
First release on the App Store. Includes a demo with a made-up household, so you can try everything before setting up your own budget.
```

## Notes for App Review

```
Household Budget is a companion to a budget the user runs on their own computer (Mac, Windows or Linux app) or home server. There are no accounts with us and no server of ours: the phone connects to the user's own computer by scanning a pairing code, or by its address on their network.

To review without setting anything up, tap "Try the demo" on the first screen. It opens a made-up household's budget built into the app: the Budget tab shows the overview, transactions, loans, suggestions, tax estimate and the year-in-review; the Receipts tab lets you scan or pick a receipt photo, review it and match it to a purchase. Changes in the demo are not saved. Leave the demo from the account button (person icon).

Accounts: the app does not create accounts. Logins are created by the user on their own computer, so in-app account deletion doesn't apply; signing out removes everything stored on the phone.

Network: the user's computer is reached at a private address on their home network or their Tailscale network (an encrypted private network), which can't have a public HTTPS certificate. That is why the app allows plain-HTTP connections (NSAllowsArbitraryLoads); it only ever connects to the address the user enters or scans.

Camera: receipts and the pairing code. Text on receipts is read on the device with Apple's Vision framework.
```

## Screenshots

Apple needs iPhone 6.9" screenshots (1320 x 2868). The UI test takes them from the demo, without
the "Demo" banner. Run it once in light mode and once in dark:

```sh
cd ios
for mode in light dark; do
  xcrun simctl boot "iPhone 17 Pro Max" 2>/dev/null; xcrun simctl ui "iPhone 17 Pro Max" appearance $mode
  xcodebuild test -project HouseholdBudget.xcodeproj -scheme HouseholdBudget \
    -destination 'platform=iOS Simulator,name=iPhone 17 Pro Max' \
    -only-testing:HouseholdBudgetUITests/DemoUITests/testDemoWalkthrough -resultBundlePath /tmp/shots-$mode.xcresult
  xcrun xcresulttool export attachments --path /tmp/shots-$mode.xcresult --output-path /tmp/shots-$mode
done
```

Use 02-overview, 03-loans, 04-wrapped, 05-suggestions, 07-receipts (up to 10). The App Store shows
one set, so pick light or dark (or mix: e.g. a few light, then a few dark).

## Submitting

1. **Bundle ID:** in [developer.apple.com](https://developer.apple.com/account/resources/identifiers/list), the
   app's ID is your `BUNDLE_ID_PREFIX` (in `Local.xcconfig`) + `.householdbudget`. Xcode creates it
   automatically the first time you archive, if it doesn't exist yet.
2. **App Store Connect** ([appstoreconnect.apple.com](https://appstoreconnect.apple.com)), **Apps**, **+**, **New App**:
   iOS, the name above, that bundle ID, a SKU (anything, e.g. `household-budget`).
3. **Upload a build:** in the repo run `npm install` (the demo uses the website's files), then
   `cd ios && xcodegen generate`, open the project in Xcode, choose **Any iOS Device**, then
   **Product**, **Archive**, and in the Organizer **Distribute App**, **App Store Connect**, **Upload**.
4. Fill in the fields above, add the screenshots, pick the build, and **Add for Review**, then **Submit**.
   Review usually takes a day or two.
5. **Each update:** raise `MARKETING_VERSION` (and `CURRENT_PROJECT_VERSION`) in `project.yml`,
   then archive and upload again. If the website's data has changed shape, run
   `node scripts/ios-demo.mjs` first to rebuild the demo.
