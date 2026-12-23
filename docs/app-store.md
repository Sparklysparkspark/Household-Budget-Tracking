# Submitting the iPhone app to the App Store

What's ready in the code, what's left to do by hand, and the answers to give in App Store Connect.

## Ready in the app

- **Demo for the reviewer:** "Try the demo" on the sign-in screen opens a made-up household's budget built into
  the app. No server or account is needed, so the reviewer can see everything.
- **Account deletion:** with the hosted service, the account menu has "Manage or delete account", which opens
  the account page on the service's website (its "Delete account" section). Accounts are made on the website,
  not in the app.
- **Privacy manifest** (`ios/HouseholdBudget/PrivacyInfo.xcprivacy`): no tracking; UserDefaults reason CA92.1;
  collected data declared for the hosted service (below).
- **Encryption:** `ITSAppUsesNonExemptEncryption` is NO. The app only uses standard encryption built into iOS
  (HTTPS, and CryptoKit's AES-GCM to lock receipts before they leave the phone), which is exempt.
- **Camera:** asked for only to photograph receipts.

## Still to do by hand

1. Apple Developer Program membership (US$99 a year) and a team id in `ios/Local.xcconfig` (never committed).
2. In App Store Connect: make the app record (bundle id from `BUNDLE_ID_PREFIX`), then fill in the answers below.
   Privacy policy: `https://householdbudget.app/privacy.html`. Support: `https://householdbudget.app/` (contact
   support@householdbudget.app).
3. Screenshots: 6.9" iPhone (1320 x 2868). The demo budget is the safe source: it has no real data.
4. Archive in Xcode (Product, Archive), upload, then submit for review.

## Sign-in information (App Review)

Tick "Sign-in required" and give:

- **User name:** `appreview@householdbudget.app`
- **Password:** kept in the owner's Keychain (item `household-budget-appreview`), never in this public repo.
  Copy it with `security find-generic-password -a production -s household-budget-appreview -w | pbcopy`.

The account is on the live service, its household is set free for life (so it never pauses), and it holds the
same made-up demo budget as "Try the demo". To sign in: on the first screen tap **Sign in to the hosted
service**, leave the service address as it is, and type the email and password.

## App Privacy answers ("nutrition label")

Data is only sent anywhere when someone uses the hosted service. With their own server it goes to that server.

| Data | Collected? | Linked to the person | Used for tracking | Purpose |
|------|-----------|----------------------|-------------------|---------|
| Email address | Yes (hosted service sign-in) | Yes | No | App functionality |
| Photos | Yes (receipt photos, locked before sending) | Yes | No | App functionality |
| Other financial info | Yes (receipt amounts, locked before sending) | Yes | No | App functionality |
| Everything else | No | | | |

Why photos and financial info are declared even though they're encrypted: in the default Recoverable mode the
service keeps a locked spare copy of the household key, so the service could in principle unlock them. Apple
only lets you leave out data you can't access.

## Review notes (paste into "Notes")

> Household Budget keeps a family's budget on their own computer. The iPhone app scans receipts and shows the
> budget. To try it without an account, tap "Try the demo" on the first screen: it opens a made-up household's
> budget built into the app.
>
> Signing in connects to the person's own budget, either a server they run at home (an address they type or a
> QR code their computer shows) or our hosted service, where accounts are made on our website. Receipts sent
> through the hosted service are encrypted on the phone first.
>
> The app is free and has nothing to buy. The hosted sync service is a paid web-based service that households
> subscribe to on our website from a computer; the iPhone app is a free companion to it (guideline 3.1.3(f)).
> The app shows no prices, purchase buttons or links to buy.
>
> A review account is provided in Sign-in Information: tap "Sign in to the hosted service" and enter it. Its
> household holds made-up demo data only.

## Age rating and category

- Category: Finance. Age rating: 4+ (no objectionable content).
- Price: free. No in-app purchases. No ads. Hosted sync is paid for on the website only (guideline 3.1.3(f));
  keep the app free of prices, purchase buttons and "pay on our website" messages.
