# 1.0

Well then, everyone: it has been roughly a year since I declared the 0.25 beta. During that time, we have concentrated mainly on fixing defects and completing the features that the project needed.

Version 1.0 has been in mind for some time. We have now brought together the work intended to make it possible: stronger CI, more detailed tests, an E2E runner suited to synchronisation, and testing tools for physical devices. These now form a coherent Kit rather than a collection of isolated pieces. With those foundations in place, it seems that the time has finally come to reshape the structure of this repository.

None of this would have been possible without your issue reports, pull requests, sponsorship, and the support provided through OpenAI's Codex for Open Source. I would like to express my gratitude once again. As with every pull request contributed to the project, code produced with Codex and similar tools is reviewed and audited by me, vrtmrz. Anyone interested in how I manage that process can refer to my dotfiles.

This will call for your help once again. I would be very grateful for your co-operation as we build a sounder foundation for the project and its future development.

Earlier releases remain available in the 1.0 release history, the 1.0 preview history, the 0.25 release history, and the legacy release history.

## Unreleased

## 1.0.57

18th December, 2026

### Fixed

- **Restoring content from Document History now works like editing the file in the Vault.**
    - When we restore a deleted note, we no longer need to save it again for Self-hosted LiveSync to pick up the change. The usual conflict resolution settings apply, including automatic merging.
