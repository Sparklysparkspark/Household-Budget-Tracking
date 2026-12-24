<p align="center">
  <img src="./public/icon.png" alt="" width="96">
</p>

<h1 align="center">Household Budget</h1>

<p align="center">
  <a href="https://householdbudget.app"><strong>householdbudget.app</strong></a> ·
  <a href="https://householdbudget.app/docs/">Docs</a> ·
  <a href="#download"><strong>Download</strong></a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#run-it-your-way">Run it your way</a> ·
  <a href="deploy/TRUENAS.md">Run it on a NAS</a> ·
  <a href="#privacy-and-security">Privacy</a>
</p>

<p align="center">
  <a href="https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest"><img src="https://img.shields.io/github/v/release/Sparklysparkspark/Household-Budget-Tracking?label=release" alt="Latest release"></a>
  <a href="https://github.com/Sparklysparkspark/Household-Budget-Tracking/actions/workflows/image.yml"><img src="https://github.com/Sparklysparkspark/Household-Budget-Tracking/actions/workflows/image.yml/badge.svg?branch=main" alt="Build"></a>
  <img src="https://img.shields.io/badge/platforms-Mac%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20Android-blue" alt="Mac, Windows, Linux, Android">
</p>

Household Budget is a budgeting app for a household that gives, saves, and sometimes works for
itself. It runs on your own computer or home server, with no account and nothing sent to anyone else.
Or, to share one budget across a household's computers and phones, use hosted sync at
[householdbudget.app](https://householdbudget.app), where everything is encrypted on your devices first.
Guides for every setup are in the [docs](https://householdbudget.app/docs/).

It does the everyday things (where the money went, budgets that match real life, a year in review),
plus the things most budget apps leave to a spreadsheet: tithing on what you actually earned,
purchases someone pays you back for, student loans, and setting money aside for tax when you're
self-employed in Canada.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/img/overview-dark.jpg">
  <img src="./docs/img/overview.jpg" alt="The overview: income, spending, savings, tithe and tax to set aside, month by month">
</picture>

<sub>Screenshots use a made-up household.</sub>

## See where the money goes

Import a CSV from your bank (it works out the columns and remembers them per bank) or bring over
years of history from the budget spreadsheet. Categories are suggested from what you picked before,
and anything already imported is skipped. Every month shows earned income, your own spending,
what you gave and what you saved.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/img/transactions-dark.jpg">
  <img src="./docs/img/transactions.jpg" alt="Transactions with spending by category, month by month">
</picture>

## Suggestions that pay for themselves

Budgets that don't match how you really spend (with a one-click fix), categories creeping up,
subscriptions and other repeating charges, bank fees, and the flexible categories where a little
less would add up to the most over a year.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/img/suggestions-dark.jpg">
  <img src="./docs/img/suggestions.jpg" alt="Suggestions: tithe left to give, repeating charges, trends and budgets">
</picture>

## Tithe on what you actually earned

Optional (turn it on in Settings). Set a percentage and the app works it out from *earned* income: pay, contract
income, gifts and allowances, after the tax you'll owe on self-employed income. Reimbursements
and tax refunds don't count. It tracks what you've given against what's owed, by month and by year.

## Paid back, not spent

Bought something for work, or covered a friend's half of dinner? Mark it as paid back (all of it or
just part). That part stays out of your spending and averages, the money that comes back stays out
of your income, and a ledger shows who still owes what. Notes like "will be reimbursed" are picked
up on import.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/img/paid-back-dark.jpg">
  <img src="./docs/img/paid-back.jpg" alt="Who owes what: purchases paid for others and what's been paid back">
</picture>

## Loans, and what paying more saves

Enter a loan's balance, rate and payment from the lender's site and the app keeps it current from
your bank imports. See when each one is paid off, the interest still to come, and what paying 10%,
25% or any amount more each month does: how much sooner you're debt-free and how much interest you
save. Extra goes to the loan charging the most first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/img/loans-dark.jpg">
  <img src="./docs/img/loans.jpg" alt="Loans: debt-free date, interest saved by paying more, and the balance over time">
</picture>

## Taxes for the self-employed

No tax comes off contract income when it's paid, so the app estimates the year's federal and
provincial tax and CPP as you go, and how much of each payment to set aside. At tax time it lays out
your return in the order tax software asks for it, with the number for each box: business income and
expenses (T2125), equipment write-offs (CCA), working from home, moving costs, FHSA and RRSP, and
interest on student loans. Alberta and British Columbia for now. It's an estimate to plan with,
not tax advice.

If you owe enough to pay tax instalments, the phone and desktop apps remind you a week before each
one is due, with the least you can pay to avoid interest (by the CRA's own rules) and the amount that
keeps April's bill small. Each person only gets reminders for their own business.

**For your accountant.** On the Business page, "Download for my accountant" makes one zip for a person's tax year: a summary PDF (the T2125 by line, the CCA schedule, GST, and personal items like FHSA, moving, donations and student loan interest), the business purchases and income as spreadsheets, and the documents and receipt photos behind them, sorted into folders. It's built on the server when you click; nothing goes to an outside service.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/img/tax-dark.jpg">
  <img src="./docs/img/tax.jpg" alt="Estimated tax for the year and the filing checklist">
</picture>

## Your year, wrapped

A look back at the year in cards: what you spent and where, your top shop and busiest day, the
biggest month, no-spend days, how much you gave and saved. Play it like a story or see them all.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/img/wrapped-dark.jpg">
  <img src="./docs/img/wrapped.jpg" alt="Wrapped: a year in review as cards">
</picture>

## Receipts from your phone

<img src="./docs/img/phone.jpg" alt="The budget on a phone" width="260" align="right">

Pair a phone by scanning a QR code from the computer app. Snap a receipt and it's read on the phone
itself, matched to the purchase, and its items sorted so you can see what the grocery money really
goes on. Scanned somewhere without signal? It's kept on the phone and sent when you're home (or on
Tailscale). The whole budget is on the phone too, and the last copy opens even offline.

An Android app is in the downloads below. The iPhone app is on its way to the App Store (until then
it's built from source: see [ios/README.md](ios/README.md)). Both have a **Try the demo** button.

<br clear="right">

## Run it your way

|                  | **On your computer**          | **On a home server (NAS)**                   |
| ---------------- | ----------------------------- | -------------------------------------------- |
| What you install | The computer app              | A Docker container ([TrueNAS guide](deploy/TRUENAS.md)) |
| Where data lives | That computer                 | The server                                   |
| Who can reach it | That computer, plus paired phones on your Wi-Fi | Anyone you give a login, at home or over Tailscale |
| Phones           | Pair with a QR code           | Pair with a QR code                          |

The computer app can also open a budget that runs on a server: choose **Connect to my budget
server** and enter its address.

## Download

| | Download |
|---|---|
| Mac (Apple chip: M1 and newer) | [Household-Budget-Mac-AppleChip.dmg](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Mac-AppleChip.dmg) |
| Mac (Intel) | [Household-Budget-Mac-Intel.dmg](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Mac-Intel.dmg) |
| Windows | [Household-Budget-Windows-Setup.exe](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Windows-Setup.exe) |
| Linux (any) | [Household-Budget-Linux.AppImage](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Linux.AppImage) |
| Linux (Debian, Ubuntu) | [Household-Budget-Linux.deb](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Linux.deb) |
| Android phone | [Household-Budget-Android.apk](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases/latest/download/Household-Budget-Android.apk) |

All versions: [Releases](https://github.com/Sparklysparkspark/Household-Budget-Tracking/releases).
The Mac app is signed and notarized by Apple.

From 1.1.6 on, the apps keep themselves up to date: the computer app downloads new versions and
asks to restart (the Linux .deb and the Android app say when a new version is ready to download).
Installed an older version? Download the new one once by hand; after that it updates itself.

## Getting started

1. Install the computer app and open it. It asks where your budget is:
   - **Keep it on this computer** to start your own budget, then pick a username and password.
   - **Connect to my budget server** if your budget already runs on a NAS: enter its address
     (e.g. `192.168.1.20:30080`). On a Mac, click **Allow** when it asks to find devices on your network.

   You can change this later: File, Switch budget.
2. **Windows:** if it says "Windows protected your PC", click **More info**, then **Run anyway**.
   **Linux AppImage:** right-click it, Properties, allow it to run as a program (or `chmod +x`), then open it.
3. **Bring in your history:** on the **Import** tab, choose a CSV from your bank or the budget spreadsheet.
4. **Self-employed?** In **Settings**, set your province and add your business (named like the income
   category its pay goes to, so it's linked automatically).
5. **Add a phone:** in the computer app go to **Settings**, **Phones**, **Pair a phone**, then scan
   the code with the phone app. The phone must be on the same Wi-Fi as the computer (or both on Tailscale).
   **Android:** open the `.apk` on the phone. If asked, allow your browser or Files app to
   "install unknown apps". Android 8 or newer.
6. Keep the computer app running (closing the window leaves it in the tray, or the Dock on a Mac)
   so your phone can send receipts.

## For developers

- Run the server locally: `npm install && npm start`, then open http://localhost:8080 (data goes in
  `./data`, which git ignores). Tests: `npm test`.
- On TrueNAS: [deploy/TRUENAS.md](deploy/TRUENAS.md). Computer app: [desktop/README.md](desktop/README.md).
  iPhone: [ios/README.md](ios/README.md). Android: `android/`.
- A made-up household to try things with (and to retake these screenshots):
  [`scripts/demo-data.mjs`](scripts/demo-data.mjs) and [`scripts/screenshots.cjs`](scripts/screenshots.cjs).

## Privacy and security

- Your budget is one SQLite file (`finance.db`) plus receipt photos, on your computer or server.
  Nothing is sent anywhere else. The only outside requests are the apps checking GitHub for updates.
- It isn't meant to be on the open internet: reach it at home or over Tailscale.
- Passwords are hashed (scrypt). Sessions are HttpOnly, SameSite=Strict cookies. Logins are
  rate-limited. Writes must come from the app's own page.
- Phones pair with a one-time code that expires in 5 minutes; removing a phone signs it out.
- The server's first account needs a one-time setup code printed in its logs. The container runs as
  a non-root user with a read-only filesystem.
- Never commit `data/`, spreadsheets or CSVs (`.gitignore` blocks them).

[Privacy policy](PRIVACY.md) · [Support](SUPPORT.md)
