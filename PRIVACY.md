# Privacy policy

*Household Budget, for iPhone, Android, Mac, Windows and Linux. Last updated December 18, 2026.*

**The short version: we don't collect anything.** There's no account with us, no analytics, no ads
and no tracking. Your budget stays on your own devices.

## Where your information goes

- **Your budget** (transactions, categories, loans, tax figures, receipts) is stored on a computer or
  home server that you run. The phone apps talk only to that computer or server, at the address you
  give them, over your home network or your own private network (such as Tailscale).
- **Receipts** you scan are read on the phone itself, using Apple's or Google's on-device text
  recognition. The photo and what's read from it go only to your own computer or server.
- **On the phone**, the app keeps a copy of your latest numbers and any receipts waiting to be sent,
  in its own private storage, so it works when you're away from home. Signing out removes it.
- **Tax instalment reminders** are worked out by your own computer or server and scheduled on the
  phone itself. They don't go through Apple's or Google's push notification services.
- **The demo** uses a made-up household that's built into the app. Nothing you do in it leaves the phone,
  and it's forgotten when the app closes.

## What we (the developers) receive

Nothing. We have no servers that your budget, receipts or usage pass through, and we can't see them.

The computer apps and the Android app check GitHub for new versions. That's a normal web request to
GitHub, which can see your IP address, like visiting any website
([GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement)).
The iPhone app gets its updates from the App Store and doesn't make this check.

## Permissions the iPhone app asks for

- **Camera:** to photograph receipts and to scan the pairing code shown by the computer app.
- **Photos:** no permission is needed. When you choose a photo or screenshot of a receipt, Apple's photo picker gives the app only that one picture.
- **Local network:** to reach your budget on your home network.
- **Notifications:** to remind you a week before a tax instalment is due. Asked only if you have
  instalments to pay; you can say no and everything else still works.

## Children

The app isn't directed at children and collects no information from anyone.

## Deleting your information

Everything is on your own devices: delete the budget file on your computer or server, and sign out
of (or delete) the phone app. There's nothing held by us to delete.

## Changes and contact

If this policy changes, the new version will be posted here, with the date above updated.
Questions: open an issue at
[github.com/Sparklysparkspark/Household-Budget-Tracking/issues](https://github.com/Sparklysparkspark/Household-Budget-Tracking/issues).
