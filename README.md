# Household Budget

A self-hosted budget app for two people, running on a TrueNAS box and reached
from anywhere over Tailscale. It replaces the "Household Budget" Google Sheet.

What it does better than the sheet:

- **Tithe.** 10% (adjustable) of *earned* income: pay, side projects, gifts,
  meal allowance. Not reimbursements or tax refunds. Tracks what you've given
  (expenses in a "Giving" category) against what's owed, by month and year.
- **Paid-back purchases.** Mark a purchase as paid back by someone (all of it or
  just part). That part is left out of your spending and averages, and the money
  that comes back is left out of income. A ledger shows who still owes what.
  Notes like "will be reimbursed" or "ACME Comp" (any company name followed by "Comp") are picked up on import.
- **Suggestions.** Budgets that don't match real spending (with a one-click fix),
  categories trending up, repeating charges, bank fees and card interest, and
  the biggest flexible categories.
- **Bank CSV import.** Works out the columns, remembers them per bank, suggests
  categories from past choices and skips anything already imported.
- **Receipts.** Attach a photo to an expense; line items are sorted into
  sub-categories (produce, meat, snacks...) to show what grocery money goes on.
  The iPhone app (see [ios/README.md](ios/README.md)) reads receipts on the phone.
- **Two logins**, with who-changed-what recorded.

## Download

Get the app for your computer and your phone. Your budget is kept on your own computer;
nothing is sent anywhere else.

| | Download |
|---|---|
| Mac (Apple chip: M1 and newer) | [Household-Budget-Mac-AppleChip.dmg](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Mac-AppleChip.dmg) |
| Mac (Intel) | [Household-Budget-Mac-Intel.dmg](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Mac-Intel.dmg) |
| Windows | [Household-Budget-Windows-Setup.exe](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Windows-Setup.exe) |
| Linux (any) | [Household-Budget-Linux.AppImage](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Linux.AppImage) |
| Linux (Debian, Ubuntu) | [Household-Budget-Linux.deb](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Linux.deb) |
| Android phone | [Household-Budget-Android.apk](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Android.apk) |

All versions: [Releases](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases).

From 1.1.6 on, the apps keep themselves up to date: the computer app downloads new versions and asks to restart (the Linux .deb and the Android app say when a new version is ready to download). Installed an older version? Download the new one once by hand; after that it updates itself.

**Setting up**

1. Install the computer app and open it. It asks where your budget is:
   - **Keep it on this computer** to start your own budget, then pick a username and password.
   - **Connect to my budget server** if your budget already runs on a NAS: enter its address
     (e.g. `192.168.1.20:30080`). On a Mac, click **Allow** when it asks to find devices on your network.
   You can change this later: File, Switch budget.
2. **Windows:** if it says "Windows protected your PC", click **More info**, then **Run anyway**.
   **Linux AppImage:** right-click it, Properties, allow it to run as a program (or `chmod +x`), then open it.
3. To add a phone: in the computer app go to **Settings**, **Phones**, **Pair a phone**, then scan
   the code with the phone app. The phone must be on the same Wi-Fi as the computer (or both on Tailscale).
4. **Android:** open the `.apk` on the phone. If asked, allow your browser or Files app to
   "install unknown apps". Android 8 or newer.
5. Keep the computer app running (closing the window leaves it in the tray, or the Dock on a Mac)
   so your phone can send receipts. Receipts scanned while away are saved on the phone and sent
   when it can reach the computer again.

## Run it

- On TrueNAS: see [deploy/TRUENAS.md](deploy/TRUENAS.md).
- On a computer for testing: `npm install && npm start`, then open
  http://localhost:8080 (data goes in `./data`, which git ignores).
- Tests: `npm test`.

## Privacy and security

- Data stays in one SQLite file (`finance.db`) plus receipt photos, in the NAS
  dataset. Nothing is sent anywhere.
- Reach it only over Tailscale (or your home network); it is not meant to be
  exposed to the internet.
- Passwords are hashed (scrypt). Sessions are HttpOnly, SameSite=Strict cookies.
  Logins are rate-limited. Writes must come from the app's own page.
- The first account needs a one-time setup code printed in the app's logs.
- The container runs as a non-root user with a read-only filesystem.
- Never commit `data/`, spreadsheets or CSVs (`.gitignore` blocks them).