- **Hidden File Sync now refreshes an open JSON conflict comparison when it picks up a local edit to the same file.**
- **Notes moved with another tool are less likely to reappear in their old location after a restart.** [#1424](https://github.com/vrtmrz/obsidian-livesync/issues/1424)
    - Self-hosted LiveSync now processes deletions and renames that Obsidian reports while the plug-in is reading the note. Copies that have already reappeared remain in the Vault.
- **Moving or deleting a note preserves concurrent edits from other devices.**
    - If an edit has reached the local database but has yet to appear in the Vault, it remains available for conflict resolution. If the plug-in cannot confirm which version was in the Vault, it keeps the database copy.
- **A completed or cancelled rebuild no longer prompts us to repeat it when Obsidian's trash setting is `null`.** ([#1434](https://github.com/vrtmrz/obsidian-livesync/issues/1434))
    - Scheduled rebuilds and fetches now remove their flag files directly and check that they are gone. If removal fails, the plug-in reports the problem before announcing completion or restarting.

### Improved

- We can now save a separate copy of a revision from Document History.
    - Open **…** beside **Copy to clipboard** and choose **Save revision copy**.
        - The suggested filename includes a short revision ID, as in `draft.rev-12-abcdef.md`. We can edit the name. The folder and extension stay the same.
        - If our sync settings exclude the new name, we can use **Copy to clipboard** to recover the text in a new note.
- **We can now connect to CouchDB through an authenticating proxy without storing a CouchDB username or password.** ([#1416](https://github.com/vrtmrz/obsidian-livesync/issues/1416))
    - Leave both **Username** and **Password** blank and keep **Use JWT Authentication** off. The setup dialogue asks for confirmation before connecting. The plug-in preserves any custom `Authorization` header.
- **Start-up now stops and asks before recording many missing files as deleted.**
    - Starting while the Vault folder is incomplete
        - If a backup restore, or a network or cloud folder, has not finished when Obsidian starts, the missing files look as though we deleted them while Obsidian was closed. Recording them as deleted would delete them on every device.
        - When more than ten files are missing, or more than a tenth of a larger Vault, the plug-in now stops before synchronising. The **Many files are missing from this Vault** dialogue lists up to 1,000 paths. Our choice applies to all the missing files, including those not shown.
        - **Keep Self-hosted LiveSync stopped** is the default and leaves these deletions unrecorded. Once the files are back, restart Obsidian.
        - If we deleted, moved, or renamed the files on purpose, **Record the deletions this once** lets that start-up record them. The plug-in then checks the Vault again. If the number of missing files still exceeds the limit and the check finds a newly missing file, it asks again before recording any of these deletions.
        - Fewer missing files are recorded as deleted without a question, as before. A Vault of ten files or fewer is therefore not protected.
    - See [Many files are missing from this Vault](https://github.com/vrtmrz/obsidian-livesync/blob/main/docs/troubleshooting.md#many-files-are-missing-from-this-vault) for what to check before answering.

### CLI

- **`daemon` and `mirror` now stop at the same limit instead of recording many missing files as deleted.**
    - The command exits with code `1` before reconciling any file. It names the first ten missing paths on standard error, and `--verbose` logs each path on its own line.
    - Check that the Vault folder is complete, then run the command again. If the files were deleted, moved, or renamed on purpose, add `--ignore-offline-deletion-limit` for that run only.
    - The option records every file missing during that run, not only the paths we reviewed. Keep it out of service units and scripts which start the CLI unattended.
    - See [Start-up stops because many files are missing](https://github.com/vrtmrz/obsidian-livesync/blob/main/src/apps/cli/README.md#start-up-stops-because-many-files-are-missing).

## 1.0.56

14th December, 2026

### Fixed

- **We can now [recover missed Object Storage changes](https://github.com/vrtmrz/obsidian-livesync/blob/1.0.56/docs/troubleshooting.md#an-object-storage-change-is-missing-after-synchronisation) without clearing transfer history.**
    - **We no longer skip unsent changes when an interrupted upload resumes.** ([Commonlib #247](https://github.com/vrtmrz/livesync-commonlib/issues/247))
        - If an upload stopped partway through a batch, the next sync could skip the rest of that batch.
        - The sending device now checks the unfinished batch again and sends the remaining changes.
        - For changes missed before updating, use **Maintenance → Syncing → Rescan local changes and send** on the original device (`journal-rescan send` in the CLI). This can send changes still in its local database, including new edits.
    - **We no longer miss changes just because a newer upload arrived first.** ([Commonlib #248](https://github.com/vrtmrz/livesync-commonlib/issues/248))
        - The plug-in now looks back one hour on each sync and checks every page of the listing.
        - Longer delays or differences between device clocks can still put a change outside that window. To check all retained Journals, use **Maintenance → Syncing → Rescan remote Journals and receive** on the affected device (`journal-rescan receive` in the CLI). This sends no local changes.

### Improved

- **We can check the [folder prefix](https://github.com/vrtmrz/obsidian-livesync/blob/1.0.56/docs/settings.md#file-prefix-on-the-bucket) before testing or saving an Object Storage connection.**
    - A prefix such as `notes` also matches `notes-old/`. When setting up or editing a connection, we can now add the trailing slash, keep the prefix as typed, or go back and edit it.
    - Existing connections keep their saved prefixes.

### CLI

- **We can now use Fast Fetch from the CLI.**
    - `fetch-fast --force` can stream data from CouchDB to replace the local database and apply the result to the Vault. If interrupted, the next invocation starts from the beginning.
    - Applying remote deletions to the Vault ([#1408](https://github.com/vrtmrz/obsidian-livesync/issues/1408))
        - `fetch --force` can leave a file in the Vault after it was deleted on another device. Its behaviour is unchanged.
        - To remove these files, use `fetch-fast --force --delete-remote-deleted`. This requires a retained, conflict-free deletion record for each file.
        - **Please back up local edits first.** This option can delete files with newer, unsynchronised changes.
- To replay Journals, `journal-reset <send|receive|both> --force` clears the selected local history. The reset itself transfers nothing and leaves the bucket untouched.

## 1.0.55

14th December, 2026

This round of improvements gave us plenty to reflect on. I think that is partly why it took a little longer than expected.

Some of the changes in this release are quite far-reaching. We will keep making adjustments, one step at a time. If you notice anything unusual, please do let us know.

**Before updating**, please finish any initial Fetch on the version that started it.

### Improved Overall Reliability through Structural Optimisation

Parts of the plug-in had grown rather haphazardly over time. We have gradually brought related tasks together. We have also simplified the synchronisation lifecycle.

- More reliable recovery of unfinished work
    - The plug-in now keeps track of pending changes and their retries in one place.
    - This helps it pick up where it left off after a restart.

- Safer start-up and setup
    - We have removed some of the more fragile handovers between stages and made others safer.
    - At start-up, the plug-in reuses the database prepared by Fetch or Rebuild.
    - If the setup wizard cannot schedule Fetch or Rebuild, the previous settings stay in place.

### Fixed

- **The plug-in now preserves the synchronisation state across setup, shutdown, and restart.**
    - Continuing setup after Obsidian restarts ([#1407](https://github.com/vrtmrz/obsidian-livesync/issues/1407))
        - The welcome message could reappear and leave setup unfinished.
        - Joining an existing remote opens the Fetch options. Initialising a remote from this Vault opens the Rebuild confirmation.
    - Preserving a manual pause
        - If we pause synchronisation before setup, it stays paused even if the wizard cannot save the settings.
    - Keeping track of unfinished file updates across restarts
        - If the plug-in cannot read the list of pending changes, it leaves the list intact on shutdown.

- **Emoji now survive synchronisation with the legacy V1 splitter.**
    - Transferring text files through S3 ([Commonlib PR #256](https://github.com/vrtmrz/livesync-commonlib/pull/256), [#1389](https://github.com/vrtmrz/obsidian-livesync/issues/1389))
        - An emoji split across two Chunks could appear as two replacement characters on other devices.
        - The splitter now adjusts the Chunk boundary to keep the character intact.
        - This change cannot restore characters already lost.

- **We can now include or exclude files and folders with spaces in their names.**
    - File filters for normal files and Hidden File Sync ([Commonlib #246](https://github.com/vrtmrz/livesync-commonlib/issues/246))
        - Regular expressions now retain literal spaces. For example, `^Private Notes/` matches `Private Notes/` but not `PrivateNotes/`.
        - Review any patterns that relied on spaces being removed. If an exclusion failed, check which files were uploaded.

- **We can now transfer our batching preferences to another device.**
    - Transferring **Batch database update** by QR code
        - Older codes stored the minimum delay. New codes also record whether batching is enabled.
        - To transfer both settings, update the plug-in on both devices. Then generate a new code.

- **Saving settings in the background no longer interrupts number entry.**
    - The **Minimum interval for syncing** field keeps focus after the first digit.

### Improved

- **Synchronisation now stays paused if the plug-in cannot verify the local database.**
    - Checking the local database at start-up and after a lost connection ([#1398](https://github.com/vrtmrz/obsidian-livesync/issues/1398))
        - An empty database can still open in place of the original. The plug-in checks its identity before assigning a new node ID.
        - If verification fails, file updates also pause. Close the warning to stay paused, or restart Obsidian to check again.
        - A scheduled Fetch or Rebuild still opens its confirmation first.
    - Resuming an interrupted Fast Fetch
        - Fast Fetch can resume from its saved position in the same database. If the name matches but the database ID differs, synchronisation stays paused.
    - Deleting the local database
        - **Delete** in **Maintenance** keeps the record of the previous database. This can trigger a mismatch warning after restart.

- **An emergency stop now takes effect before the plug-in opens the local database.**
    - Close Obsidian and place `redflag.md` at the Vault root. Then restart Obsidian.
    - The log and Report remain available. Both reset actions in **Maintenance** stay disabled while the database is closed.

- **Changing both Scram Switches now prompts us to restart only once.**
    - In **Hatch**, change one or both switches and select **Apply**.

- **We can now return to setup or restore settings without losing the local database.**
    - Choosing what to keep when returning to setup
        - **Back to non-configured** in **Hatch** keeps saved settings and the local database.
        - Please back up the Vault before using **Discard** in **Maintenance**. Confirm once to reset the settings and local database. Obsidian then restarts. Vault files and remote data stay in place.
        - Both actions discard unsaved settings edits on confirmation.
    - Restoring settings without a Fetch, Rebuild, or restart
        - When importing a Setup URI or QR code, choose **Apply settings only (advanced)**. Use this option only on a device with compatible synchronisation data.
        - The wizard confirms the import. A separate notice lists any settings it turned off.

- **P2P Status is now available before we create our first profile.**
    - Run **P2P Sync : Open P2P Status** from the command palette. Select **+** (**Create P2P remote**).

### Acknowledgements

- Thank you, @NginxL, for fixing the V1 text splitter ([Commonlib PR #256](https://github.com/vrtmrz/livesync-commonlib/pull/256)).

## 1.0.54

4th December, 2026

### Fixed

- Excluding files opened from outside the Vault in Obsidian ([#1390](https://github.com/vrtmrz/obsidian-livesync/issues/1390), [Commonlib PR #244](https://github.com/vrtmrz/livesync-commonlib/pull/244))
    - The built-in filter excludes paths beginning with `file:` regardless of case, including Windows paths such as `file:C:/…`.
    - Previously stored `file:` records remain in the database and may still be transferred by database replication.

### Improved

- Improved local database handling when returning to Obsidian on iOS ([PR #1400](https://github.com/vrtmrz/obsidian-livesync/pull/1400), [#1393](https://github.com/vrtmrz/obsidian-livesync/issues/1393))
    - A Vault scan already in progress waits for the local database check before starting another file. If the plug-in successfully reopens the same database, the scan can continue.
    - If individual files still fail, the scan summary shows how many were affected. Their paths are available in the log.

- Unified synchronisation exclusions in Obsidian under Git's `.gitignore` syntax ([settings guide](https://github.com/vrtmrz/obsidian-livesync/blob/main/docs/settings.md#ignore-files), [Commonlib PR #251](https://github.com/vrtmrz/livesync-commonlib/pull/251)).
    - **Use ignore files** applies this syntax to every configured ignore file for both normal and hidden files. Keep Docker rules and LiveSync rules in separate files when both kinds are needed.
    - Review existing patterns before synchronising with the update. To keep Obsidian workspace files excluded, replace `.obsidian/{workspace,workspace-mobile}.json` with one line for `.obsidian/workspace.json` and another for `.obsidian/workspace-mobile.json`.

- Expanded Traditional Chinese coverage in settings, setup, and database recovery ([PR #1376](https://github.com/vrtmrz/obsidian-livesync/pull/1376))
    - When **Display Language** is unset, the plug-in selects Traditional Chinese if Obsidian uses it.

### Acknowledgements

- Thank you, @nimula, for completing the Traditional Chinese localisation.
- Thank you, @Herselfta, for adding the external-file exclusion to Commonlib ([Commonlib PR #244](https://github.com/vrtmrz/livesync-commonlib/pull/244)).
- Thank you, @hugocowan, for fixing how direct database clients retrieve their synchronisation parameters in Commonlib ([Commonlib PR #239](https://github.com/vrtmrz/livesync-commonlib/pull/239)).

## 1.0.53

30th November, 2026

### Known issue

- Files from outside the Vault can enter synchronisation ([#1390](https://github.com/vrtmrz/obsidian-livesync/issues/1390))
    - When we edit a file from outside the Vault in Obsidian, LiveSync can save its contents as a `file:` record in the local database.
    - **Workaround.** On each device, open **Selector** → **Normal Files** → **Non-Synchronising files**, add `^[Ff][Ii][Ll][Ee]:` as a separate pattern, and select **Apply**.
    - This should exclude matching paths from new local database writes and normal Vault reflection on that device. Existing records remain in the database and may still be uploaded during later synchronisation.

### Fixed

- Choosing which filename to keep after a case-only rename conflict ([PR #1395](https://github.com/vrtmrz/obsidian-livesync/pull/1395), [#1378](https://github.com/vrtmrz/obsidian-livesync/issues/1378))
    - The dialogue shows the recorded spelling beside each revision. Choose a revision to keep its filename and content together.
    - When two text versions in the same folder have different content, select **Concat both as…** to choose the filename for the combined text.
    - If the filename chosen with **Concat both as…** now points to a different file, both versions stay available for review.
    - Automatic merges and **Concat both** keep the combined text in the original file when an earlier spelling now points to a different file. Both versions stay available if sync exclusions prevent saving.

- Saving the selected CSS snippet in Customisation Sync ([PR #1394](https://github.com/vrtmrz/obsidian-livesync/pull/1394))
    - **Use Local** and the other device's button save the selected version, including an empty snippet. **Cancel** keeps the file as it was.

- Applying a theme or plug-in file set from one device ([PR #1394](https://github.com/vrtmrz/obsidian-livesync/pull/1394))
    - Select the source device and choose **✓** to apply its saved set. This keeps files such as a plug-in's script and manifest from the same device. Binary files keep their original bytes, and files found only on the receiving device stay in place.
    - Individual JSON settings, including a plug-in's `data.json`, can still be compared and merged.

- Fly.io deployment continues when a region is specified before running `deploy-server.sh`. ([PR #1386](https://github.com/vrtmrz/obsidian-livesync/pull/1386))

### Improved

- Fewer repeated writes during bursts of local file changes in Obsidian ([PR #1395](https://github.com/vrtmrz/obsidian-livesync/pull/1395), [#1380](https://github.com/vrtmrz/obsidian-livesync/issues/1380))
    - When a group of changes cannot be queued, LiveSync reports it and later changes can still synchronise.
    - Once file activity settles, restart Obsidian for its usual Vault scan, or run **Scan storage and database again** with advanced features enabled. If a rename was missed, check both filenames after scanning. The old name may reappear if its deletion could not be established.

- Applying a new **Database suffix** restarts Obsidian before LiveSync opens the selected local database. ([PR #1395](https://github.com/vrtmrz/obsidian-livesync/pull/1395))

### CLI

- Resolve a conflict between a deletion and an edit. `info` marks the deletion and `resolve` accepts either revision. ([PR #1395](https://github.com/vrtmrz/obsidian-livesync/pull/1395))

### Acknowledgements

- Thank you, @caioniehues, for the Fly.io deployment fix.

## 1.0.52

22nd November, 2026

There were a few hiccups with this release. On several occasions, I considered putting Hidden File Sync on hold again, but as the issues have become clearer, I think we have managed to get it into a presentable state for now.

### Fixed

- Automatic recovery of waiting files after an offline CouchDB start ([PR #1374](https://github.com/vrtmrz/obsidian-livesync/pull/1374), [#1224](https://github.com/vrtmrz/obsidian-livesync/issues/1224))
    - After a confirmed connection failure at start-up, CouchDB LiveSync retries once when the device comes back online with the Vault in the foreground.
    - A successful initial pull lets files marked **Waiting** retrieve their content and reach the Vault.

- Separate appearance settings on devices using Hidden File Sync ([PR #1375](https://github.com/vrtmrz/obsidian-livesync/pull/1375), [#825](https://github.com/vrtmrz/obsidian-livesync/issues/825))
    - A **Selective** `appearance.json` lets us use dark mode on one device and light mode on another while other hidden files synchronise.
    - When both features are enabled, Customisation Sync handles **Selective** (the default) and **Flagged Selective** items, even if their saved file lists are empty or out of date.
    - **Ignore** excludes the item from both features. **Automatic** follows Hidden File Sync's target and ignore patterns, with a Notice if those patterns exclude any of the item's files.
    - With Customisation Sync disabled, Hidden File Sync selects files using its own patterns.

### Improved

- Resuming the intended sync mode after the first Fetch ([PR #1369](https://github.com/vrtmrz/obsidian-livesync/pull/1369), [#1367](https://github.com/vrtmrz/obsidian-livesync/issues/1367))
    - When we add a device with a Setup URI, **Before restarting** tells us which automatic synchronisation options Fetch leaves disabled.
    - After reviewing the Vault and any conflicts, restore the intended mode or triggers under **Sync Settings** → **Synchronization Method** for CouchDB or Object Storage.
    - For P2P, verify a manual synchronisation before restoring automatic options.

- Recovery from a CouchDB Fetch blocked by unsupported encryption ([PR #1370](https://github.com/vrtmrz/obsidian-livesync/pull/1370), [#1365](https://github.com/vrtmrz/obsidian-livesync/issues/1365))
    - In Obsidian, select **View recovery steps** when Standard or Fast Fetch stops. The CLI gives the reason and steps in its regular error output.
    - Please confirm that another device has a complete Vault, back up the Vaults and the remote database, and rebuild the remote from that device.
    - Retry Fetch on the receiving device after Rebuild.

- Clearer synchronisation status while waiting for files to appear ([PR #1374](https://github.com/vrtmrz/obsidian-livesync/pull/1374), [#1224](https://github.com/vrtmrz/obsidian-livesync/issues/1224))
    - The status bar and editor overlay distinguish a connection yet to open (`⚓`), a closed session (`⏹`), and a completed finite transfer (`✅`).
    - CouchDB and P2P count down to `(0)` as each direction catches up to the source's sequence at the start of the transfer.
    - Files may still be written to the Vault after the transfer completes.
    - On narrow panes, the editor overlay wraps between items.

- Stability improvements for large-file synchronisation on devices with limited memory ([Commonlib 0.7.0 release notes](https://github.com/vrtmrz/livesync-commonlib/releases/tag/0.7.0))
    - V3 Rabin-Karp reduces memory pressure when preparing large files for synchronisation on mobile and other memory-constrained devices.
    - The splitter reads the file in blocks of up to 1 MiB as it produces Chunks.

### Miscellaneous

- Dependency updates for LiveSync Commonlib (`0.7.0`) and Octagonal Wheels (`0.1.57`)
