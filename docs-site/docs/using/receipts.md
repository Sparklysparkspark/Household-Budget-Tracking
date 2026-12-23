---
title: Receipts and phones
description: Pair a phone, scan receipts, and see what the grocery money really goes on.
---

The phone app shows the whole budget and scans receipts. Receipts are read on the phone itself; the photo isn't sent anywhere to be read.

## Add a phone

1. **Get the app.**
   Android: from the [download page](pathname:///download.html#phones). iPhone: coming to the App Store.
2. **Connect it to your budget.**
   - **With an account:** sign in on the phone with the same email and password.
   - **On a computer or NAS:** on a computer, open the app and go to **Settings** > **Phones** > **Pair a phone**, then scan the QR code with the phone app. The phone needs to be on your home Wi-Fi (or on [Tailscale](../install/truenas.mdx#use-it-away-from-home)).

## Scan a receipt

1. **Take a photo of the receipt** in the phone app.
2. **Check what it read.** The phone finds the store, date, total and the items, and matches it to the purchase from your bank import.
3. **That's it.** Items are sorted into grocery buckets (Produce, Pantry and so on), so the **Receipts** tab can show what the grocery money really goes on.

No signal? The receipt waits on the phone and goes through when you're back home (or on Tailscale). The last copy of the budget opens on the phone even offline.

To remove a phone, go to **Settings** > **Phones** on a computer. A removed phone is signed out.
