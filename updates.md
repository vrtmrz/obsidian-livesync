# 1.0

Well then, everyone: it has been roughly a year since I declared the 0.25 beta. During that time, we have concentrated mainly on fixing defects and completing the features that the project needed.

Version 1.0 has been in mind for some time. We have now brought together the work intended to make it possible: stronger CI, more detailed tests, an E2E runner suited to synchronisation, and testing tools for physical devices. These now form a coherent Kit rather than a collection of isolated pieces. With those foundations in place, it seems that the time has finally come to reshape the structure of this repository.

None of this would have been possible without your issue reports, pull requests, sponsorship, and the support provided through OpenAI's Codex for Open Source. I would like to express my gratitude once again. As with every pull request contributed to the project, code produced with Codex and similar tools is reviewed and audited by me, vrtmrz. Anyone interested in how I manage that process can refer to my dotfiles.

This will call for your help once again. I would be very grateful for your co-operation as we build a sounder foundation for the project and its future development.

Earlier releases remain available in the 1.0 release history, the 1.0 preview history, the 0.25 release history, and the legacy release history.

## Unreleased

## 1.0.59

28th December, 2026

### Fixed

- **Check server requirements** now accepts spaces around the commas in `cors.origins`, as CouchDB does. ([#373](https://github.com/vrtmrz/obsidian-livesync/issues/373))
    - It also accepts a list which contains `*`.

- If CouchDB is unreachable when Obsidian starts, the remote chunk safety check no longer prevents Periodic Sync or LiveSync mode from starting. ([#1447](https://github.com/vrtmrz/obsidian-livesync/issues/1447))

### Improved

- We can now check whether local changes still need sending in the status bar and editor. For CouchDB and Object Storage, 🛏️ means the first outgoing check is pending, 📤 means local work or upload confirmation is pending, and ☕ means the outgoing check has caught up. If we cannot confirm the upload, 💭 appears once local file processing finishes. Other devices may still need to sync.
- The display shows how many documents have unresolved conflicts (🪢). Repeated edits to one file now count once under 🛫. Replication shows ⛵ at start-up and ⚓ both before the first connection and after each completed run.

## 1.0.58

23rd December, 2026

### Fixed

- A manual sync no longer interrupts continuous CouchDB synchronisation as it starts. ([#1401](https://github.com/vrtmrz/obsidian-livesync/issues/1401))
    - If we request a sync between the initial pull and the start of live replication, LiveSync skips the manual request and keeps continuous sync running.

- Reopening a P2P room now waits for the previous session to close.
    - The previous session can no longer remove the new session’s subscriptions after we reconnect.

- On iOS, LiveSync now preserves the UTF-8 byte order mark (BOM) when importing and rescanning text files. ([#1056](https://github.com/vrtmrz/obsidian-livesync/issues/1056))

- Object Storage sync now preserves a literal `\f` at the start of a Chunk, for example in the LaTeX command `\frac`. ([#1439](https://github.com/vrtmrz/obsidian-livesync/issues/1439))
    - Updating does not repair Chunks already stored incorrectly on a device. If a note was affected, please pause synchronisation, back up all copies, and follow the [Fetch recovery steps](docs/troubleshooting.md#object-storage-drops-characters-from-a-note).
    - Some older records remain ambiguous when LiveSync cannot verify the Chunk ID.

### CLI

- The CLI reduces disk writes during synchronisation by saving only changed key-value pairs and queue entries. ([PR #1381](https://github.com/vrtmrz/obsidian-livesync/pull/1381))
    - When we first open each Vault with the updated CLI, it imports any existing `keyvalue-db.json` into `keyvalue-db.sqlite` and renames the original file to `keyvalue-db.json.imported`.

### Acknowledgements

- Thank you, @ndbroadbent, for helping reduce disk writes in the CLI. ([PR #1381](https://github.com/vrtmrz/obsidian-livesync/pull/1381))

### A note on P2P compatibility

As many of us know, P2P synchronisation is designed for devices running the same version of Self-hosted LiveSync. In practice, different versions usually work together. This is the first time in a while that we need to make sure they all match.

Before we resume P2P synchronisation, please update Self-hosted LiveSync to the same version on all devices, including any CLI and WebPeer clients we use.

## 1.0.57

18th December, 2026

### Fixed

- Notes moved with another tool are less likely to reappear at their old paths after a restart. ([#1424](https://github.com/vrtmrz/obsidian-livesync/issues/1424))
    - Self-hosted LiveSync now picks up moves and deletions that Obsidian reports while the plug-in is reading the note.
    - Copies that have already reappeared stay in the Vault.

- A completed or cancelled Rebuild no longer prompts us to repeat it after a restart. ([#1434](https://github.com/vrtmrz/obsidian-livesync/issues/1434))
    - When Obsidian's trash setting was `null`, the file that scheduled the Rebuild could remain in the Vault.
    - If a Rebuild or Fetch flag remains, the plug-in names the file and stops before announcing completion or restarting.

### Improved

- We can now prevent accidental mass deletions when a Vault is only partly available. ([Commonlib #78](https://github.com/vrtmrz/livesync-commonlib/issues/78), [PR #1428](https://github.com/vrtmrz/obsidian-livesync/pull/1428))
    - If too many files are missing at start-up, the plug-in asks before recording them as deleted.
        - The limit is ten files or 10% of tracked files rounded up, whichever is greater. At or below the limit, the scan can still record deletions without asking.
    - If a backup is still being restored or a shared folder is unavailable, choose **Keep Self-hosted LiveSync stopped**.
    - If we deleted, moved, or renamed the files on purpose, choose **Record the deletions this once**.
        - The list shows up to 1,000 paths. **Confirmation covers all missing files, including those not shown.**

- More robust handling of conflicting edits
    - We can review each version in Document History and choose **Save revision copy** from the **…** menu before resolving the conflict.
    - If a deleted revision still holds the note, **Restore retained content** brings it back. The note synchronises without an extra edit.
    - Moving or deleting a note preserves edits received from other devices but not yet written to the Vault.
    - Hidden File Sync refreshes an open JSON comparison when we edit the same file locally.

- We can now connect to CouchDB through an authenticating proxy without saving a username or password. ([#1416](https://github.com/vrtmrz/obsidian-livesync/issues/1416))
    - Leave both **Username** and **Password** blank and keep **Use JWT Authentication** off.
    - Setup asks before connecting. The plug-in still sends any custom `Authorization` header.

- More settings and recovery instructions are available in Simplified Chinese. ([PR #1421](https://github.com/vrtmrz/obsidian-livesync/pull/1421))
    - These include the Object Storage prefix check and the options for recovering missed changes.

### Sunset

- If Self-hosted LiveSync finds a file in the original inline format, we should convert it manually.
    - Normal synchronisation now skips these files.
    - Choose **Convert old file format** in the notice, or run **Select an old-format file to convert** from the command palette.

### CLI

- `daemon` and `mirror` now stop before recording a large number of deletions at start-up. ([Commonlib #78](https://github.com/vrtmrz/livesync-commonlib/issues/78), [PR #1428](https://github.com/vrtmrz/obsidian-livesync/pull/1428))
    - Above the same limit as in Obsidian, the command exits with code `1` and lists the first ten paths on standard error. `--verbose` lists them all.
        - Even with `--verbose`, a retry can record deletions if the count falls to the limit or below.
    - For intentional deletions, add `--ignore-offline-deletion-limit` for that run only.
        - This includes files that have gone missing since we checked. Keep the option out of unattended scripts and services.

### Acknowledgements

- Thank you, @MinsehKim, for helping prevent accidental deletions in the plug-in and CLI. ([Commonlib #78](https://github.com/vrtmrz/livesync-commonlib/issues/78), [Commonlib PR #253](https://github.com/vrtmrz/livesync-commonlib/pull/253), [PR #1428](https://github.com/vrtmrz/obsidian-livesync/pull/1428))
- Thank you, @zeshuochen, for updating the Simplified Chinese translation. ([PR #1421](https://github.com/vrtmrz/obsidian-livesync/pull/1421))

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
