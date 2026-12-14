# Checking the local database before use

Self-hosted LiveSync 1.0.55 with Commonlib 0.10.0 includes the database identity
checks for [issue #1398](https://github.com/vrtmrz/obsidian-livesync/issues/1398).
The Android report describes an empty local database and a new node ID after a
foreground reconnect. The cause of the storage change is unknown. Self-hosted
LiveSync should resume automatically when it can identify the database it used
before. If PouchDB opens a replacement, creating the empty database is acceptable.
Using it for file reflection or synchronisation requires a separate decision.

## What to compare

Store the actual Pouch database name followed by the value returned by
`pouch.id()` in one private string in the Vault's plug-in `data.json`.
Apply `encodeURIComponent` to each value and join them with a printable ASCII
pipe (`|`). For example, a name containing `A|B` is encoded with `A%7CB`,
so only the separator is a literal pipe. Ordinary settings saves preserve this
string. Setup URIs, QR codes, and settings Markdown omit it.

The diagnostic report shows the redacted length followed by one result, for
example `𝑅𝐸𝐷𝐴𝐶𝑇𝐸𝐷(64 letters) (Full Matched)`.

| Result | Meaning |
| --- | --- |
| Full Matched | The whole saved string matches the identity of the selected database. |
| DB Name Matched | The complete name matches, but the readable Pouch ID differs. |
| No Match | The selected database has a different name. |
| Unavailable: closed | The plug-in has no open database to inspect. |
| Unavailable | The saved identity or the identity of the open database could not be read. |

Compare the whole identity first. If it differs, check whether the stored
string starts with the encoded name and its trailing pipe. A failed ID read
cannot establish that the ID differs. The report reads the selected open
handle. After the handle closes, the recent log in the full report can still
show the comparison made when the plug-in stopped. An unregistered Vault's
report omits the entry.

A file-level copy of `data.json` can carry another device's record, so a
mismatch alone cannot establish data loss.

Check the handle selected for ordinary use at start-up or during a foreground
reopen. The existing foreground `info()` probe can still confirm that the
current connection responds. If recovery opens another handle, compare that
handle before the plug-in can issue a node ID, scan the Vault, reflect files
in either direction, or resume replication.

| Saved record | Observation on the selected database | Result |
| --- | --- | --- |
| Present | Name and Pouch ID match | Continue with this database. |
| Present | The name or Pouch ID differs | Enter SCRAM and explain the mismatch. |
| Absent | The database has a readable Pouch ID and an existing, non-empty LiveSync node ID | Save the name and Pouch ID, then continue. |
| Absent | The database has no existing LiveSync node ID | Enter SCRAM. Leave the record absent. |
| Any | The saved record is malformed, a required read or open fails, or initial registration cannot be saved | Enter SCRAM. Preserve the previous record. |

Initial registration applies to a configured Vault upgraded in a stable state.
Complete the initial Fetch on the version that started it before upgrading.
Read the existing local node document on the candidate before the replicator
can create one. Its node ID is evidence of earlier LiveSync use. Subsequent
opens compare the Pouch ID. This requires one saved identity and no migration
marker.

## What the user can decide

Enter SCRAM **before** opening the dialogue. Pending file events must stay
on hold, and replication must stay stopped while the dialogue is open and
after it is dismissed. Identify Self-hosted LiveSync, explain what it could
establish about the database and why applying changes would be unsafe, and
recommend restarting Obsidian to check again.

A readable mismatch offers three actions in this order.

1. **Close and stay paused** is the default. Dismissing the dialogue has the
   same effect.
2. **Use this local database** records the checked database for this Vault and
   restarts Obsidian. Copying or restoring the plug-in's `data.json` can bring
   in a record for another database. The dialogue asks the user to back up the Vault
   first and to choose this action only if they recognise the local database
   they intend to keep. If the candidate changes, the choice expires.
3. **Restart Obsidian** checks the database again against the saved record.

## Emergency stop, scheduled recovery, and ordinary start-up

Obsidian checks for an emergency stop and scheduled recovery before opening the
database for ordinary use. With `redflag.md` at the Vault root, the existing
SCRAM handler stops start-up even if Fetch or Rebuild is also scheduled. Logs
and the Report remain available. Local database integrity and usage checks
require an open database.

When start-up reaches a scheduled Fetch or Rebuild, its confirmation is the
first database decision. Waiting for it leaves the saved identity and
suspension settings intact. Cancelling follows the reservation's existing
behaviour and preserves the saved identity. The next ordinary open performs
the usual check.

The ordinary open belongs after the existing layout handlers for onboarding,
SCRAM, Fetch, and Rebuild, and before the compatibility review. If an authorised
operation has already prepared its database, ordinary start-up can use it.
The CLI and WebApp keep their existing database opening order.

When an authorised Fetch or Rebuild recreates its target database, the
Rebuilder passes the recreated Pouch to its `onLocalDatabaseRecreated` method.
`ObsidianRebuilder` reads the name and ID from that handle and saves them
before the Rebuilder emits `EVENT_DATABASE_REBUILT` or starts transferring
data. If the read or save fails, the operation stops at that point. The CLI
and WebApp inherit the default implementation, which leaves settings unchanged.
Scheduling an operation, cancelling before database creation, or restoring
settings alone preserves the previous identity.

If Fast Fetch is interrupted, keep the target identity. On resume, compare the
reopened handle with the saved identity **before** using the checkpoint or
testing whether the database is empty. A match allows Fast Fetch to apply its
existing resume rules. On a mismatch or a read failure, enter SCRAM and leave
the saved identity intact. Another database must never receive the previous
database's sequence, including after a user explicitly accepts the replacement.

## How to verify the boundary

1. Reopen the original database after a connection failure. Check its Pouch
   ID, LiveSync node ID, and a known document revision before and after recovery.
2. Offer a different database under the same name at start-up and at foreground
   reopen. Check that SCRAM takes effect before the dialogue, no node ID is
   issued, and neither file reflection nor replication starts. Dismiss the
   dialogue and verify that queued work stays on hold.
3. Upgrade a configured Vault without a saved record. An existing LiveSync
   node ID permits registration. An empty database or an unreadable identity
   leaves the plug-in paused. Restart and verify the saved outcome.
4. Copy settings between Vaults. Check that restarting preserves the previous
   record, and that explicitly accepting the readable candidate applies only
   to that database. Confirm that ordinary saves preserve the identity and that
   shared settings omit it. Check all three results for readable databases, including a
   different name with an equal Pouch ID. Check the unavailable and unregistered
   cases. The report preserves the stored string's length and discloses neither
   value. Generating it leaves the source settings intact.
5. Restart with an accepted Fetch reservation and repeat with a Rebuild
   reservation. While the confirmation is open, check that there is only one
   dialogue and the identity check has not activated either SCRAM switch.
   Schedule and cancel a Fetch or Rebuild before it creates a database.
   Verify that the previous identity survives. Then start an authorised Fetch,
   check the saved identity before the first batch, and interrupt after a
   checkpoint. Resume once with the same database and once with a different,
   non-empty database under the same name. Only the first may use the saved
   sequence. The second must pause before transfer or reset.
6. Recreate a local database through the shared CLI and WebApp service modules.
   Verify that they emit `EVENT_DATABASE_REBUILT` even when the Pouch ID
   cannot be read, and that the saved identity remains unchanged.

These checks can supply a replacement database directly. Reproducing the
underlying Android storage event is a separate investigation. The existing
[connection recovery](local_database_connection_recovery.md) and
[Service Hub lifecycle](service_hub_lifecycle.md) documents describe the
reopen and initialisation hooks available to implement this check.
