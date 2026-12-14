# Installing on TrueNAS SCALE

You do this once (about 20 minutes). Menu names are from TrueNAS SCALE 24.10 and
25.04; older or newer versions may word them slightly differently.

## 1. Make a folder for the data

1. **Datasets** → pick your pool → **Add Dataset**.
2. Name it `household-budget` (put it under an `apps` dataset if you have one).
   Set **Dataset Preset** to **Apps**. Save.
3. Select the new dataset → **Permissions** → **Edit**. Set **Owner** and
   **Owner Group** to `apps`, tick **Apply Owner** and **Apply Group**, save.

Its path looks like `/mnt/tank/apps/household-budget`. You'll need it in step 3.

Turn on snapshots for it (**Data Protection** → **Periodic Snapshot Tasks** →
**Add**, daily, keep 30 days). That's your backup.

## 2. Install the app

1. **Apps** → **Discover Apps** → the **⋮** menu (top right) → **Install via YAML**.
2. Name: `household-budget`.
3. Paste the contents of `deploy/truenas-compose.yaml`. Change
   `/mnt/POOL/apps/household-budget` to your dataset path from step 1, and
   `TZ` to your timezone (e.g. `America/Vancouver`).
4. Save. TrueNAS downloads the app from GitHub; it shows **Running** after a
   minute or so.

## 3. Create your account

1. **Apps** → **Installed** → **household-budget** → **Logs** (the log icon
   next to the container). Find the line with the **setup code**.
2. On a computer at home, open `http://<your NAS address>:30080`. Create your
   account with the setup code.
3. **Settings** → **Add a person** for anyone else in the household.

## 4. Reach it from anywhere with Tailscale

Tailscale makes a private network between your own devices. The app is never
on the public internet: only devices signed in to your Tailscale account can
reach it.

1. Make a free account at tailscale.com. In its admin page, go to
   **Settings** → **Keys** → **Generate auth key** (not reusable is fine).
2. TrueNAS: **Apps** → **Discover Apps** → **Tailscale** → **Install**. Paste the
   auth key, set **Hostname** to `nas`, save.
3. Install Tailscale on each laptop and phone and sign in with the same
   account (others can be invited under **Users** in the Tailscale admin).
4. Open **http://nas:30080** from any of them, anywhere.

Traffic over Tailscale is encrypted end to end, so plain `http://` is fine here.

**On iPhone:** open the address in Safari → **Share** → **Add to Home Screen**.
It then opens full-screen like an app.

## Updating

Every push to GitHub builds a new version automatically (the **Actions** tab
on GitHub shows it), tagged with its full commit id. To install it: **Apps** →
**Installed** → **household-budget** → **Edit**, change the end of the `image:`
line to the new commit id, and **Save**. TrueNAS doesn't re-download an image
it already has, so restarting, or saving with `:latest`, keeps the old version.
**Settings** in the app shows the version, build date and short commit id.

No internet on the NAS? `./scripts/build-nas-image.sh` makes a file you can
load by hand with `sudo docker load -i household-budget.tar.gz`; then use
`image: household-budget:latest` in the YAML.

Your data stays in the dataset; updating never touches it.
