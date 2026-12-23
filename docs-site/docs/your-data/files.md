---
title: Where receipt photos and documents are kept
sidebar_label: Where files are kept
description: Choose a folder for receipt photos and documents, so the archive stays readable in your file browser.
---

Receipt photos and documents are normally kept inside the app's data folder. If you run the app yourself (on a computer or a NAS), you can choose a folder for them instead, and browse the archive with your file browser like any other folder.

In that folder, files go into `receipts` and `documents` subfolders, and are named by date, store and amount, like:

```text
2026-12-15 Corner Coffee 41.50.jpg
```

This isn't available with an account, because the hosted service only stores locked files.

## On a computer

1. **Open Settings > Your data > Where receipt photos and documents are kept.**
   It shows the folder they're in now.
2. **Type the full path of a folder**, for example:

   ```text
   /Users/you/Documents/Budget files
   ```

   or on Windows:

   ```text
   C:\Users\you\Documents\Budget files
   ```

3. **Click Move files there.**
   Files you've already saved are moved there and renamed. Nothing else in that folder is touched.

Changed your mind? **Back to the data folder** moves them back.

## On a NAS

The app runs inside a container, so it can only see folders you've mapped into it. Map one more folder at `/receipts`, then choose it in the app.

1. **Map a folder to `/receipts`.**
   - **Synology, QNAP, OpenMediaVault, Portainer or plain Docker:** add one more line under `volumes:` in your compose file, with a folder on your NAS on the left. (In the project's `deploy/docker-compose.yaml` this line is already there, commented out.)

     ```yaml title="Under volumes:"
     volumes:
       - /volume1/docker/household-budget/data:/data
       # highlight-next-line
       - /volume1/receipts:/receipts
     ```

   - **Unraid:** edit the container and add another **Path**: **Container Path** `/receipts`, **Host Path** a share such as `/mnt/user/receipts`.
   - **TrueNAS:** make a dataset for the files and give it to the `apps` user, the same way as in [part 1 of the guide](../install/truenas.mdx#1-make-a-folder-for-the-budget). Then add a second line under `volumes:` in the YAML, like `- /mnt/tank/receipts:/receipts`.
2. **Save or update the app** so it restarts with the new folder, the same way you do for updates.
3. **In the app, open Settings > Your data > Where receipt photos and documents are kept**, type this and click **Move files there**:

   ```text
   /receipts
   ```

The app sets the permissions it needs on `/receipts` by itself. On TrueNAS the dataset must be owned by `apps`, because the app runs as that user there.
