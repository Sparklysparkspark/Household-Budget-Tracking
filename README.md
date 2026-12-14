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
