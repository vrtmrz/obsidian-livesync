/**
 * Canonical English for LiveSync-owned messages whose wording is still being
 * exercised. These keys remain application-owned and must not be added to
 * Commonlib merely to make them available to the LiveSync translator.
 *
 * Japanese and Simplified Chinese overrides are optional. Missing translations
 * fall back to English. When the wording is ready for the full translation
 * workflow, move the message to the YAML catalogue and remove it from all
 * provisional maps in the same change.
 */
export const liveSyncProvisionalEnglishMessages = {
    "Review files which could not be reflected": "Review files which could not be reflected",
    "Review files which could not be reflected into the Vault after synchronisation.":
        "Review files which could not be reflected into the Vault after synchronisation.",
    "Review files": "Review files",
    Waiting: "Waiting",
    "Needs review": "Needs review",
    "Retry running": "Retry running",
    "The network was offline when the file content was needed.":
        "The network was offline when the file content was needed.",
    "A network error prevented the file content from being retrieved.":
        "A network error prevented the file content from being retrieved.",
    "Required file content was not found on the server.": "Required file content was not found on the server.",
    "The retrieved file content could not be validated.": "The retrieved file content could not be validated.",
    "The content request was cancelled.": "The content request was cancelled.",
    "The file content could not be retrieved.": "The file content could not be retrieved.",
    "The server did not authorise the content request.": "The server did not authorise the content request.",
    "Connection settings or compatibility checks prevented the content request.":
        "Connection settings or compatibility checks prevented the content request.",
    "The previous retry was interrupted. Review the file before retrying.":
        "The previous retry was interrupted. Review the file before retrying.",
    "The pending recovery state could not be saved. The automatic retry was not started.":
        "The pending recovery state could not be saved. The automatic retry was not started.",
    "Reflection could not be confirmed after the retry.": "Reflection could not be confirmed after the retry.",
    "Reason unavailable": "Reason unavailable",
    "Some files could not be reflected in the Vault. Review the affected files.":
        "Some files could not be reflected in the Vault. Review the affected files.",
    "There are no files waiting for reflection review.": "There are no files waiting for reflection review.",
    "Back to file list": "Back to file list",
    "Retry this file": "Retry this file",
    "Choose a file to review. Each entry shows its state and reason.":
        "Choose a file to review. Each entry shows its state and reason.",
    "Review file": "Review file",
    "The retry could not be started. Try again later.": "The retry could not be started. Try again later.",
    "A local database operation failed while the file was being reflected.":
        "A local database operation failed while the file was being reflected.",
    "Required file content could not be retrieved from the remote while the file was being reflected.":
        "Required file content could not be retrieved from the remote while the file was being reflected.",
    "The local database connection was unavailable when the file was being reflected.":
        "The local database connection was unavailable when the file was being reflected.",
    "Diagnostic summary": "Diagnostic summary",
    "Open log": "Open log",
    "Detailed P2P diagnostics and Log Pane output are enabled":
        "Detailed P2P diagnostics and Log Pane output are enabled",
    "Enable detailed P2P diagnostics and Log Pane output": "Enable detailed P2P diagnostics and Log Pane output",
    "Enable SyncGuard": "Enable SyncGuard",
    "Enable device-local SyncGuard protection during synchronisation.":
        "Enable device-local SyncGuard protection during synchronisation.",
    "Apply and restart": "Apply and restart",
    "Could not save the Database suffix. Check the log for details, then try again.":
        "Could not save the Database suffix. Check the log for details, then try again.",
    "SyncGuard minimum files": "SyncGuard minimum files",
    "Minimum number of Vault files required for SyncGuard protection to apply.":
        "Minimum number of Vault files required for SyncGuard protection to apply.",
    "Skip stopped Journal and resume": "Skip stopped Journal and resume",
    "Object Storage only. Confirm to skip the currently stopped Journal and resume replication. The confirmation names the exact Journal key and failure stage. Skipping may leave content or history missing; the next Journal failure still stops replication.":
        "Object Storage only. Confirm to skip the currently stopped Journal and resume replication. The confirmation names the exact Journal key and failure stage. Skipping may leave content or history missing; the next Journal failure still stops replication.",
    "Skip and resume": "Skip and resume",
    "No stopped Journal is available. Retry replication to identify the stopped Journal.":
        "No stopped Journal is available. Retry replication to identify the stopped Journal.",
    "Skip stopped Journal '${KEY}' at failure stage '${STAGE}' and resume replication? This may leave content or history missing.":
        "Skip stopped Journal '${KEY}' at failure stage '${STAGE}' and resume replication? This may leave content or history missing.",
    "The active replicator changed. Retry replication to identify the stopped Journal.":
        "The active replicator changed. Retry replication to identify the stopped Journal.",
    "Journal receipt did not complete after this action. Check the current failure before retrying.":
        "Journal receipt did not complete after this action. Check the current failure before retrying.",
    "File identity": "File identity",
    "Version 0 preserves legacy path identity; version 1 uses Unicode NFC. Physical file names stay unchanged. Update every device and stop synchronisation, then Rebuild from a complete authoritative Vault and Fetch on the other devices. With P2P, Rebuild prepares only the source device's local database. Resolve colliding file names first.":
        "Version 0 preserves legacy path identity; version 1 uses Unicode NFC. Physical file names stay unchanged. Update every device and stop synchronisation, then Rebuild from a complete authoritative Vault and Fetch on the other devices. With P2P, Rebuild prepares only the source device's local database. Resolve colliding file names first.",
    "Synchronisation protection": "Synchronisation protection",
    "Synchronising your Vault": "Synchronising your Vault",
    "Receiving changes from the server…": "Receiving changes from the server…",
    "Applying received changes to local notes…": "Applying received changes to local notes…",
    "Synchronisation was interrupted. You can continue locally, but some notes may be out of date.":
        "Synchronisation was interrupted. You can continue locally, but some notes may be out of date.",
    "At least ${COUNT} changed files received": "At least ${COUNT} changed files received",
    "Continue without waiting": "Continue without waiting",
    "Hidden File Sync is disabled on this device. Enable it in Sync Settings before using Automatic or initialising hidden files.":
        "Hidden File Sync is disabled on this device. Enable it in Sync Settings before using Automatic or initialising hidden files.",
    "Hidden File Sync initialisation was not started.": "Hidden File Sync initialisation was not started.",
    "Some files in this Automatic item are excluded by Hidden File Sync's target or ignore patterns and will not be synchronised automatically.":
        "Some files in this Automatic item are excluded by Hidden File Sync's target or ignore patterns and will not be synchronised automatically.",
    "(RegExp) Limit normal files to matching paths. Leave empty to allow all normal file paths. Hidden File Sync uses its own target patterns.":
        "(RegExp) Limit normal files to matching paths. Leave empty to allow all normal file paths. Hidden File Sync uses its own target patterns.",
    "(RegExp) Skip changes to matching normal and hidden files, locally and remotely.":
        "(RegExp) Skip changes to matching normal and hidden files, locally and remotely.",
    "Mute version notices": "Mute version notices",
    "Unmute version notices": "Unmute version notices",
    "Device name": "Device name",
    "Name this device": "Name this device",
    "Rename this device": "Rename this device",
    "Save name": "Save name",
    "Every device using this remote can see this name. It is stored there as plain text, even when end-to-end encryption is enabled. Leave it empty to remove the name.":
        "Every device using this remote can see this name. It is stored there as plain text, even when end-to-end encryption is enabled. Leave it empty to remove the name.",
    "This name change has not reached the remote yet. It is sent the next time synchronisation starts.":
        "This name change has not reached the remote yet. It is sent the next time synchronisation starts.",
    "The device name could not be saved. Try again.": "The device name could not be saved. Try again.",
    "Forget device record…": "Forget device record…",
    "Forget device record": "Forget device record",
    "Version notice choices are saved only for this Vault on this device. Compatibility checks remain enabled.":
        "Version notice choices are saved only for this Vault on this device. Compatibility checks remain enabled.",
    "The notification preference could not be saved. Try again.":
        "The notification preference could not be saved. Try again.",
    "Unknown platform": "Unknown platform",
    "This removes only this device's record from the remote.":
        "This removes only this device's record from the remote.",
    "This remote is unlocked. A device that returns can register again.":
        "This remote is unlocked. A device that returns can register again.",
    "This remote is locked. Use the existing recovery process for devices that need to join again.":
        "This remote is locked. Use the existing recovery process for devices that need to join again.",
    "This remote is locked. If the device returns, use the existing recovery process to join it again.":
        "This remote is locked. If the device returns, use the existing recovery process to join it again.",
    "This remote does not support conditional updates, so the device record could not be removed.":
        "This remote does not support conditional updates, so the device record could not be removed.",
    "This remote does not currently have a record of joined devices.":
        "This remote does not currently have a record of joined devices.",
    "This list shows device information recorded by the remote. It does not show whether a device is online now.":
        "This list shows device information recorded by the remote. It does not show whether a device is online now.",
    "This device has been locked out. Use the existing recovery process to join again.":
        "This device has been locked out. Use the existing recovery process to join again.",
    "This device": "This device",
    "This remote has been cleaned. Use the existing recovery process to join devices again as needed.":
        "This remote has been cleaned. Use the existing recovery process to join devices again as needed.",
    "The device record was forgotten.": "The device record was forgotten.",
    "The device record was already absent.": "The device record was already absent.",
    "The device list changed while you were trying to forget this device. Refresh the list before trying again.":
        "The device list changed while you were trying to forget this device. Refresh the list before trying again.",
    "The device information could not be loaded. Close this dialogue and open Joined devices again if the remote configuration has changed.":
        "The device information could not be loaded. Close this dialogue and open Joined devices again if the remote configuration has changed.",
    "Review device records for the active CouchDB or Object Storage connection.":
        "Review device records for the active CouchDB or Object Storage connection.",
    Refresh: "Refresh",
    "Plug-in version": "Plug-in version",
    Platform: "Platform",
    "Older Self-hosted LiveSync versions detected: ${versions}.":
        "Older Self-hosted LiveSync versions detected: ${versions}.",
    "Newer Self-hosted LiveSync versions detected: ${versions}.":
        "Newer Self-hosted LiveSync versions detected: ${versions}.",
    "Reviewing and aligning Self-hosted LiveSync versions across devices is recommended.":
        "Reviewing and aligning Self-hosted LiveSync versions across devices is recommended.",
    Open: "Open",
    "Not recorded": "Not recorded",
    "Not accepted": "Not accepted",
    "No joined devices are recorded on this remote.": "No joined devices are recorded on this remote.",
    "Locked out": "Locked out",
    "Loading joined devices…": "Loading joined devices…",
    "Last recorded": "Last recorded",
    "Joined devices could not be updated. Refresh the list and try again. If the remote configuration has changed, close this dialogue and open Joined devices again.":
        "Joined devices could not be updated. Refresh the list and try again. If the remote configuration has changed, close this dialogue and open Joined devices again.",
    "Joined devices are available after database startup with an active CouchDB or Object Storage connection.":
        "Joined devices are available after database startup with an active CouchDB or Object Storage connection.",
    "Joined devices": "Joined devices",
    "Review devices": "Review devices",
    "Synchronisation between different plug-in versions is generally safe unless the connection is explicitly blocked. However, it may be less efficient or use more storage, and P2P synchronisation may be unavailable.":
        "Synchronisation between different plug-in versions is generally safe unless the connection is explicitly blocked. However, it may be less efficient or use more storage, and P2P synchronisation may be unavailable.",
    "Forgetting…": "Forgetting…",
    "Forgetting the record does not delete Vault files or revoke credentials.":
        "Forgetting the record does not delete Vault files or revoke credentials.",
    "Forget this device record?": "Forget this device record?",
    "Forget device": "Forget device",
    Close: "Close",
    Cancel: "Cancel",
    "App version": "App version",
    Accepted: "Accepted",
    "Preparing follow-up report…": "Preparing follow-up report…",
    "Cancelling local search. Checked ${COUNT} entries.": "Cancelling local search. Checked ${COUNT} entries.",
    "Search current Vault paths and current local Metadata only. Older history and remote-only files are not searched.":
        "Search current Vault paths and current local Metadata only. Older history and remote-only files are not searched.",
    "The lookup does not read file contents or contact a remote database. Follow-up reports include current conflicts and merge bases.":
        "The lookup does not read file contents or contact a remote database. Follow-up reports include current conflicts and merge bases.",
    "Local file diagnostic report": "Local file diagnostic report",
    "Checked ${COUNT} local entries.": "Checked ${COUNT} local entries.",
    "Enter a valid report path pseudonym.": "Enter a valid report path pseudonym.",
    "Search cancelled. Matches found so far are shown.": "Search cancelled. Matches found so far are shown.",
    "No matches were found in current Vault paths or current local Metadata. Older history and remote-only files are not searched.":
        "No matches were found in current Vault paths or current local Metadata. Older history and remote-only files are not searched.",
    "Found ${COUNT} local matches.": "Found ${COUNT} local matches.",
    "The local search could not finish.": "The local search could not finish.",
    "The file could not be opened.": "The file could not be opened.",
    "The follow-up report could not be prepared.": "The follow-up report could not be prepared.",
    "Report path pseudonym": "Report path pseudonym",
    Source: "Source",
    Metadata: "Metadata",
    Vault: "Vault",
    "Metadata document ID": "Metadata document ID",
    "No current Metadata document": "No current Metadata document",
    "Current Vault file": "Current Vault file",
    Present: "Present",
    Missing: "Missing",
    "Open file": "Open file",
    "Prepare follow-up report": "Prepare follow-up report",
    "This report uses pseudonyms. Review its coverage before sharing.":
        "This report uses pseudonyms. Review its coverage before sharing.",
    "Back to matches": "Back to matches",
    "Reading revisions": "Reading revisions",
    "Calculating database usage": "Calculating database usage",
    "Discovering revisions": "Discovering revisions",
    "Find a file from a report pseudonym": "Find a file from a report pseudonym",
    "Find matching paths in this Vault and local Metadata, then prepare a follow-up report using the same pseudonyms.":
        "Find matching paths in this Vault and local Metadata, then prepare a follow-up report using the same pseudonyms.",
    "Find file": "Find file",
    "⚠️ Initialise or overwrite the remote": "⚠️ Initialise or overwrite the remote",
    "🔗 Join this device": "🔗 Join this device",
    "⚙️ Apply settings only (advanced)": "⚙️ Apply settings only (advanced)",
    "Configure TURN when a direct connection cannot be established or when you select TURN relay only.":
        "Configure TURN when a direct connection cannot be established or when you select TURN relay only.",
    "TURN configuration": "TURN configuration",
    Manual: "Manual",
    "Managed (Cloudflare)": "Managed (Cloudflare)",
    "TURN Key ID": "TURN Key ID",
    "TURN Key API Token": "TURN Key API Token",
    "Unsupported TURN configuration": "Unsupported TURN configuration",
    "The API token is saved with this profile and included in Setup URI and QR code sharing. Temporary TURN credentials are kept in memory only.":
        "The API token is saved with this profile and included in Setup URI and QR code sharing. Temporary TURN credentials are kept in memory only.",
    "TURN relay only requires a TURN server or a configured credential source under Advanced Settings.":
        "TURN relay only requires a TURN server or a configured credential source under Advanced Settings.",
    "TURN relay only requires TURN configuration. Connection path has been restored to Automatic.":
        "TURN relay only requires TURN configuration. Connection path has been restored to Automatic.",
    "Enter a TURN Key ID.": "Enter a TURN Key ID.",
    "TURN Key ID contains unsupported characters.": "TURN Key ID contains unsupported characters.",
    "Enter a TURN Key API Token.": "Enter a TURN Key API Token.",
    "TURN Key API Token must use Bearer token syntax.": "TURN Key API Token must use Bearer token syntax.",
    "The selected TURN configuration is not supported.": "The selected TURN configuration is not supported.",

    "Setup Complete: Preparing to Fetch from Another Device": "Setup Complete: Preparing to Fetch from Another Device",
    "The P2P connection has been configured successfully. The initial synchronisation data must now be fetched from an online source device.":
        "The P2P connection has been configured successfully. The initial synchronisation data must now be fetched from an online source device.",
    "After restarting, select an online source device for the initial Fetch. The local LiveSync database on this device will be rebuilt from that source. Unsynchronised files in this Vault may conflict with the fetched data.":
        "After restarting, select an online source device for the initial Fetch. The local LiveSync database on this device will be rebuilt from that source. Unsynchronised files in this Vault may conflict with the fetched data.",
    "Restart this device, then choose the source device when P2P Rebuild opens.":
        "Restart this device, then choose the source device when P2P Rebuild opens.",
    "Restart and Select Source Device": "Restart and Select Source Device",
    "P2P Status pane": "P2P Status pane",
    "No central data-storage server is required, but a signalling relay is required for peer discovery. Both devices must be online at the same time. Vault data travels through the encrypted P2P connection, not through the signalling relay. Some features may be limited.":
        "No central data-storage server is required, but a signalling relay is required for peer discovery. Both devices must be online at the same time. Vault data travels through the encrypted P2P connection, not through the signalling relay. Some features may be limited.",
    "P2P requires no central data-storage server, but it still uses a signalling relay for peer discovery.":
        "P2P requires no central data-storage server, but it still uses a signalling relay for peer discovery.",
    "Signalling relay URLs": "Signalling relay URLs",
    "Peer discovery uses Nostr-compatible signalling relays.":
        "Peer discovery uses Nostr-compatible signalling relays.",
    "Use the project's public signalling relay": "Use the project's public signalling relay",
    "The project's public signalling relay is a best-effort convenience operated by the project author. It does not store Vault contents, but signalling metadata may be visible to the relay. Availability and log retention are not guaranteed. You can replace it with your own Nostr-compatible relay.":
        "The project's public signalling relay is a best-effort convenience operated by the project author. It does not store Vault contents, but signalling metadata may be visible to the relay. Availability and log retention are not guaranteed. You can replace it with your own Nostr-compatible relay.",
    "Learn more about P2P connections": "Learn more about P2P connections",
    "Learn more about signalling and TURN": "Learn more about signalling and TURN",
    "WebRTC encrypts data between your devices, including when it passes through TURN. The TURN provider cannot read the transferred data. It can see network addresses and traffic volume.":
        "WebRTC encrypts data between your devices, including when it passes through TURN. The TURN provider cannot read the transferred data. It can see network addresses and traffic volume.",
    "Connection compatibility": "Connection compatibility",
    "P2P message size": "P2P message size",
    Standard: "Standard",
    Reduced: "Reduced",
    Conservative: "Conservative",
    "Maximum compatibility": "Maximum compatibility",
    "Smaller messages can improve compatibility on paths which fragment or drop larger WebRTC messages. This setting limits outgoing P2P messages, so use a compatible profile on each sending device when required.":
        "Smaller messages can improve compatibility on paths which fragment or drop larger WebRTC messages. This setting limits outgoing P2P messages, so use a compatible profile on each sending device when required.",
    "Connection path": "Connection path",
    "TURN relay only": "TURN relay only",
    "TURN relay only is available when at least one valid TURN server URL is configured under Advanced Settings.":
        "TURN relay only is available when at least one valid TURN server URL is configured under Advanced Settings.",
    "TURN relay only requires at least one valid TURN server URL. Connection path has been restored to Automatic.":
        "TURN relay only requires at least one valid TURN server URL. Connection path has been restored to Automatic.",
    "Announce changes": "Announce changes",
    "Announce changes automatically after connecting": "Announce changes automatically after connecting",
    "When enabled, this device notifies connected peers after a local change. The notification contains no Vault data; a peer which follows this device then fetches the change through the encrypted P2P connection.":
        "When enabled, this device notifies connected peers after a local change. The notification contains no Vault data; a peer which follows this device then fetches the change through the encrypted P2P connection.",
    "Stop announcing changes": "Stop announcing changes",
    "Start announcing changes": "Start announcing changes",
    "Follow changes": "Follow changes",
    "Stop following changes from this device": "Stop following changes from this device",
    "Follow changes from this device": "Follow changes from this device",
    "Synchronise when this device connects": "Synchronise when this device connects",
    "Follow whenever this device connects": "Follow whenever this device connects",
    "Include in the P2P synchronisation command": "Include in the P2P synchronisation command",
    "More actions for ${DEVICE}": "More actions for ${DEVICE}",
    "Use this device's settings": "Use this device's settings",
    Retry: "Retry",
    "No Synchronisation Settings Found": "No Synchronisation Settings Found",
    "The selected remote has no saved synchronisation settings. This is normal for a new remote. Use this device's settings, or cancel if you expected existing settings.":
        "The selected remote has no saved synchronisation settings. This is normal for a new remote. Use this device's settings, or cancel if you expected existing settings.",
    "Could Not Read Synchronisation Settings": "Could Not Read Synchronisation Settings",
    "Could not read the remote's synchronisation settings. Check the connection and credentials, then retry.":
        "Could not read the remote's synchronisation settings. Check the connection and credentials, then retry.",
    "Could not read the remote's synchronisation settings. Retry, or continue the overwrite with this device's settings. A working connection is still required.":
        "Could not read the remote's synchronisation settings. Retry, or continue the overwrite with this device's settings. A working connection is still required.",
    "Skips checking and applying synchronisation settings from the remote.":
        "Skips checking and applying synchronisation settings from the remote.",
    "Connect without CouchDB credentials?": "Connect without CouchDB credentials?",
    "Both fields are blank. Try connecting without a CouchDB username and password? Any custom headers will still be sent.":
        "Both fields are blank. Try connecting without a CouchDB username and password? Any custom headers will still be sent.",
    "Change CouchDB server setting": "Change CouchDB server setting",
    "Change CouchDB server setting '${SETTING}' to '${VALUE}'?":
        "Change CouchDB server setting '${SETTING}' to '${VALUE}'?",
    "This file has unresolved conflicts.": "This file has unresolved conflicts.",
    "This file has ${COUNT} unresolved versions. They will be reviewed one pair at a time.":
        "This file has ${COUNT} unresolved versions. They will be reviewed one pair at a time.",
    "Sync now": "Sync now",
    "Apply pending changes now": "Apply pending changes now",
    "Copy database information for the active file": "Copy database information for the active file",
    "Copy database information for a file": "Copy database information for a file",
    "Copy revision, conflict, and local chunk availability information, including document and chunk identifiers but not file contents.":
        "Copy revision, conflict, and local chunk availability information, including document and chunk identifiers but not file contents.",
    "Choose file": "Choose file",
    "Choose a file to inspect": "Choose a file to inspect",
    "Database information for ${FILE}": "Database information for ${FILE}",
    "All revisions and chunk availability below are a snapshot of this device's local database; the remote is not queried. Review the Vault-relative path, document identifier, content-derived chunk identifiers, and metadata before sharing this report. File contents are omitted.":
        "All revisions and chunk availability below are a snapshot of this device's local database; the remote is not queried. Review the Vault-relative path, document identifier, content-derived chunk identifiers, and metadata before sharing this report. File contents are omitted.",
    "📁 Vault: ${SIZE} B · ${TIME}": "📁 Vault: ${SIZE} B · ${TIME}",
    "📁 Vault: missing": "📁 Vault: missing",
    "🗄️ Local DB: missing": "🗄️ Local DB: missing",
    "Vault and database revision": "Vault and database revision",
    "Vault file": "Vault file",
    "Database revision": "Database revision",
    "Vault file is newer": "Vault file is newer",
    "Database revision is newer": "Database revision is newer",
    "Within the two-second comparison window": "Within the two-second comparison window",
    "Timestamp comparison unavailable": "Timestamp comparison unavailable",
    "${ROLE}: ${REVISION}": "${ROLE}: ${REVISION}",
    "Winner revision": "Winner revision",
    "Conflict revision": "Conflict revision",
    "Unknown revision": "Unknown revision",
    "🗑️ Logical deletion": "🗑️ Logical deletion",
    "Readable on this device; recorded size ${RECORDED}, decoded size ${ACTUAL}":
        "Readable on this device; recorded size ${RECORDED}, decoded size ${ACTUAL}",
    "🧩 Missing chunks: ${COUNT}": "🧩 Missing chunks: ${COUNT}",
    "📦 DB: recorded ${RECORDED} B · decoded ${DECODED} B · Δsize ${DIFFERENCE} B":
        "📦 DB: recorded ${RECORDED} B · decoded ${DECODED} B · Δsize ${DIFFERENCE} B",
    "📦 DB: recorded ${RECORDED} B · decoded unavailable": "📦 DB: recorded ${RECORDED} B · decoded unavailable",
    "📁 Vault: ${VAULT} B · Δsize vs DB ${DIFFERENCE} B": "📁 Vault: ${VAULT} B · Δsize vs DB ${DIFFERENCE} B",
    "🕒 DB ${DATABASE_TIME} · Vault ${VAULT_TIME} · Δtime ${DIFFERENCE} ms (${RELATION})":
        "🕒 DB ${DATABASE_TIME} · Vault ${VAULT_TIME} · Δtime ${DIFFERENCE} ms (${RELATION})",
    "✅ Matches Vault": "✅ Matches Vault",
    "⚠️ Differs from Vault": "⚠️ Differs from Vault",
    "✅ Vault matches winner": "✅ Vault matches winner",
    "⚠️ Conflicts: ${COUNT}": "⚠️ Conflicts: ${COUNT}",
    "Compare with Vault": "Compare with Vault",
    "Apply this revision to Vault": "Apply this revision to Vault",
    "Apply database revision ${REVISION} to ${FILE}? The current Vault file will be overwritten.":
        "Apply database revision ${REVISION} to ${FILE}? The current Vault file will be overwritten.",
    "Apply database revision to Vault": "Apply database revision to Vault",
    "Mark this revision as the Vault version": "Mark this revision as the Vault version",
    "Store Vault file as a child of this revision": "Store Vault file as a child of this revision",
    "Correct recorded file size": "Correct recorded file size",
    "Apply logical deletion to Vault": "Apply logical deletion to Vault",
    "Apply logical deletion ${REVISION} to ${FILE}? The current Vault file will be removed.":
        "Apply logical deletion ${REVISION} to ${FILE}? The current Vault file will be removed.",
    "Retry reading revision": "Retry reading revision",
    "Discard this branch": "Discard this branch",
    "Discard branch": "Discard branch",
    "Discard database branch ${REVISION} of ${FILE}? This creates a logical deletion for that exact live branch. The current Vault file will not be changed.":
        "Discard database branch ${REVISION} of ${FILE}? This creates a logical deletion for that exact live branch. The current Vault file will not be changed.",
    "Discard unreadable revision": "Discard unreadable revision",
    "Discard database revision ${REVISION} of ${FILE}? This creates a logical deletion for that exact live revision. Missing content cannot be recovered by this action.":
        "Discard database revision ${REVISION} of ${FILE}? This creates a logical deletion for that exact live revision. Missing content cannot be recovered by this action.",
    "Revision metadata is unavailable on this device": "Revision metadata is unavailable on this device",
    "Shared ancestor ${REVISION} is not readable on this device. Automatic three-way merging may be unavailable, but the live revisions remain available for explicit review.":
        "Shared ancestor ${REVISION} is not readable on this device. Automatic three-way merging may be unavailable, but the live revisions remain available for explicit review.",
    "No shared ancestor is available for this conflict. The live revisions remain available for explicit review.":
        "No shared ancestor is available for this conflict. The live revisions remain available for explicit review.",
    "More actions for revision ${REVISION}": "More actions for revision ${REVISION}",
    "More actions for ${FILE}": "More actions for ${FILE}",
    "Show revision history": "Show revision history",
    "Store Vault file as a new local database document": "Store Vault file as a new local database document",
    "Copy database information": "Copy database information",
    "Recreate chunks for current Vault files": "Recreate chunks for current Vault files",
    "Recreate chunks from the files currently present in this Vault. This cannot reconstruct unavailable historical or conflict content.":
        "Recreate chunks from the files currently present in this Vault. This cannot reconstruct unavailable historical or conflict content.",
    "Recreate current chunks": "Recreate current chunks",
    "Resolve every conflict by modification time? This logically deletes every version except the newest one and cannot recover content which is already unavailable.":
        "Resolve every conflict by modification time? This logically deletes every version except the newest one and cannot recover content which is already unavailable.",
    "Resolve all conflicts by the newest version": "Resolve all conflicts by the newest version",
    "Inspect conflicts and file/database differences": "Inspect conflicts and file/database differences",
    "Scan Vault files and local-database Metadata for conflicts, missing chunks, identity mismatches, and differences. Each result provides actions for one exact entry or revision.":
        "Scan Vault files and local-database Metadata for conflicts, missing chunks, identity mismatches, and differences. Each result provides actions for one exact entry or revision.",
    "Begin inspection": "Begin inspection",
    "Metadata entry requires review and was left unchanged": "Metadata entry requires review and was left unchanged",
    "The stored document ID does not match the ID derived from its recorded path.":
        "The stored document ID does not match the ID derived from its recorded path.",
    "The stored document ID and recorded path are handled by different synchronisation features.":
        "The stored document ID and recorded path are handled by different synchronisation features.",
    "Stored document ID: ${ID}": "Stored document ID: ${ID}",
    "Expected document ID: ${ID}": "Expected document ID: ${ID}",
    "Source revision: ${REVISION}": "Source revision: ${REVISION}",
    "One-step repair is unavailable because this entry is ambiguous, no longer current, or unsafe to change.":
        "One-step repair is unavailable because this entry is ambiguous, no longer current, or unsafe to change.",
    "An exact target is already present; repair can remove the obsolete ID.":
        "An exact target is already present; repair can remove the obsolete ID.",
    "Repair is available for this entry.": "Repair is available for this entry.",
    "Repair this Metadata document ID": "Repair this Metadata document ID",
    "Repair Metadata ID": "Repair Metadata ID",
    "Keep unchanged": "Keep unchanged",
    "Repair Metadata document ID": "Repair Metadata document ID",
    "This moves one local Metadata entry to the ID derived from its recorded path.\n\n**File:** `${FILE}`  \n**Source:** `${SOURCE}@${REVISION}`  \n**Target:** `${TARGET}`\n\nThe target is verified before the source is removed. Its CouchDB revision ancestry cannot be preserved.\n\n> [!warning] Before repairing\n> - Back up this device.\n> - If file-name case or path obfuscation was intentionally changed for the whole database, use Rebuild instead.\n> - If other devices share this database, pause them, allow this device to upload the repair, then resume them one at a time.":
        "This moves one local Metadata entry to the ID derived from its recorded path.\n\n**File:** `${FILE}`  \n**Source:** `${SOURCE}@${REVISION}`  \n**Target:** `${TARGET}`\n\nThe target is verified before the source is removed. Its CouchDB revision ancestry cannot be preserved.\n\n> [!warning] Before repairing\n> - Back up this device.\n> - If file-name case or path obfuscation was intentionally changed for the whole database, use Rebuild instead.\n> - If other devices share this database, pause them, allow this device to upload the repair, then resume them one at a time.",
    "Metadata document ID repair and the ordinary Vault scan completed. Run this inspection again after synchronisation.":
        "Metadata document ID repair and the ordinary Vault scan completed. Run this inspection again after synchronisation.",
    "Metadata document ID repair completed, but the ordinary Vault scan did not run. Keep synchronisation paused, resolve the scan condition, then run 'Scan storage and database again'.":
        "Metadata document ID repair completed, but the ordinary Vault scan did not run. Keep synchronisation paused, resolve the scan condition, then run 'Scan storage and database again'.",
    "The inspected state changed. No repair was performed; run inspection again.":
        "The inspected state changed. No repair was performed; run inspection again.",
    "Repair stopped after creating the target. The source was retained. Run inspection again before retrying.":
        "Repair stopped after creating the target. The source was retained. Run inspection again before retrying.",
    "Repair failed before the source was removed. Run inspection again before retrying.":
        "Repair failed before the source was removed. Run inspection again before retrying.",
    "Connection settings": "Connection settings",
    "Saved connections": "Saved connections",
    "ID generation": "ID generation",
    "Accept unencrypted content": "Accept unencrypted content",
    "Enabled. Third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext; content sent by this plug-in remains encrypted.":
        "Enabled. Third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext; content sent by this plug-in remains encrypted.",
    "With this option enabled, third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext. This affects received content only; content sent by this plug-in remains encrypted.":
        "With this option enabled, third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext. This affects received content only; content sent by this plug-in remains encrypted.",
    "Accepting unencrypted content will be enabled. Third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext. This affects received content only; content sent by this plug-in remains encrypted.":
        "Accepting unencrypted content will be enabled. Third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext. This affects received content only; content sent by this plug-in remains encrypted.",
    "Keep current configuration": "Keep current configuration",
    "Set an ID key": "Set an ID key",
    "Current configuration: a saved ID key is used.": "Current configuration: a saved ID key is used.",
    "Current configuration: the saved ID key is retained while E2EE is off.":
        "Current configuration: the saved ID key is retained while E2EE is off.",
    "Current configuration: no ID key is saved. With E2EE enabled, keeping it uses legacy IDs tied to the E2EE passphrase.":
        "Current configuration: no ID key is saved. With E2EE enabled, keeping it uses legacy IDs tied to the E2EE passphrase.",
    "Changing the E2EE passphrase changes IDs generated by the legacy configuration.":
        "Changing the E2EE passphrase changes IDs generated by the legacy configuration.",
    "This uses a saved key for new Chunk IDs and obfuscated Metadata document IDs, so changing the E2EE passphrase does not derive a new key automatically.":
        "This uses a saved key for new Chunk IDs and obfuscated Metadata document IDs, so changing the E2EE passphrase does not derive a new key automatically.",
    Configured: "Configured",
    "The saved ID key is configured. Its source cannot be shown again.":
        "The saved ID key is configured. Its source cannot be shown again.",
    "Leave this input empty to keep the saved ID key.": "Leave this input empty to keep the saved ID key.",
    "Generate a random ID key": "Generate a random ID key",
    "How to set the ID key": "How to set the ID key",
    "Derive from current E2EE passphrase": "Derive from current E2EE passphrase",
    "Enter an ID source": "Enter an ID source",
    "Import an ID recovery code": "Import an ID recovery code",
    "ID source": "ID source",
    "ID recovery code": "ID recovery code",
    "Enter an ID recovery code": "Enter an ID recovery code",
    "Choose a long, unpredictable source. It is used once and cannot be shown again after saving. A recovery code can be displayed on this device later. This input also accepts a tagged recovery code.":
        "Choose a long, unpredictable source. It is used once and cannot be shown again after saving. A recovery code can be displayed on this device later. This input also accepts a tagged recovery code.",
    "Paste a tagged recovery code from an existing device to restore the same ID key.":
        "Paste a tagged recovery code from an existing device to restore the same ID key.",
    "For recovery after losing every device, save the recovery code after setup or choose an ID source you can reproduce.":
        "For recovery after losing every device, save the recovery code after setup or choose an ID source you can reproduce.",
    "Show current recovery code": "Show current recovery code",
    "Hide current recovery code": "Hide current recovery code",
    "Current ID recovery code": "Current ID recovery code",
    "Copy recovery code": "Copy recovery code",
    "Recovery code copied.": "Recovery code copied.",
    "The displayed recovery code belongs to the current key. Reopen this dialogue after saving to copy the replacement key.":
        "The displayed recovery code belongs to the current key. Reopen this dialogue after saving to copy the replacement key.",
    "The recovery code could not be copied. Select and copy the visible code instead.":
        "The recovery code could not be copied. Select and copy the visible code instead.",
    "The ID key is derived from the current E2EE passphrase and saved separately. Changing that passphrase later does not change the saved ID key. To reduce the risk of guessing that passphrase from known IDs, use a separate, unpredictable ID source instead.":
        "The ID key is derived from the current E2EE passphrase and saved separately. Changing that passphrase later does not change the saved ID key. To reduce the risk of guessing that passphrase from known IDs, use a separate, unpredictable ID source instead.",
    "An ID source is required to enable this option.": "An ID source is required to enable this option.",
    "The ID source or recovery code is invalid. Check it and try again.":
        "The ID source or recovery code is invalid. Check it and try again.",
    "Read normal-file Metadata and current conflicts locally and in CouchDB, then compare content for suspect groups. Choose original names or pseudonyms before starting.":
        "Read normal-file Metadata and current conflicts locally and in CouchDB, then compare content for suspect groups. Choose original names or pseudonyms before starting.",
    Inspect: "Inspect",
    "Return to setup on the next start? Your saved connection details and local database will be kept.":
        "Return to setup on the next start? Your saved connection details and local database will be kept.",
    "Unsaved changes to settings will be discarded.": "Unsaved changes to settings will be discarded.",
    "Your Vault files and the remote database will be kept. Obsidian will restart after the reset.":
        "Your Vault files and the remote database will be kept. Obsidian will restart after the reset.",
    "The new settings could not be saved. The local database was left intact. Synchronisation is paused.":
        "The new settings could not be saved. The local database was left intact. Synchronisation is paused.",
    "Settings have been reset, but the local database may still contain data. Obsidian will restart when you close this message.":
        "Settings have been reset, but the local database may still contain data. Obsidian will restart when you close this message.",
    "Both reset actions require an open local database.": "Both reset actions require an open local database.",
    "This leaves your Vault files and settings in place. If you see a database mismatch warning after restarting Obsidian, synchronisation stays paused.":
        "This leaves your Vault files and settings in place. If you see a database mismatch warning after restarting Obsidian, synchronisation stays paused.",
    "The local database reset did not complete.": "The local database reset did not complete.",
    "The local database must be open to inspect its integrity or usage. The log and Report are available while it is closed.":
        "The local database must be open to inspect its integrity or usage. The log and Report are available while it is closed.",
    "Inspect database integrity": "Inspect database integrity",
    "Inspection completed. Review the findings and coverage before sharing.":
        "Inspection completed. Review the findings and coverage before sharing.",
    "Inspection partially completed. Some information could not be checked; review the reported reasons.":
        "Inspection partially completed. Some information could not be checked; review the reported reasons.",
    "Inspection failed. The report records the available evidence and reasons.":
        "Inspection failed. The report records the available evidence and reasons.",
    "Inspection cancelled. The report contains only the evidence collected so far.":
        "Inspection cancelled. The report contains only the evidence collected so far.",
    "Report copied.": "Report copied.",
    "Copy failed. Select the report text and copy it manually.":
        "Copy failed. Select the report text and copy it manually.",
    "Download requested. You can also copy the report if downloads are unavailable on this device.":
        "Download requested. You can also copy the report if downloads are unavailable on this device.",
    "Pseudonyms include a public salt, so guessed paths can be checked. Original names include private filenames. Reports omit file contents and credentials.":
        "Pseudonyms include a public salt, so guessed paths can be checked. Original names include private filenames. Reports omit file contents and credentials.",
    "Read available local revisions and report their Chunk references. Settings are left unchanged.":
        "Read available local revisions and report their Chunk references. Settings are left unchanged.",
    "Inspect normal-file Metadata, current conflicts, and suspect content against the Vault. Remote inspection supports CouchDB. Older history is excluded; findings do not authorise deletion.":
        "Inspect normal-file Metadata, current conflicts, and suspect content against the Vault. Remote inspection supports CouchDB. Older history is excluded; findings do not authorise deletion.",
    "Include remote database": "Include remote database",
    "Names in this report": "Names in this report",
    "Pseudonyms (recommended)": "Pseudonyms (recommended)",
    "Original names": "Original names",
    "Cancelling inspection…": "Cancelling inspection…",
    "Items inspected": "Items inspected",
    "Cancel inspection": "Cancel inspection",
    "This report uses temporary pseudonyms. Counts and relationships remain visible.":
        "This report uses temporary pseudonyms. Counts and relationships remain visible.",
    "This report contains original paths and identifiers. Review them before sharing.":
        "This report contains original paths and identifiers. Review them before sharing.",
    "Partial Usage results are available as JSON so their coverage and reasons stay with the rows.":
        "Partial Usage results are available as JSON so their coverage and reasons stay with the rows.",
    "Report format": "Report format",
    "Diagnostic report": "Diagnostic report",
    "Copy report": "Copy report",
    "Save report": "Save report",
    "The inspection could not finish. Close this dialogue and try again after database startup.":
        "The inspection could not finish. Close this dialogue and try again after database startup.",
    "Resume scheduled fetch?": "Resume scheduled fetch?",
    "Apply these saved choices to the current remote?\n\nCurrent remote: ${REMOTE}\n\n- ${STAGE1}\n- ${STAGE2}\n\nThe fetch flag may remain after an interruption or an incomplete cleanup. Continue only if this fetch is still intended.":
        "Apply these saved choices to the current remote?\n\nCurrent remote: ${REMOTE}\n\n- ${STAGE1}\n- ${STAGE2}\n\nThe fetch flag may remain after an interruption or an incomplete cleanup. Continue only if this fetch is still intended.",
    "Continue with these choices": "Continue with these choices",
    "Choose again": "Choose again",
    "Saved fetch choices could not be read": "Saved fetch choices could not be read",
    "The fetch flag does not contain one supported selection. Choose new options and continue with the current remote?\n\nCurrent remote: ${REMOTE}\n\nThe flag contents will remain unchanged. The new choices apply only to this attempt; another restart will ask again. Completing or cancelling the fetch removes the flag.":
        "The fetch flag does not contain one supported selection. Choose new options and continue with the current remote?\n\nCurrent remote: ${REMOTE}\n\nThe flag contents will remain unchanged. The new choices apply only to this attempt; another restart will ask again. Completing or cancelling the fetch removes the flag.",
    "Choose new options and continue": "Choose new options and continue",
    "Batch database updates in LiveSync mode": "Batch database updates in LiveSync mode",
    "Wait for a bounded local quiet period before processing file updates in LiveSync mode, reducing intermediate database updates while delaying their reflection to remote devices.":
        "Wait for a bounded local quiet period before processing file updates in LiveSync mode, reducing intermediate database updates while delaying their reflection to remote devices.",
    Apply: "Apply",
    Add: "Add",
    Revert: "Revert",
    "Vault history": "Vault history",
    "From:": "From:",
    "To:": "To:",
    "Info:": "Info:",
    "To stop the countdown, tap anywhere on the dialogue": "To stop the countdown, tap anywhere on the dialogue",
    "Local database access could not be restored. Please restart Obsidian to check the database again.":
        "Local database access could not be restored. Please restart Obsidian to check the database again.",
    "Could not save the suspension settings. Staying paused for this session.":
        "Could not save the suspension settings. Staying paused for this session.",
    "The saved local database identity is malformed. Staying paused.":
        "The saved local database identity is malformed. Staying paused.",
    "Could not remove the previous Fast Fetch checkpoint. Staying paused.":
        "Could not remove the previous Fast Fetch checkpoint. Staying paused.",
    "Could not save the local database identity. Staying paused.":
        "Could not save the local database identity. Staying paused.",
    "We could not confirm that this is the correct local database for this Vault.":
        "We could not confirm that this is the correct local database for this Vault.",
    "Please also refer to the troubleshooting guide in the Self-hosted LiveSync repository.":
        "Please also refer to the troubleshooting guide in the Self-hosted LiveSync repository.",
    "If the problem persists, stay paused and search for **Generate full report** in the command palette to check the detailed log.":
        "If the problem persists, stay paused and search for **Generate full report** in the command palette to check the detailed log.",
    "Local database mismatch detected": "Local database mismatch detected",
    "Could not verify the local database": "Could not verify the local database",
    "Could not start the local database": "Could not start the local database",
    "Close and stay paused": "Close and stay paused",
    "Restart Obsidian": "Restart Obsidian",
    "Use this local database": "Use this local database",
    "The local database does not match the saved record for this Vault.":
        "The local database does not match the saved record for this Vault.",
    "We could not find a record of which local database this Vault used before.":
        "We could not find a record of which local database this Vault used before.",
    "Using this database could apply changes to the wrong version of a note.":
        "Using this database could apply changes to the wrong version of a note.",
    "We recommend restarting Obsidian to check the database again.":
        "We recommend restarting Obsidian to check the database again.",
    "Self-hosted LiveSync pauses file updates and synchronisation if the local database cannot be verified.":
        "Self-hosted LiveSync pauses file updates and synchronisation if the local database cannot be verified.",
    "We recommend restarting Obsidian to try again.": "We recommend restarting Obsidian to try again.",
    "To see the detailed log, close this dialogue and search for **Generate full report** in the command palette.":
        "To see the detailed log, close this dialogue and search for **Generate full report** in the command palette.",
    "Deliberately copying, editing, or restoring this plug-in's `data.json` can leave a record for a different database. If you know this is the database you intend to keep, back up the Vault, then select **${action}**. This records this database for future checks and restarts Obsidian. After restarting, you may be asked whether to resume file monitoring and apply database changes to your Vault. Resuming these operations requires another restart.":
        "Deliberately copying, editing, or restoring this plug-in's `data.json` can leave a record for a different database. If you know this is the database you intend to keep, back up the Vault, then select **${action}**. This records this database for future checks and restarts Obsidian. After restarting, you may be asked whether to resume file monitoring and apply database changes to your Vault. Resuming these operations requires another restart.",
    "The local database does not match the saved record for this Vault (${comparison}). Staying paused.":
        "The local database does not match the saved record for this Vault (${comparison}). Staying paused.",
} as const;

export type LiveSyncProvisionalMessageKey = keyof typeof liveSyncProvisionalEnglishMessages;

/** Japanese translations for provisional LiveSync messages which are already user-facing. */
export const liveSyncProvisionalJapaneseMessages: Partial<Record<LiveSyncProvisionalMessageKey, string>> = {
    "Enable SyncGuard": "SyncGuard を有効化",
    "Enable device-local SyncGuard protection during synchronisation.":
        "同期中に、このデバイスで SyncGuard による保護を有効にします。",
    "SyncGuard minimum files": "SyncGuard を適用する最小ファイル数",
    "Minimum number of Vault files required for SyncGuard protection to apply.":
        "SyncGuard による保護を適用するために必要な Vault 内の最小ファイル数です。",
    "Synchronisation protection": "同期保護",
    "Synchronising your Vault": "Vault を同期しています",
    "Receiving changes from the server…": "サーバーから変更を受信しています…",
    "Applying received changes to local notes…": "受信した変更をローカルノートに適用しています…",
    "Synchronisation was interrupted. You can continue locally, but some notes may be out of date.":
        "同期が中断されました。ローカルで作業を続けられますが、一部のノートは最新でない可能性があります。",
    "At least ${COUNT} changed files received": "変更されたファイルを少なくとも ${COUNT} 件受信しました",
    "Continue without waiting": "待たずに続行",
    "Hidden File Sync is disabled on this device. Enable it in Sync Settings before using Automatic or initialising hidden files.":
        "このデバイスでは非表示ファイル同期が無効です。Automatic を使用する場合や非表示ファイルを初期化する場合は、同期設定で有効にしてください。",
    "Hidden File Sync initialisation was not started.": "非表示ファイル同期は初期化されませんでした。",
    "Unknown platform": "不明なプラットフォーム",
    "This removes only this device's record from the remote.":
        "リモートから削除されるのは、このデバイスの記録のみです。",
    "This remote is unlocked. A device that returns can register again.":
        "このリモートのロックは解除されています。再接続したデバイスは再登録できます。",
    "This remote is locked. Use the existing recovery process for devices that need to join again.":
        "このリモートはロックされています。再参加が必要なデバイスには、既存の復旧手順を使用してください。",
    "This remote is locked. If the device returns, use the existing recovery process to join it again.":
        "このリモートはロックされています。デバイスが再接続した場合は、既存の復旧手順で再参加させてください。",
    "This remote does not support conditional updates, so the device record could not be removed.":
        "このリモートは条件付き更新に対応していないため、デバイスの記録を削除できませんでした。",
    "This remote does not currently have a record of joined devices.":
        "このリモートには参加済みデバイスの記録がありません。",
    "This list shows device information recorded by the remote. It does not show whether a device is online now.":
        "この一覧にはリモートに記録されたデバイス情報が表示されます。デバイスが現在オンラインかどうかは示しません。",
    "This device has been locked out. Use the existing recovery process to join again.":
        "このデバイスは接続を拒否されています。再参加するには、既存の復旧手順を使用してください。",
    "This device": "このデバイス",
    "This remote has been cleaned. Use the existing recovery process to join devices again as needed.":
        "このリモートはクリーンアップされました。必要に応じて、既存の復旧手順でデバイスを再参加させてください。",
    "The device record was forgotten.": "デバイスの記録を削除しました。",
    "The device record was already absent.": "デバイスの記録はすでにありません。",
    "The device list changed while you were trying to forget this device. Refresh the list before trying again.":
        "このデバイスの記録を削除しようとしている間に一覧が更新されました。もう一度試す前に一覧を再読み込みしてください。",
    "The device information could not be loaded. Close this dialogue and open Joined devices again if the remote configuration has changed.":
        "デバイス情報を読み込めませんでした。リモート設定を変更した場合は、このダイアログを閉じて「参加済みデバイス」を開き直してください。",
    "Review device records for the active CouchDB or Object Storage connection.":
        "アクティブな CouchDB またはオブジェクトストレージ接続のデバイス記録を確認します。",
    Refresh: "更新",
    "Plug-in version": "プラグインのバージョン",
    Platform: "プラットフォーム",
    "Older Self-hosted LiveSync versions detected: ${versions}.":
        "古いバージョンの Self-hosted LiveSync が検出されました: ${versions}。",
    "Newer Self-hosted LiveSync versions detected: ${versions}.":
        "新しいバージョンの Self-hosted LiveSync が検出されました: ${versions}。",
    "Reviewing and aligning Self-hosted LiveSync versions across devices is recommended.":
        "各デバイスの Self-hosted LiveSync のバージョンを確認し、揃えることをおすすめします。",
    Open: "開く",
    "Not recorded": "未記録",
    "Not accepted": "未承認",
    "No joined devices are recorded on this remote.": "このリモートには参加済みデバイスが記録されていません。",
    "Locked out": "接続拒否",
    "Loading joined devices…": "参加済みデバイスを読み込んでいます…",
    "Last recorded": "最終記録日時",
    "Joined devices could not be updated. Refresh the list and try again. If the remote configuration has changed, close this dialogue and open Joined devices again.":
        "参加済みデバイスを更新できませんでした。一覧を再読み込みしてもう一度お試しください。リモート設定を変更した場合は、このダイアログを閉じて「参加済みデバイス」を開き直してください。",
    "Joined devices are available after database startup with an active CouchDB or Object Storage connection.":
        "参加済みデバイスは、データベースの起動後に CouchDB またはオブジェクトストレージへの接続が有効になると表示されます。",
    "Joined devices": "参加済みデバイス",
    "Review devices": "デバイスを確認",
    "Synchronisation between different plug-in versions is generally safe unless the connection is explicitly blocked. However, it may be less efficient or use more storage, and P2P synchronisation may be unavailable.":
        "プラグインのバージョンが異なるデバイス間でも、接続が明示的にブロックされていなければ、通常は安全に同期できます。ただし、効率が低下したり、使用容量が増えたりする場合があります。また、P2P 同期を利用できないことがあります。",
    "Forgetting…": "記録を削除しています…",
    "Forgetting the record does not delete Vault files or revoke credentials.":
        "記録を削除しても、Vault 内のファイルは削除されず、認証情報も無効になりません。",
    "Forget this device record?": "このデバイスの記録を削除しますか？",
    "Forget device": "デバイスの記録を削除",
    Close: "閉じる",
    Cancel: "キャンセル",
    "App version": "アプリのバージョン",
    Accepted: "承認済み",
    "Preparing follow-up report…": "追加調査用レポートを準備しています…",
    "Cancelling local search. Checked ${COUNT} entries.":
        "ローカル検索をキャンセルしています。${COUNT}件を確認しました。",
    "Search current Vault paths and current local Metadata only. Older history and remote-only files are not searched.":
        "現在の Vault パスとローカルのメタデータのみを検索します。古い履歴やリモートにのみ存在するファイルは検索しません。",
    "The lookup does not read file contents or contact a remote database. Follow-up reports include current conflicts and merge bases.":
        "検索でファイルの内容を読み取ったり、リモートデータベースに接続したりすることはありません。追加調査用レポートには、現在の競合とマージベースが含まれます。",
    "Local file diagnostic report": "ローカルファイル診断レポート",
    "Checked ${COUNT} local entries.": "ローカルの項目を ${COUNT} 件確認しました。",
    "Enter a valid report path pseudonym.": "有効なレポート用パス仮名を入力してください。",
    "Search cancelled. Matches found so far are shown.":
        "検索をキャンセルしました。ここまでに見つかった一致項目を表示します。",
    "No matches were found in current Vault paths or current local Metadata. Older history and remote-only files are not searched.":
        "現在の Vault パスとローカルのメタデータに一致する項目はありません。古い履歴やリモートにのみ存在するファイルは検索していません。",
    "Found ${COUNT} local matches.": "ローカルで ${COUNT} 件見つかりました。",
    "The local search could not finish.": "ローカル検索を完了できませんでした。",
    "The file could not be opened.": "ファイルを開けませんでした。",
    "The follow-up report could not be prepared.": "追加調査用レポートを作成できませんでした。",
    "Report path pseudonym": "レポート用パス仮名",
    Source: "ソース",
    Metadata: "メタデータ",
    Vault: "Vault",
    "Metadata document ID": "メタデータドキュメント ID",
    "No current Metadata document": "現在のメタデータドキュメントなし",
    "Current Vault file": "現在の Vault ファイル",
    Present: "あり",
    Missing: "なし",
    "Open file": "ファイルを開く",
    "Prepare follow-up report": "追加調査用レポートを作成",
    "This report uses pseudonyms. Review its coverage before sharing.":
        "このレポートでは仮名を使用します。共有する前に、その対象範囲を確認してください。",
    "Back to matches": "検索結果に戻る",
    "Reading revisions": "リビジョンを読み込んでいます",
    "Calculating database usage": "データベース使用量を計算しています",
    "Discovering revisions": "リビジョンを確認しています",
    "Find a file from a report pseudonym": "レポート用の仮名からファイルを検索",
    "Find matching paths in this Vault and local Metadata, then prepare a follow-up report using the same pseudonyms.":
        "この Vault とローカルのメタデータから一致するパスを検索し、同じ仮名を使って追加調査用レポートを作成します。",
    "Find file": "ファイルを検索",
    "⚠️ Initialise or overwrite the remote": "⚠️ リモートを初期化または上書き",
    "🔗 Join this device": "🔗 このデバイスを参加させる",
    "⚙️ Apply settings only (advanced)": "⚙️ 設定のみ適用（高度な設定）",
    "Configure TURN when a direct connection cannot be established or when you select TURN relay only.":
        "直接接続を確立できない場合、または TURN リレーのみを選択する場合は、TURN を設定してください。",
    "TURN configuration": "TURN 設定",
    Manual: "手動",
    "Managed (Cloudflare)": "マネージド（Cloudflare）",
    "TURN Key ID": "TURN キー ID",
    "TURN Key API Token": "TURN キー API トークン",
    "Unsupported TURN configuration": "未対応の TURN 設定",
    "The API token is saved with this profile and included in Setup URI and QR code sharing. Temporary TURN credentials are kept in memory only.":
        "API トークンはこのプロファイルに保存され、セットアップ URI や QR コードでの共有にも含まれます。一時的な TURN 認証情報はメモリー上にのみ保持されます。",
    "TURN relay only requires a TURN server or a configured credential source under Advanced Settings.":
        "TURN リレーのみを使うには、TURN サーバーまたは高度な設定で認証情報の取得元を設定してください。",
    "Enter a TURN Key ID.": "TURN キー ID を入力してください。",
    "TURN Key ID contains unsupported characters.": "TURN キー ID に未対応の文字が含まれています。",
    "Enter a TURN Key API Token.": "TURN キー API トークンを入力してください。",
    "TURN Key API Token must use Bearer token syntax.":
        "TURN キー API トークンは Bearer トークン形式で入力してください。",
    "The selected TURN configuration is not supported.": "選択した TURN 設定には対応していません。",
    "Setup Complete: Preparing to Fetch from Another Device": "セットアップ完了: 別のデバイスから取得する準備中",
    "The P2P connection has been configured successfully. The initial synchronisation data must now be fetched from an online source device.":
        "P2P 接続を設定しました。初回の同期を行うため、オンラインのソースデバイスからデータを取得してください。",
    "After restarting, select an online source device for the initial Fetch. The local LiveSync database on this device will be rebuilt from that source. Unsynchronised files in this Vault may conflict with the fetched data.":
        "再起動後、初回取得のソースとなるオンラインデバイスを選択してください。このデバイスのローカル LiveSync データベースは、そのソースから再構築されます。この Vault で未同期のファイルは、取得したデータと競合する可能性があります。",
    "Restart this device, then choose the source device when P2P Rebuild opens.":
        "このデバイスを再起動してください。P2P 再構築が開いたら、ソースデバイスを選択します。",
    "Restart and Select Source Device": "再起動してソースデバイスを選択",
    "P2P Status pane": "P2P ステータスペイン",
    "No central data-storage server is required, but a signalling relay is required for peer discovery. Both devices must be online at the same time. Vault data travels through the encrypted P2P connection, not through the signalling relay. Some features may be limited.":
        "中央データストレージサーバーは不要ですが、ピアの検出にはシグナリングリレーが必要です。両方のデバイスが同時にオンラインである必要があります。Vault のデータは暗号化された P2P 接続を通り、シグナリングリレーを経由しません。一部の機能は制限される場合があります。",
    "P2P requires no central data-storage server, but it still uses a signalling relay for peer discovery.":
        "P2P には中央データストレージサーバーは不要ですが、ピアの検出にはシグナリングリレーを使用します。",
    "Signalling relay URLs": "シグナリングリレー URL",
    "Peer discovery uses Nostr-compatible signalling relays.":
        "ピアの検出には Nostr 互換のシグナリングリレーを使用します。",
    "Use the project's public signalling relay": "プロジェクトの公開シグナリングリレーを使用",
    "The project's public signalling relay is a best-effort convenience operated by the project author. It does not store Vault contents, but signalling metadata may be visible to the relay. Availability and log retention are not guaranteed. You can replace it with your own Nostr-compatible relay.":
        "プロジェクトの公開シグナリングリレーは、プロジェクト作者が便宜上、可能な範囲で運用しています。Vault の内容は保存されませんが、シグナリングのメタデータはリレーから見える場合があります。稼働状況やログの保存期間は保証されません。独自の Nostr 互換リレーに変更できます。",
    "Learn more about P2P connections": "P2P 接続について詳しく見る",
    "Learn more about signalling and TURN": "シグナリングと TURN について詳しく見る",
    "WebRTC encrypts data between your devices, including when it passes through TURN. The TURN provider cannot read the transferred data. It can see network addresses and traffic volume.":
        "TURN を経由する場合も含め、WebRTC はデバイス間のデータを暗号化します。TURN プロバイダーは転送データを読み取れませんが、ネットワークアドレスと通信量を確認できます。",
    "Connection compatibility": "接続互換性",
    "P2P message size": "P2P メッセージサイズ",
    Standard: "標準",
    Reduced: "縮小",
    Conservative: "保守的",
    "Maximum compatibility": "互換性を最大化",
    "Smaller messages can improve compatibility on paths which fragment or drop larger WebRTC messages. This setting limits outgoing P2P messages, so use a compatible profile on each sending device when required.":
        "メッセージを小さくすると、大きな WebRTC メッセージが分割または破棄される経路で互換性が向上する場合があります。この設定は送信する P2P メッセージのサイズを制限します。必要に応じて、送信側の各デバイスで互換性のあるプロファイルを選択してください。",
    "Connection path": "接続経路",
    "TURN relay only": "TURN リレーのみ",
    "TURN relay only is available when at least one valid TURN server URL is configured under Advanced Settings.":
        "高度な設定で有効な TURN サーバー URL を1つ以上設定すると、TURN リレーのみを選択できます。",
    "TURN relay only requires at least one valid TURN server URL. Connection path has been restored to Automatic.":
        "TURN リレーのみを使うには、有効な TURN サーバー URL が1つ以上必要です。接続経路を自動に戻しました。",
    "Announce changes": "変更を通知",
    "Announce changes automatically after connecting": "接続後に変更を自動通知",
    "When enabled, this device notifies connected peers after a local change. The notification contains no Vault data; a peer which follows this device then fetches the change through the encrypted P2P connection.":
        "有効にすると、ローカルで変更があったときに接続中のピアへ通知します。通知に Vault のデータは含まれません。このデバイスの変更を受け取る設定のピアは、暗号化された P2P 接続を通じて変更を取得します。",
    "Stop announcing changes": "変更の通知を停止",
    "Start announcing changes": "変更の通知を開始",
    "Follow changes": "変更を受け取る",
    "Stop following changes from this device": "このデバイスからの変更受信を停止",
    "Follow changes from this device": "このデバイスからの変更を受信",
    "Synchronise when this device connects": "このデバイスの接続時に同期",
    "Follow whenever this device connects": "このデバイスが接続するたびに変更を受信",
    "Include in the P2P synchronisation command": "P2P 同期コマンドに含める",
    "More actions for ${DEVICE}": "${DEVICE} のその他の操作",
    "Use this device's settings": "このデバイスの設定を使用",
    Retry: "再試行",
    "No Synchronisation Settings Found": "同期設定が見つかりません",
    "The selected remote has no saved synchronisation settings. This is normal for a new remote. Use this device's settings, or cancel if you expected existing settings.":
        "選択したリモートには保存済みの同期設定がありません。新しいリモートでは通常の状態です。このデバイスの設定を使用してください。既存の設定があるはずの場合はキャンセルしてください。",
    "Could Not Read Synchronisation Settings": "同期設定を読み取れませんでした",
    "Could not read the remote's synchronisation settings. Check the connection and credentials, then retry.":
        "リモートの同期設定を読み取れませんでした。接続と認証情報を確認してから、もう一度お試しください。",
    "Could not read the remote's synchronisation settings. Retry, or continue the overwrite with this device's settings. A working connection is still required.":
        "リモートの同期設定を読み取れませんでした。再試行するか、このデバイスの設定で上書きを続行してください。続行する場合も、接続が機能している必要があります。",
    "Skips checking and applying synchronisation settings from the remote.":
        "リモートの同期設定の確認と適用をスキップします。",
    "Change CouchDB server setting": "CouchDB サーバー設定を変更",
    "Change CouchDB server setting '${SETTING}' to '${VALUE}'?":
        "CouchDB サーバー設定「${SETTING}」を「${VALUE}」に変更しますか？",
    "TURN relay only requires TURN configuration. Connection path has been restored to Automatic.":
        "TURN リレーのみを使うには TURN の設定が必要です。接続経路を自動に戻しました。",
    "This file has unresolved conflicts.": "このファイルには未解決の競合があります。",
    "This file has ${COUNT} unresolved versions. They will be reviewed one pair at a time.":
        "このファイルには未解決の版が ${COUNT} 件あります。1組ずつ確認します。",
    "Sync now": "今すぐ同期",
    "Apply pending changes now": "保留中の変更を今すぐ適用",
    "Copy database information for the active file": "アクティブなファイルのデータベース情報をコピー",
    "Copy database information for a file": "ファイルのデータベース情報をコピー",
    "Copy revision, conflict, and local chunk availability information, including document and chunk identifiers but not file contents.":
        "ファイルの内容を含めずに、ドキュメント ID やチャンク ID などのリビジョン、競合、ローカルのチャンク有無に関する情報をコピーします。",
    "Choose file": "ファイルを選択",
    "Choose a file to inspect": "確認するファイルを選択",
    "Database information for ${FILE}": "${FILE} のデータベース情報",
    "All revisions and chunk availability below are a snapshot of this device's local database; the remote is not queried. Review the Vault-relative path, document identifier, content-derived chunk identifiers, and metadata before sharing this report. File contents are omitted.":
        "以下のリビジョンとチャンク有無は、このデバイスのローカルデータベースのスナップショットです。リモートには問い合わせません。このレポートを共有する前に、Vault からの相対パス、ドキュメント ID、コンテンツ由来のチャンク ID、メタデータを確認してください。ファイルの内容は含まれません。",
    "📁 Vault: ${SIZE} B · ${TIME}": "📁 Vault: ${SIZE} B · ${TIME}",
    "📁 Vault: missing": "📁 Vault: ファイルなし",
    "🗄️ Local DB: missing": "🗄️ ローカル DB: データなし",
    "Vault and database revision": "Vault とデータベースのリビジョン",
    "Vault file": "Vault ファイル",
    "Database revision": "データベースのリビジョン",
    "Vault file is newer": "Vault ファイルの方が新しい",
    "Database revision is newer": "データベースのリビジョンの方が新しい",
    "Within the two-second comparison window": "2秒以内の誤差範囲内",
    "Timestamp comparison unavailable": "タイムスタンプを比較できません",
    "${ROLE}: ${REVISION}": "${ROLE}: ${REVISION}",
    "Winner revision": "代表リビジョン",
    "Conflict revision": "競合リビジョン",
    "Unknown revision": "不明なリビジョン",
    "🗑️ Logical deletion": "🗑️ 論理削除",
    "Readable on this device; recorded size ${RECORDED}, decoded size ${ACTUAL}":
        "このデバイスで読み取り可能。記録サイズ ${RECORDED}、デコード後サイズ ${ACTUAL}",
    "🧩 Missing chunks: ${COUNT}": "🧩 チャンク不足: ${COUNT} 件",
    "📦 DB: recorded ${RECORDED} B · decoded ${DECODED} B · Δsize ${DIFFERENCE} B":
        "📦 DB: 記録 ${RECORDED} B · デコード後 ${DECODED} B · サイズ差 ${DIFFERENCE} B",
    "📦 DB: recorded ${RECORDED} B · decoded unavailable": "📦 DB: 記録 ${RECORDED} B · デコード後サイズは不明",
    "📁 Vault: ${VAULT} B · Δsize vs DB ${DIFFERENCE} B": "📁 Vault: ${VAULT} B · DB とのサイズ差 ${DIFFERENCE} B",
    "🕒 DB ${DATABASE_TIME} · Vault ${VAULT_TIME} · Δtime ${DIFFERENCE} ms (${RELATION})":
        "🕒 DB ${DATABASE_TIME} · Vault ${VAULT_TIME} · 時刻差 ${DIFFERENCE} ms（${RELATION}）",
    "✅ Matches Vault": "✅ Vault と一致",
    "⚠️ Differs from Vault": "⚠️ Vault と不一致",
    "✅ Vault matches winner": "✅ Vault は代表リビジョンと一致",
    "⚠️ Conflicts: ${COUNT}": "⚠️ 競合: ${COUNT} 件",
    "Compare with Vault": "Vault と比較",
    "Apply this revision to Vault": "このリビジョンを Vault に適用",
    "Apply database revision ${REVISION} to ${FILE}? The current Vault file will be overwritten.":
        "データベースのリビジョン ${REVISION} を ${FILE} に適用しますか？現在の Vault ファイルは上書きされます。",
    "Apply database revision to Vault": "データベースのリビジョンを Vault に適用",
    "Mark this revision as the Vault version": "このリビジョンを Vault の版として指定",
    "Store Vault file as a child of this revision": "Vault ファイルをこのリビジョンの子として保存",
    "Apply logical deletion to Vault": "論理削除を Vault に適用",
    "Apply logical deletion ${REVISION} to ${FILE}? The current Vault file will be removed.":
        "論理削除 ${REVISION} を ${FILE} に適用しますか？現在の Vault ファイルは削除されます。",
    "Retry reading revision": "リビジョンの読み込みを再試行",
    "Discard this branch": "このブランチを破棄",
    "Discard branch": "ブランチを破棄",
    "Discard database branch ${REVISION} of ${FILE}? This creates a logical deletion for that exact live branch. The current Vault file will not be changed.":
        "${FILE} のデータベースブランチ ${REVISION} を破棄しますか？この操作は該当する現行ブランチに論理削除を記録します。現在の Vault ファイルは変更されません。",
    "Discard unreadable revision": "読み取れないリビジョンを破棄",
    "Discard database revision ${REVISION} of ${FILE}? This creates a logical deletion for that exact live revision. Missing content cannot be recovered by this action.":
        "${FILE} のデータベースリビジョン ${REVISION} を破棄しますか？この操作は該当する現行リビジョンに論理削除を記録します。不足している内容はこの操作では復元できません。",
    "Revision metadata is unavailable on this device": "このデバイスではリビジョンのメタデータを利用できません",
    "Shared ancestor ${REVISION} is not readable on this device. Automatic three-way merging may be unavailable, but the live revisions remain available for explicit review.":
        "共有祖先 ${REVISION} はこのデバイスで読み取れません。自動3方向マージを利用できない場合がありますが、現行リビジョンは引き続き個別に確認できます。",
    "No shared ancestor is available for this conflict. The live revisions remain available for explicit review.":
        "この競合には共有祖先がありません。現行リビジョンは引き続き個別に確認できます。",
    "More actions for revision ${REVISION}": "リビジョン ${REVISION} のその他の操作",
    "More actions for ${FILE}": "${FILE} のその他の操作",
    "Show revision history": "リビジョン履歴を表示",
    "Store Vault file as a new local database document":
        "Vault ファイルを新しいローカルデータベースドキュメントとして保存",
    "Copy database information": "データベース情報をコピー",
    "Recreate chunks for current Vault files": "現在の Vault ファイルのチャンクを再作成",
    "Recreate chunks from the files currently present in this Vault. This cannot reconstruct unavailable historical or conflict content.":
        "この Vault に現在あるファイルからチャンクを再作成します。利用できない過去の内容や競合内容は復元できません。",
    "Recreate current chunks": "現在のチャンクを再作成",
    "Resolve every conflict by modification time? This logically deletes every version except the newest one and cannot recover content which is already unavailable.":
        "すべての競合を更新日時で解決しますか？最も新しい版以外はすべて論理削除され、すでに利用できない内容は復元できません。",
    "Resolve all conflicts by the newest version": "すべての競合を最も新しい版で解決",
    "Inspect conflicts and file/database differences": "競合とファイル／データベース間の差異を調査",
    "Scan Vault files and local-database Metadata for conflicts, missing chunks, identity mismatches, and differences. Each result provides actions for one exact entry or revision.":
        "Vault ファイルとローカルデータベースのメタデータをスキャンし、競合、チャンク不足、識別情報の不一致、差異を確認します。各結果から、該当する項目またはリビジョンに対する操作を選択できます。",
    "Begin inspection": "調査を開始",
    "Metadata entry requires review and was left unchanged": "確認が必要なメタデータ項目は変更せずに残しました",
    "The stored document ID does not match the ID derived from its recorded path.":
        "保存されたドキュメント ID が、記録されたパスから導出される ID と一致しません。",
    "The stored document ID and recorded path are handled by different synchronisation features.":
        "保存されたドキュメント ID と記録されたパスは、それぞれ異なる同期機能によって処理されます。",
    "Stored document ID: ${ID}": "保存されたドキュメント ID: ${ID}",
    "Expected document ID: ${ID}": "期待されるドキュメント ID: ${ID}",
    "Source revision: ${REVISION}": "ソースリビジョン: ${REVISION}",
    "One-step repair is unavailable because this entry is ambiguous, no longer current, or unsafe to change.":
        "この項目は情報があいまいであるか、最新ではないか、または変更が安全ではないため、ワンステップ修復は利用できません。",
    "An exact target is already present; repair can remove the obsolete ID.":
        "同一の対象がすでに存在するため、修復時に古い ID を削除できます。",
    "Repair is available for this entry.": "この項目は修復できます。",
    "Repair this Metadata document ID": "このメタデータドキュメント ID を修復",
    "Repair Metadata ID": "メタデータ ID を修復",
    "Keep unchanged": "変更せずに保持",
    "This moves one local Metadata entry to the ID derived from its recorded path.\n\n**File:** `${FILE}`  \n**Source:** `${SOURCE}@${REVISION}`  \n**Target:** `${TARGET}`\n\nThe target is verified before the source is removed. Its CouchDB revision ancestry cannot be preserved.\n\n> [!warning] Before repairing\n> - Back up this device.\n> - If file-name case or path obfuscation was intentionally changed for the whole database, use Rebuild instead.\n> - If other devices share this database, pause them, allow this device to upload the repair, then resume them one at a time.":
        "ローカルのメタデータ項目を、記録されたパスから導出される ID に移動します。\n\n**ファイル:** `${FILE}`  \n**移動元:** `${SOURCE}@${REVISION}`  \n**移動先:** `${TARGET}`\n\n移動元を削除する前に、移動先を検証します。CouchDB のリビジョン祖先は保持できません。\n\n> [!warning] 修復する前に\n> - このデバイスをバックアップしてください。\n> - データベース全体のファイル名の大文字・小文字の扱いやパス難読化を意図的に変更した場合は、代わりに再構築してください。\n> - 他のデバイスがこのデータベースを共有している場合は、それらを一時停止し、このデバイスから修復内容がアップロードされた後、1台ずつ再開してください。",
    "Metadata document ID repair and the ordinary Vault scan completed. Run this inspection again after synchronisation.":
        "メタデータドキュメント ID の修復と通常の Vault スキャンが完了しました。同期後にこの調査を再実行してください。",
    "Metadata document ID repair completed, but the ordinary Vault scan did not run. Keep synchronisation paused, resolve the scan condition, then run 'Scan storage and database again'.":
        "メタデータドキュメント ID の修復は完了しましたが、通常の Vault スキャンは実行されませんでした。同期を一時停止したままスキャンを妨げている状態を解消し、「ストレージとデータベースを再スキャン」を実行してください。",
    "The inspected state changed. No repair was performed; run inspection again.":
        "調査対象の状態が変化しました。修復は行われていません。調査を再実行してください。",
    "Repair stopped after creating the target. The source was retained. Run inspection again before retrying.":
        "移動先を作成した後、修復を停止しました。移動元は保持されています。再試行する前に調査を実行してください。",
    "Repair failed before the source was removed. Run inspection again before retrying.":
        "移動元を削除する前に修復が失敗しました。再試行する前に調査を実行してください。",
    "(RegExp) Limit normal files to matching paths. Leave empty to allow all normal file paths. Hidden File Sync uses its own target patterns.":
        "（正規表現）通常ファイルを一致するパスに限定します。空欄にすると、すべての通常ファイルパスが対象になります。非表示ファイル同期には専用の対象パターンを使用します。",
    "(RegExp) Skip changes to matching normal and hidden files, locally and remotely.":
        "（正規表現）一致する通常ファイルと非表示ファイルの変更を、ローカルとリモートの両方でスキップします。",
    "Repair Metadata document ID": "メタデータドキュメント ID を修復",
    "Connection settings": "接続設定",
    "Saved connections": "保存済みの接続",
    "ID generation": "ID の生成",
    "Keep current configuration": "現在の設定を維持",
    "Set an ID key": "ID キーを設定",
    "Current configuration: a saved ID key is used.": "現在の設定: 保存済みの ID キーを使用します。",
    "Current configuration: the saved ID key is retained while E2EE is off.":
        "現在の設定: E2EE が無効な間も保存済みの ID キーを保持します。",
    "Current configuration: no ID key is saved. With E2EE enabled, keeping it uses legacy IDs tied to the E2EE passphrase.":
        "現在の設定: ID キーは保存されていません。E2EE が有効な場合、現在の設定を維持すると E2EE パスフレーズに紐づく旧形式の ID を使用します。",
    "Changing the E2EE passphrase changes IDs generated by the legacy configuration.":
        "旧形式の設定では、E2EE パスフレーズを変更すると生成される ID も変わります。",
    "This uses a saved key for new Chunk IDs and obfuscated Metadata document IDs, so changing the E2EE passphrase does not derive a new key automatically.":
        "新しいチャンク ID と難読化されたメタデータドキュメント ID に保存済みのキーを使います。そのため、E2EE パスフレーズを変更しても新しいキーは自動導出されません。",
    Configured: "設定済み",
    "The saved ID key is configured. Its source cannot be shown again.":
        "保存済みの ID キーが設定されています。キーの導出元を再表示することはできません。",
    "Leave this input empty to keep the saved ID key.":
        "保存済みの ID キーを維持するには、この欄を空のままにしてください。",
    "Generate a random ID key": "ランダムな ID キーを生成",
    "How to set the ID key": "ID キーの設定方法",
    "Derive from current E2EE passphrase": "現在の E2EE パスフレーズから導出",
    "Enter an ID source": "ID の導出元を入力",
    "Import an ID recovery code": "ID 復旧コードをインポート",
    "ID source": "ID の導出元",
    "ID recovery code": "ID 復旧コード",
    "Enter an ID recovery code": "ID 復旧コードを入力",
    "Choose a long, unpredictable source. It is used once and cannot be shown again after saving. A recovery code can be displayed on this device later. This input also accepts a tagged recovery code.":
        "長く推測されにくい導出元を指定してください。導出元は一度だけ使用され、保存後は再表示できません。復旧コードは後からこのデバイスで表示できます。この入力欄にはタグ付き復旧コードも指定できます。",
    "Paste a tagged recovery code from an existing device to restore the same ID key.":
        "既存のデバイスからタグ付き復旧コードを貼り付けると、同じ ID キーを復元できます。",
    "For recovery after losing every device, save the recovery code after setup or choose an ID source you can reproduce.":
        "すべてのデバイスを失った場合に備え、セットアップ後に復旧コードを保存するか、再現可能な ID の導出元を選んでください。",
    "Show current recovery code": "現在の復旧コードを表示",
    "Hide current recovery code": "現在の復旧コードを隠す",
    "Current ID recovery code": "現在の ID 復旧コード",
    "Copy recovery code": "復旧コードをコピー",
    "Recovery code copied.": "復旧コードをコピーしました。",
    "The displayed recovery code belongs to the current key. Reopen this dialogue after saving to copy the replacement key.":
        "表示中の復旧コードは現在のキーに対応しています。キーを置き換えた場合は、保存後にこのダイアログを開き直して新しい復旧コードをコピーしてください。",
    "The recovery code could not be copied. Select and copy the visible code instead.":
        "復旧コードをコピーできませんでした。表示されているコードを選択してコピーしてください。",
    "The ID key is derived from the current E2EE passphrase and saved separately. Changing that passphrase later does not change the saved ID key. To reduce the risk of guessing that passphrase from known IDs, use a separate, unpredictable ID source instead.":
        "ID キーは現在の E2EE パスフレーズから導出され、別に保存されます。後からパスフレーズを変更しても、保存済みの ID キーは変わりません。既知の ID からパスフレーズを推測されるリスクを下げるには、別の推測されにくい ID の導出元を使用してください。",
    "An ID source is required to enable this option.": "このオプションを有効にするには、ID の導出元が必要です。",
    "The ID source or recovery code is invalid. Check it and try again.":
        "ID の導出元または復旧コードが無効です。確認してもう一度お試しください。",
    "Read normal-file Metadata and current conflicts locally and in CouchDB, then compare content for suspect groups. Choose original names or pseudonyms before starting.":
        "ローカルと CouchDB の通常ファイルのメタデータおよび現在の競合を読み取り、問題が疑われる項目の内容を比較します。開始前に、元の名前を使うか仮名を使うか選択してください。",
    Inspect: "調査",
    "Inspect database integrity": "データベースの整合性を調査",
    "Inspection completed. Review the findings and coverage before sharing.":
        "調査が完了しました。共有する前に結果と調査範囲を確認してください。",
    "Inspection partially completed. Some information could not be checked; review the reported reasons.":
        "調査は一部のみ完了しました。確認できなかった情報があります。表示された理由を確認してください。",
    "Inspection failed. The report records the available evidence and reasons.":
        "調査に失敗しました。レポートには、取得できた証拠と失敗理由が記録されています。",
    "Inspection cancelled. The report contains only the evidence collected so far.":
        "調査をキャンセルしました。レポートには、ここまでに収集した証拠のみが含まれます。",
    "Report copied.": "レポートをコピーしました。",
    "Copy failed. Select the report text and copy it manually.":
        "コピーに失敗しました。レポートのテキストを選択して手動でコピーしてください。",
    "Download requested. You can also copy the report if downloads are unavailable on this device.":
        "ダウンロードを要求しました。このデバイスでダウンロードできない場合は、レポートをコピーすることもできます。",
    "Pseudonyms include a public salt, so guessed paths can be checked. Original names include private filenames. Reports omit file contents and credentials.":
        "仮名には公開ソルトが含まれるため、推測したパスと照合できます。元の名前を選ぶと、非公開のファイル名が含まれます。どちらのレポートにもファイルの内容や認証情報は含まれません。",
    "Read available local revisions and report their Chunk references. Settings are left unchanged.":
        "利用可能なローカルリビジョンを読み取り、参照するチャンクをレポートします。設定は変更されません。",
    "Inspect normal-file Metadata, current conflicts, and suspect content against the Vault. Remote inspection supports CouchDB. Older history is excluded; findings do not authorise deletion.":
        "通常ファイルのメタデータ、現在の競合、問題が疑われる内容を Vault と照合します。リモートの調査は CouchDB に対応しています。古い履歴は対象外です。調査結果を根拠に削除が実行されることはありません。",
    "Include remote database": "リモートデータベースを含める",
    "Names in this report": "レポート内の名前",
    "Pseudonyms (recommended)": "仮名（推奨）",
    "Original names": "元の名前",
    "Cancelling inspection…": "調査をキャンセルしています…",
    "Items inspected": "調査した項目数",
    "Cancel inspection": "調査をキャンセル",
    "This report uses temporary pseudonyms. Counts and relationships remain visible.":
        "このレポートでは一時的な仮名を使用します。件数や項目間の関係は表示されます。",
    "This report contains original paths and identifiers. Review them before sharing.":
        "このレポートには元のパスと識別子が含まれます。共有する前に内容を確認してください。",
    "Partial Usage results are available as JSON so their coverage and reasons stay with the rows.":
        "一部のみ取得できた使用状況の結果は JSON で出力できます。各行に調査範囲と理由が保持されます。",
    "Report format": "レポート形式",
    "Diagnostic report": "診断レポート",
    "Copy report": "レポートをコピー",
    "Save report": "レポートを保存",
    "The inspection could not finish. Close this dialogue and try again after database startup.":
        "調査を完了できませんでした。このダイアログを閉じ、データベースの起動後にもう一度お試しください。",
    "Resume scheduled fetch?": "予約済みの取得を再開しますか？",
    "Apply these saved choices to the current remote?\n\nCurrent remote: ${REMOTE}\n\n- ${STAGE1}\n- ${STAGE2}\n\nThe fetch flag may remain after an interruption or an incomplete cleanup. Continue only if this fetch is still intended.":
        "保存済みの選択肢を現在のリモートに適用しますか？\n\n現在のリモート: ${REMOTE}\n\n- ${STAGE1}\n- ${STAGE2}\n\n中断や不完全なクリーンアップの後に取得フラグが残っている可能性があります。この取得を実行する意図がある場合にのみ続行してください。",
    "Continue with these choices": "この選択肢で続行",
    "Choose again": "選び直す",
    "Saved fetch choices could not be read": "保存済みの取得設定を読み取れませんでした",
    "The fetch flag does not contain one supported selection. Choose new options and continue with the current remote?\n\nCurrent remote: ${REMOTE}\n\nThe flag contents will remain unchanged. The new choices apply only to this attempt; another restart will ask again. Completing or cancelling the fetch removes the flag.":
        "取得フラグに有効な選択肢が含まれていません。新しい選択肢を指定して、現在のリモートで続行しますか？\n\n現在のリモート: ${REMOTE}\n\nフラグの内容は変更されません。新しい選択肢は今回の試行にのみ適用され、再起動すると再度確認されます。取得を完了またはキャンセルすると、フラグは削除されます。",
    "Choose new options and continue": "新しい選択肢を指定して続行",
    "Batch database updates in LiveSync mode": "LiveSync モードでデータベース更新をバッチ処理",
    "Wait for a bounded local quiet period before processing file updates in LiveSync mode, reducing intermediate database updates while delaying their reflection to remote devices.":
        "LiveSync モードでは、ローカルでの更新が一定時間落ち着くまで待ってからファイル更新を処理します。これにより中間のデータベース更新を減らし、リモートデバイスへの反映を遅らせます。",
    Apply: "適用",
    Add: "追加",
    Revert: "元に戻す",
    "Vault history": "Vault 履歴",
    "From:": "開始:",
    "To:": "終了:",
    "Info:": "情報:",
    "To stop the countdown, tap anywhere on the dialogue":
        "カウントダウンを停止するには、ダイアログの任意の場所をタップしてください",
};

export const liveSyncProvisionalChineseMessages: Partial<Record<LiveSyncProvisionalMessageKey, string>> = {
    "Review files which could not be reflected": "审查未能写入库的文件",
    "Review files which could not be reflected into the Vault after synchronisation.": "审查同步后未能写入库的文件。",
    "Review files": "审查文件",
    Waiting: "等待中",
    "Needs review": "待审查",
    "Retry running": "正在重试",
    "The network was offline when the file content was needed.": "需要读取文件内容时，网络处于离线状态。",
    "A network error prevented the file content from being retrieved.": "网络错误导致无法获取文件内容。",
    "Required file content was not found on the server.": "在服务器上找不到所需的文件内容。",
    "The retrieved file content could not be validated.": "无法验证已获取的文件内容。",
    "The content request was cancelled.": "已取消内容请求。",
    "The file content could not be retrieved.": "无法获取文件内容。",
    "The server did not authorise the content request.": "服务器未授权此次内容请求。",
    "Connection settings or compatibility checks prevented the content request.":
        "连接设置或兼容性检查阻止了内容请求。",
    "The previous retry was interrupted. Review the file before retrying.": "上次重试被中断。请先审查文件，再重试。",
    "The pending recovery state could not be saved. The automatic retry was not started.":
        "无法保存待恢复状态，未启动自动重试。",
    "Reflection could not be confirmed after the retry.": "重试后无法确认文件是否已写入库。",
    "Reason unavailable": "原因未知",
    "Some files could not be reflected in the Vault. Review the affected files.":
        "部分文件未能写入库。请审查受影响的文件。",
    "There are no files waiting for reflection review.": "没有待审查的文件。",
    "Back to file list": "返回文件列表",
    "Retry this file": "重试此文件",
    "Choose a file to review. Each entry shows its state and reason.": "选择要审查的文件。每项均显示状态和原因。",
    "Review file": "审查文件",
    "The retry could not be started. Try again later.": "无法启动重试，请稍后再试。",
    "A local database operation failed while the file was being reflected.": "将文件写入库时，本地数据库操作失败。",
    "Required file content could not be retrieved from the remote while the file was being reflected.":
        "将文件写入库时，无法从远端获取所需的文件内容。",
    "The local database connection was unavailable when the file was being reflected.":
        "将文件写入库时，本地数据库连接不可用。",
    "Diagnostic summary": "诊断摘要",
    "Open log": "打开日志",
    "Detailed P2P diagnostics and Log Pane output are enabled": "已启用详细 P2P 诊断和日志面板输出",
    "Enable detailed P2P diagnostics and Log Pane output": "启用详细 P2P 诊断和日志面板输出",
    "Enable SyncGuard": "启用 SyncGuard",
    "Enable device-local SyncGuard protection during synchronisation.": "启用同步期间的本设备 SyncGuard 保护。",
    "Apply and restart": "应用并重启",
    "Could not save the Database suffix. Check the log for details, then try again.":
        "无法保存数据库后缀。请查看日志后重试。",
    "SyncGuard minimum files": "SyncGuard 最少文件数",
    "Minimum number of Vault files required for SyncGuard protection to apply.":
        "启用 SyncGuard 保护所需的最少库文件数。",
    "Skip stopped Journal and resume": "跳过卡住的日志包并继续",
    "Object Storage only. Confirm to skip the currently stopped Journal and resume replication. The confirmation names the exact Journal key and failure stage. Skipping may leave content or history missing; the next Journal failure still stops replication.":
        "仅适用于对象存储。确认后会跳过当前卡住的日志包，继续复制。确认窗口会显示确切的日志包键和失败阶段。跳过后可能缺少内容或历史记录。遇到下一次日志包故障时，复制仍会停止。",
    "Skip and resume": "跳过并继续",
    "No stopped Journal is available. Retry replication to identify the stopped Journal.":
        "没有可跳过的日志包。请重试复制以确定卡住的日志包。",
    "Skip stopped Journal '${KEY}' at failure stage '${STAGE}' and resume replication? This may leave content or history missing.":
        "要跳过在「${STAGE}」阶段失败的日志包「${KEY}」并继续复制吗？此操作可能导致内容或历史记录缺失。",
    "The active replicator changed. Retry replication to identify the stopped Journal.":
        "当前复制器已更换。请重试复制以确定卡住的日志包。",
    "Journal receipt did not complete after this action. Check the current failure before retrying.":
        "执行此操作后，日志包仍未接收完毕。重试前请检查当前的故障。",
    "File identity": "文件标识",
    "Version 0 preserves legacy path identity; version 1 uses Unicode NFC. Physical file names stay unchanged. Update every device and stop synchronisation, then Rebuild from a complete authoritative Vault and Fetch on the other devices. With P2P, Rebuild prepares only the source device's local database. Resolve colliding file names first.":
        "版本 0 保留旧的路径标识规则，版本 1 使用 Unicode NFC。实际文件名保持不变。请更新所有设备并停止同步，从拥有完整且可信文件的库执行重建，再在其他设备上执行拉取。使用 P2P 时，重建只会准备源设备的本地数据库。请先处理重名冲突。",
    "Synchronisation protection": "同步保护",
    "Synchronising your Vault": "正在同步你的库",
    "Receiving changes from the server…": "正在从服务器接收变更…",
    "Applying received changes to local notes…": "正在将收到的变更写入本地笔记…",
    "Synchronisation was interrupted. You can continue locally, but some notes may be out of date.":
        "同步已中断。你可以继续在本地使用，但部分笔记可能不是最新版本。",
    "At least ${COUNT} changed files received": "已收到至少 ${COUNT} 个文件的变更",
    "Continue without waiting": "跳过等待并继续",
    "Hidden File Sync is disabled on this device. Enable it in Sync Settings before using Automatic or initialising hidden files.":
        "本设备已禁用隐藏文件同步。使用「自动」模式或初始化隐藏文件前，请在同步设置中启用它。",
    "Hidden File Sync initialisation was not started.": "未启动隐藏文件同步的初始化。",
    "Some files in this Automatic item are excluded by Hidden File Sync's target or ignore patterns and will not be synchronised automatically.":
        "此「自动」项目中的部分文件被隐藏文件同步的目标或忽略规则排除，因此不会自动同步。",
    "(RegExp) Limit normal files to matching paths. Leave empty to allow all normal file paths. Hidden File Sync uses its own target patterns.":
        "（正则表达式）仅同步路径匹配的普通文件。留空则允许所有普通文件路径。隐藏文件同步使用独立的目标规则。",
    "(RegExp) Skip changes to matching normal and hidden files, locally and remotely.":
        "（正则表达式）跳过本地和远端上路径匹配的普通文件与隐藏文件的变更。",
    "Mute version notices": "静音版本提示",
    "Unmute version notices": "取消版本提示静音",
    "Forget device record…": "移除设备记录…",
    "Forget device record": "移除设备记录",
    "Version notice choices are saved only for this Vault on this device. Compatibility checks remain enabled.":
        "版本提示偏好仅保存在本设备的此库中。兼容性检查仍会运行。",
    "The notification preference could not be saved. Try again.": "无法保存通知偏好，请重试。",
    "Unknown platform": "未知平台",
    "This removes only this device's record from the remote.": "此操作只会移除此设备在远端的记录。",
    "This remote is unlocked. A device that returns can register again.": "此远端已解锁。设备重新连接时可以再次登记。",
    "This remote is locked. Use the existing recovery process for devices that need to join again.":
        "此远端已锁定。需要重新加入的设备须走现有的恢复流程。",
    "This remote is locked. If the device returns, use the existing recovery process to join it again.":
        "此远端已锁定。如设备重新连接，请按现有恢复流程重新加入。",
    "This remote does not support conditional updates, so the device record could not be removed.":
        "此远端不支持条件更新，因此无法移除设备记录。",
    "This remote does not currently have a record of joined devices.": "此远端目前没有已加入设备的记录。",
    "This list shows device information recorded by the remote. It does not show whether a device is online now.":
        "本列表显示远端记录的设备信息。设备当前是否在线无法从此列表判断。",
    "This device has been locked out. Use the existing recovery process to join again.":
        "此设备已被锁定，无法访问远端。请按现有恢复流程重新加入。",
    "This device": "本设备",
    "This remote has been cleaned. Use the existing recovery process to join devices again as needed.":
        "此远端已清理。如需重新加入设备，请按现有恢复流程操作。",
    "The device record was forgotten.": "已移除设备记录。",
    "The device record was already absent.": "该设备记录已不存在。",
    "The device list changed while you were trying to forget this device. Refresh the list before trying again.":
        "尝试移除该设备期间，设备列表发生了变更。请刷新列表后重试。",
    "The device information could not be loaded. Close this dialogue and open Joined devices again if the remote configuration has changed.":
        "无法加载设备信息。如果远端配置已变更，请关闭此窗口并重新打开「已加入的设备」。",
    "Review device records for the active CouchDB or Object Storage connection.":
        "查看当前 CouchDB 或对象存储连接所记录的设备。",
    Refresh: "刷新",
    "Plug-in version": "插件版本",
    Platform: "平台",
    "Older Self-hosted LiveSync versions detected: ${versions}.":
        "检测到较旧的 Self-hosted LiveSync 版本：${versions}。",
    "Newer Self-hosted LiveSync versions detected: ${versions}.":
        "检测到较新的 Self-hosted LiveSync 版本：${versions}。",
    "Reviewing and aligning Self-hosted LiveSync versions across devices is recommended.":
        "建议检查各设备的 Self-hosted LiveSync 版本并统一。",
    Open: "打开",
    "Not recorded": "未记录",
    "Not accepted": "未接受",
    "No joined devices are recorded on this remote.": "此远端没有已加入设备的记录。",
    "Locked out": "已被锁定，无法访问",
    "Loading joined devices…": "正在加载已加入的设备…",
    "Last recorded": "最后记录时间",
    "Joined devices could not be updated. Refresh the list and try again. If the remote configuration has changed, close this dialogue and open Joined devices again.":
        "无法更新已加入的设备。请刷新列表后重试。如果远端配置已变更，请关闭此窗口并重新打开。",
    "Joined devices are available after database startup with an active CouchDB or Object Storage connection.":
        "本地数据库启动后，且有活动的 CouchDB 或对象存储连接时，才能查看已加入的设备。",
    "Joined devices": "已加入的设备",
    "Review devices": "审查设备",
    "Synchronisation between different plug-in versions is generally safe unless the connection is explicitly blocked. However, it may be less efficient or use more storage, and P2P synchronisation may be unavailable.":
        "只要连接未被明确阻止，不同插件版本通常可以安全同步，但效率可能下降、存储用量可能增加，P2P 同步也可能不可用。",
    "Forgetting…": "正在移除…",
    "Forgetting the record does not delete Vault files or revoke credentials.": "移除记录不会删除库文件或撤销凭据。",
    "Forget this device record?": "要移除此设备的记录吗？",
    "Forget device": "移除设备",
    Close: "关闭",
    Cancel: "取消",
    "App version": "应用版本",
    Accepted: "已接受",
    "Preparing follow-up report…": "正在生成后续报告…",
    "Cancelling local search. Checked ${COUNT} entries.": "正在取消本地搜索。已检查 ${COUNT} 项。",
    "Search current Vault paths and current local Metadata only. Older history and remote-only files are not searched.":
        "仅搜索当前库路径和当前本地元数据。不会搜索较早的历史记录或仅存在于远端的文件。",
    "The lookup does not read file contents or contact a remote database. Follow-up reports include current conflicts and merge bases.":
        "查找过程不会读取文件内容，也不会访问远端数据库。后续报告包含当前冲突和合并基准。",
    "Local file diagnostic report": "本地文件诊断报告",
    "Checked ${COUNT} local entries.": "已检查 ${COUNT} 个本地条目。",
    "Enter a valid report path pseudonym.": "请输入有效的报告路径化名。",
    "Search cancelled. Matches found so far are shown.": "已取消搜索。当前显示已找到的匹配项。",
    "No matches were found in current Vault paths or current local Metadata. Older history and remote-only files are not searched.":
        "当前库路径和本地元数据中没有匹配项。未搜索较早的历史记录或仅存在于远端的文件。",
    "Found ${COUNT} local matches.": "找到 ${COUNT} 个本地匹配项。",
    "The local search could not finish.": "本地搜索未能完成。",
    "The file could not be opened.": "无法打开文件。",
    "The follow-up report could not be prepared.": "无法生成后续报告。",
    "Report path pseudonym": "报告中的路径化名",
    Source: "来源",
    Metadata: "元数据",
    Vault: "库",
    "Metadata document ID": "元数据文档 ID",
    "No current Metadata document": "当前没有元数据文档",
    "Current Vault file": "当前库文件",
    Present: "存在",
    Missing: "缺失",
    "Open file": "打开文件",
    "Prepare follow-up report": "生成后续报告",
    "This report uses pseudonyms. Review its coverage before sharing.": "此报告使用化名。分享前请检查报告覆盖的范围。",
    "Back to matches": "返回匹配项",
    "Reading revisions": "正在读取修订版本",
    "Calculating database usage": "正在计算数据库用量",
    "Discovering revisions": "正在查找修订版本",
    "Find a file from a report pseudonym": "按报告中的化名查找文件",
    "Find matching paths in this Vault and local Metadata, then prepare a follow-up report using the same pseudonyms.":
        "在此库和本地元数据中查找匹配的路径，然后使用相同的化名生成后续报告。",
    "Find file": "查找文件",
    "⚠️ Initialise or overwrite the remote": "⚠️ 初始化或覆盖远端",
    "🔗 Join this device": "🔗 加入此设备",
    "⚙️ Apply settings only (advanced)": "⚙️ 仅应用设置（高级）",
    "Configure TURN when a direct connection cannot be established or when you select TURN relay only.":
        "无法建立直连或选择了「仅使用 TURN 中继」时，请配置 TURN。",
    "TURN configuration": "TURN 配置",
    Manual: "手动",
    "Managed (Cloudflare)": "托管（Cloudflare）",
    "TURN Key ID": "TURN 密钥 ID",
    "TURN Key API Token": "TURN 密钥 API 令牌",
    "Unsupported TURN configuration": "不支持的 TURN 配置",
    "The API token is saved with this profile and included in Setup URI and QR code sharing. Temporary TURN credentials are kept in memory only.":
        "API 令牌会随此配置保存，并随 Setup URI 和二维码分享。临时 TURN 凭据仅保存在内存中。",
    "TURN relay only requires a TURN server or a configured credential source under Advanced Settings.":
        "仅使用 TURN 中继需要在「高级设置」中配置 TURN 服务器或凭据来源。",
    "TURN relay only requires TURN configuration. Connection path has been restored to Automatic.":
        "仅使用 TURN 中继需要先配置 TURN。连接路径已恢复为「自动」。",
    "Enter a TURN Key ID.": "请输入 TURN 密钥 ID。",
    "TURN Key ID contains unsupported characters.": "TURN 密钥 ID 含有不支持的字符。",
    "Enter a TURN Key API Token.": "请输入 TURN 密钥 API 令牌。",
    "TURN Key API Token must use Bearer token syntax.": "TURN 密钥 API 令牌必须符合 Bearer 令牌格式。",
    "The selected TURN configuration is not supported.": "不支持所选的 TURN 配置。",
    "Setup Complete: Preparing to Fetch from Another Device": "设置完成：准备从其他设备获取数据",
    "The P2P connection has been configured successfully. The initial synchronisation data must now be fetched from an online source device.":
        "P2P 连接已配置完成。接下来需要从一台在线的源设备获取初始同步数据。",
    "After restarting, select an online source device for the initial Fetch. The local LiveSync database on this device will be rebuilt from that source. Unsynchronised files in this Vault may conflict with the fetched data.":
        "重启后，请选择一台在线设备作为首次获取数据的来源。本设备的 LiveSync 本地数据库将根据源设备的数据重建。库中尚未同步的文件可能与获取的数据冲突。",
    "Restart this device, then choose the source device when P2P Rebuild opens.":
        "请重启本设备，待 P2P 重建窗口打开后选择源设备。",
    "Restart and Select Source Device": "重启并选择源设备",
    "P2P Status pane": "P2P 状态面板",
    "No central data-storage server is required, but a signalling relay is required for peer discovery. Both devices must be online at the same time. Vault data travels through the encrypted P2P connection, not through the signalling relay. Some features may be limited.":
        "无需中央存储服务器。两台设备必须同时在线，并通过信令中继发现彼此。库数据通过加密的 P2P 连接传输，不经过信令中继。部分功能可能受限。",
    "P2P requires no central data-storage server, but it still uses a signalling relay for peer discovery.":
        "P2P 无需中央存储服务器，但仍需通过信令中继发现其他设备。",
    "Signalling relay URLs": "信令中继地址",
    "Peer discovery uses Nostr-compatible signalling relays.": "设备通过兼容 Nostr 的信令中继发现彼此。",
    "Use the project's public signalling relay": "使用项目提供的公共信令中继",
    "The project's public signalling relay is a best-effort convenience operated by the project author. It does not store Vault contents, but signalling metadata may be visible to the relay. Availability and log retention are not guaranteed. You can replace it with your own Nostr-compatible relay.":
        "项目作者提供公共信令中继，方便设备建立连接。中继不存储库内容，但可能看到信令元数据。服务可用性和日志保留时间均无保证。你也可以改用自己的 Nostr 兼容中继。",
    "Learn more about P2P connections": "了解 P2P 连接",
    "Learn more about signalling and TURN": "了解信令和 TURN",
    "WebRTC encrypts data between your devices, including when it passes through TURN. The TURN provider cannot read the transferred data. It can see network addresses and traffic volume.":
        "WebRTC 会加密设备之间传输的数据，即使经过 TURN 中继也一样。TURN 服务提供方可以看到网络地址和流量大小，但无法读取传输的内容。",
    "Connection compatibility": "连接兼容性",
    "P2P message size": "P2P 消息大小",
    Standard: "标准",
    Reduced: "较小",
    Conservative: "保守",
    "Maximum compatibility": "最高兼容性",
    "Smaller messages can improve compatibility on paths which fragment or drop larger WebRTC messages. This setting limits outgoing P2P messages, so use a compatible profile on each sending device when required.":
        "在较大的 WebRTC 消息会被分片或丢弃的网络路径上，较小的消息可改善兼容性。此设置限制发出的 P2P 消息大小，请按需为每台发送设备选择兼容的配置。",
    "Connection path": "连接路径",
    "TURN relay only": "仅使用 TURN 中继",
    "TURN relay only is available when at least one valid TURN server URL is configured under Advanced Settings.":
        "在「高级设置」中配置至少一个有效的 TURN 服务器 URL 后，才能仅使用 TURN 中继。",
    "TURN relay only requires at least one valid TURN server URL. Connection path has been restored to Automatic.":
        "仅使用 TURN 中继需要至少一个有效的 TURN 服务器 URL。连接路径已恢复为「自动」。",
    "Announce changes": "通告变更",
    "Announce changes automatically after connecting": "连接后自动通告变更",
    "When enabled, this device notifies connected peers after a local change. The notification contains no Vault data; a peer which follows this device then fetches the change through the encrypted P2P connection.":
        "启用后，本设备会在本地发生变更时通知已连接的对等设备。通知不含库数据。关注本设备的对等设备随后会通过加密的 P2P 连接拉取变更。",
    "Stop announcing changes": "停止通告变更",
    "Start announcing changes": "开始通告变更",
    "Follow changes": "关注变更",
    "Stop following changes from this device": "取消关注此设备的变更",
    "Follow changes from this device": "关注此设备的变更",
    "Synchronise when this device connects": "在此设备连接时同步",
    "Follow whenever this device connects": "每当此设备连接时关注变更",
    "Include in the P2P synchronisation command": "纳入 P2P 同步命令",
    "More actions for ${DEVICE}": "${DEVICE} 的更多操作",
    "Use this device's settings": "使用本设备的设置",
    Retry: "重试",
    "No Synchronisation Settings Found": "未找到同步设置",
    "The selected remote has no saved synchronisation settings. This is normal for a new remote. Use this device's settings, or cancel if you expected existing settings.":
        "所选远端尚未保存同步设置。对于新建的远端，这是正常情况。你可以使用本设备的设置。如果你认为远端已有设置，请取消操作。",
    "Could Not Read Synchronisation Settings": "无法读取同步设置",
    "Could not read the remote's synchronisation settings. Check the connection and credentials, then retry.":
        "无法读取远端的同步设置。请检查连接和凭据，然后重试。",
    "Could not read the remote's synchronisation settings. Retry, or continue the overwrite with this device's settings. A working connection is still required.":
        "无法读取远端的同步设置。你可以重试，也可以继续使用本设备的设置覆盖远端设置。覆盖操作仍需能正常连接远端。",
    "Skips checking and applying synchronisation settings from the remote.": "跳过检查和应用远端同步设置的步骤。",
    "Change CouchDB server setting": "更改 CouchDB 服务器设置",
    "Change CouchDB server setting '${SETTING}' to '${VALUE}'?":
        "要将 CouchDB 服务器设置「${SETTING}」改为「${VALUE}」吗？",
    "This file has unresolved conflicts.": "此文件有尚未解决的冲突。",
    "This file has ${COUNT} unresolved versions. They will be reviewed one pair at a time.":
        "此文件有 ${COUNT} 个尚未解决的版本，将逐对审查。",
    "Sync now": "立即同步",
    "Apply pending changes now": "立即应用待处理变更",
    "Copy database information for the active file": "复制当前文件的数据库信息",
    "Copy database information for a file": "复制指定文件的数据库信息",
    "Copy revision, conflict, and local chunk availability information, including document and chunk identifiers but not file contents.":
        "复制修订、冲突和本地数据块可用性信息。包含文档及数据块标识符，省略文件内容。",
    "Choose file": "选择文件",
    "Choose a file to inspect": "选择要检查的文件",
    "Database information for ${FILE}": "${FILE} 的数据库信息",
    "All revisions and chunk availability below are a snapshot of this device's local database; the remote is not queried. Review the Vault-relative path, document identifier, content-derived chunk identifiers, and metadata before sharing this report. File contents are omitted.":
        "以下修订和数据块可用性是本设备本地数据库的快照。此操作不会查询远端。分享前请检查库内相对路径、文档标识符、根据内容生成的数据块标识符以及元数据。报告不含文件内容。",
    "📁 Vault: ${SIZE} B · ${TIME}": "📁 库：${SIZE} B · ${TIME}",
    "📁 Vault: missing": "📁 库：缺失",
    "🗄️ Local DB: missing": "🗄️ 本地数据库：缺失",
    "Vault and database revision": "库文件与数据库修订版本",
    "Vault file": "库文件",
    "Database revision": "数据库修订版本",
    "Vault file is newer": "库文件较新",
    "Database revision is newer": "数据库修订版本较新",
    "Within the two-second comparison window": "在两秒的比较窗口内",
    "Timestamp comparison unavailable": "无法比较时间戳",
    "${ROLE}: ${REVISION}": "${ROLE}：${REVISION}",
    "Winner revision": "优胜修订版本",
    "Conflict revision": "冲突修订版本",
    "Unknown revision": "未知修订版本",
    "🗑️ Logical deletion": "🗑️ 逻辑删除",
    "Readable on this device; recorded size ${RECORDED}, decoded size ${ACTUAL}":
        "本设备可读取。记录大小 ${RECORDED}，解码大小 ${ACTUAL}",
    "🧩 Missing chunks: ${COUNT}": "🧩 缺失数据块：${COUNT}",
    "📦 DB: recorded ${RECORDED} B · decoded ${DECODED} B · Δsize ${DIFFERENCE} B":
        "📦 数据库：记录 ${RECORDED} B · 解码 ${DECODED} B · 大小差 ${DIFFERENCE} B",
    "📦 DB: recorded ${RECORDED} B · decoded unavailable": "📦 数据库：记录 ${RECORDED} B · 解码大小未知",
    "📁 Vault: ${VAULT} B · Δsize vs DB ${DIFFERENCE} B": "📁 库：${VAULT} B · 与数据库的大小差 ${DIFFERENCE} B",
    "🕒 DB ${DATABASE_TIME} · Vault ${VAULT_TIME} · Δtime ${DIFFERENCE} ms (${RELATION})":
        "🕒 数据库 ${DATABASE_TIME} · 库 ${VAULT_TIME} · 时间差 ${DIFFERENCE} ms（${RELATION}）",
    "✅ Matches Vault": "✅ 与库文件一致",
    "⚠️ Differs from Vault": "⚠️ 与库文件不同",
    "✅ Vault matches winner": "✅ 库文件与优胜修订版本一致",
    "⚠️ Conflicts: ${COUNT}": "⚠️ 冲突：${COUNT}",
    "Compare with Vault": "与库文件比较",
    "Apply this revision to Vault": "将此修订应用到库",
    "Apply database revision ${REVISION} to ${FILE}? The current Vault file will be overwritten.":
        "要将数据库修订 ${REVISION} 应用到 ${FILE} 吗？当前库文件会被覆盖。",
    "Apply database revision to Vault": "将数据库修订应用到库",
    "Mark this revision as the Vault version": "将此修订标记为库文件版本",
    "Store Vault file as a child of this revision": "将库文件保存为此修订的子版本",
    "Correct recorded file size": "更正记录的文件大小",
    "Apply logical deletion to Vault": "将逻辑删除应用到库",
    "Apply logical deletion ${REVISION} to ${FILE}? The current Vault file will be removed.":
        "要将逻辑删除修订 ${REVISION} 应用到 ${FILE} 吗？当前库文件将被移除。",
    "Retry reading revision": "重新读取修订版本",
    "Discard this branch": "丢弃此分支",
    "Discard branch": "丢弃分支",
    "Discard database branch ${REVISION} of ${FILE}? This creates a logical deletion for that exact live branch. The current Vault file will not be changed.":
        "要丢弃 ${FILE} 的数据库分支 ${REVISION} 吗？此操作会为该确切的现存分支创建逻辑删除记录。当前库文件保持不变。",
    "Discard unreadable revision": "丢弃无法读取的修订",
    "Discard database revision ${REVISION} of ${FILE}? This creates a logical deletion for that exact live revision. Missing content cannot be recovered by this action.":
        "要丢弃 ${FILE} 的数据库修订 ${REVISION} 吗？此操作会为该确切的现存修订创建逻辑删除记录，无法由此恢复缺失的内容。",
    "Revision metadata is unavailable on this device": "本设备上的修订元数据不可用",
    "Shared ancestor ${REVISION} is not readable on this device. Automatic three-way merging may be unavailable, but the live revisions remain available for explicit review.":
        "本设备无法读取共同祖先 ${REVISION}。自动三方合并可能不可用，但仍可手动审查现存的修订。",
    "No shared ancestor is available for this conflict. The live revisions remain available for explicit review.":
        "此冲突没有可用的共同祖先。仍可手动审查现存的修订。",
    "More actions for revision ${REVISION}": "修订 ${REVISION} 的更多操作",
    "More actions for ${FILE}": "${FILE} 的更多操作",
    "Show revision history": "显示修订历史",
    "Store Vault file as a new local database document": "将库文件保存为新的本地数据库文档",
    "Copy database information": "复制数据库信息",
    "Recreate chunks for current Vault files": "为当前库文件重新创建数据块",
    "Recreate chunks from the files currently present in this Vault. This cannot reconstruct unavailable historical or conflict content.":
        "根据当前库中存在的文件重新创建数据块。无法重建已不可用的历史内容或冲突内容。",
    "Recreate current chunks": "重新创建当前数据块",
    "Resolve every conflict by modification time? This logically deletes every version except the newest one and cannot recover content which is already unavailable.":
        "要按修改时间解决所有冲突吗？这会逻辑删除除最新版本以外的所有版本，且无法恢复已不可用的内容。",
    "Resolve all conflicts by the newest version": "保留最新版本以解决所有冲突",
    "Inspect conflicts and file/database differences": "检查冲突及文件与数据库的差异",
    "Scan Vault files and local-database Metadata for conflicts, missing chunks, identity mismatches, and differences. Each result provides actions for one exact entry or revision.":
        "扫描库文件和本地数据库的元数据，查找冲突、缺失的数据块、标识不匹配及其他差异。每项结果提供仅针对该条目或修订版本的操作。",
    "Begin inspection": "开始检查",
    "Metadata entry requires review and was left unchanged": "此元数据条目需要审查，已保留原样",
    "The stored document ID does not match the ID derived from its recorded path.":
        "已保存的文档 ID 与根据其记录路径推导的 ID 不匹配。",
    "The stored document ID and recorded path are handled by different synchronisation features.":
        "已保存的文档 ID 和记录路径由不同的同步功能处理。",
    "Stored document ID: ${ID}": "已保存的文档 ID：${ID}",
    "Expected document ID: ${ID}": "预期的文档 ID：${ID}",
    "Source revision: ${REVISION}": "源修订版本：${REVISION}",
    "One-step repair is unavailable because this entry is ambiguous, no longer current, or unsafe to change.":
        "此条目存在歧义、已过时或无法安全更改，不能一键修复。",
    "An exact target is already present; repair can remove the obsolete ID.":
        "完全匹配的目标已存在。修复可以移除旧 ID。",
    "Repair is available for this entry.": "此条目可以修复。",
    "Repair this Metadata document ID": "修复此元数据文档 ID",
    "Repair Metadata ID": "修复元数据 ID",
    "Keep unchanged": "保持原样",
    "Repair Metadata document ID": "修复元数据文档 ID",
    "This moves one local Metadata entry to the ID derived from its recorded path.\n\n**File:** `${FILE}`  \n**Source:** `${SOURCE}@${REVISION}`  \n**Target:** `${TARGET}`\n\nThe target is verified before the source is removed. Its CouchDB revision ancestry cannot be preserved.\n\n> [!warning] Before repairing\n> - Back up this device.\n> - If file-name case or path obfuscation was intentionally changed for the whole database, use Rebuild instead.\n> - If other devices share this database, pause them, allow this device to upload the repair, then resume them one at a time.":
        "此操作会将一个本地元数据条目移至根据其记录路径推导的 ID。\n\n**文件：** `${FILE}`  \n**源：** `${SOURCE}@${REVISION}`  \n**目标：** `${TARGET}`\n\n验证目标后才会移除源文档。此操作无法保留 CouchDB 修订祖先关系。\n\n> [!warning] 修复前\n> - 请备份此设备。\n> - 若整个数据库有意变更了文件名大小写规则或路径混淆设置，请执行重建。\n> - 若有其他设备共享此数据库，请先暂停这些设备，让本设备上传修复结果，再逐台恢复同步。",
    "Metadata document ID repair and the ordinary Vault scan completed. Run this inspection again after synchronisation.":
        "元数据文档 ID 修复和常规库扫描均已完成。请在同步后重新检查。",
    "Metadata document ID repair completed, but the ordinary Vault scan did not run. Keep synchronisation paused, resolve the scan condition, then run 'Scan storage and database again'.":
        "已修复元数据文档 ID，但常规库扫描未运行。请保持同步暂停，处理阻止扫描的问题，再运行「重新扫描存储与数据库」。",
    "The inspected state changed. No repair was performed; run inspection again.":
        "受检状态已变更，未执行修复。请重新检查。",
    "Repair stopped after creating the target. The source was retained. Run inspection again before retrying.":
        "修复在创建目标后停止，已保留源文档。请重新检查后再试。",
    "Repair failed before the source was removed. Run inspection again before retrying.":
        "修复在移除源文档前失败。请重新检查后再试。",
    "Connection settings": "连接设置",
    "Saved connections": "已保存的连接",
    "ID generation": "ID 生成方式",
    "Accept unencrypted content": "接受未加密的内容",
    "Enabled. Third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext; content sent by this plug-in remains encrypted.":
        "已启用。第三方工具无需端到端加密口令即可添加内容。任何拥有数据库写入权限的人都可以写入明文。本插件发送的内容仍会加密。",
    "With this option enabled, third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext. This affects received content only; content sent by this plug-in remains encrypted.":
        "启用后，第三方工具无需端到端加密口令即可添加内容。任何拥有数据库写入权限的人都可以写入明文。此设置仅影响接收的内容，本插件发送的内容仍会加密。",
    "Accepting unencrypted content will be enabled. Third-party tools can add content without the E2EE passphrase. Anyone with database write access can inject plaintext. This affects received content only; content sent by this plug-in remains encrypted.":
        "即将启用“接受未加密的内容”。第三方工具无需端到端加密口令即可添加内容。任何拥有数据库写入权限的人都可以写入明文。此设置仅影响接收的内容，本插件发送的内容仍会加密。",
    "Keep current configuration": "保留当前配置",
    "Set an ID key": "设置 ID 密钥",
    "Current configuration: a saved ID key is used.": "当前配置：使用已保存的 ID 密钥。",
    "Current configuration: the saved ID key is retained while E2EE is off.":
        "当前配置：端到端加密已关闭，已保存的 ID 密钥仍会保留。",
    "Current configuration: no ID key is saved. With E2EE enabled, keeping it uses legacy IDs tied to the E2EE passphrase.":
        "当前配置：尚未保存 ID 密钥。启用端到端加密后，保留此配置将继续使用根据加密口令生成的旧版 ID。",
    "Changing the E2EE passphrase changes IDs generated by the legacy configuration.":
        "在旧版配置下，更改端到端加密口令会改变生成的 ID。",
    "This uses a saved key for new Chunk IDs and obfuscated Metadata document IDs, so changing the E2EE passphrase does not derive a new key automatically.":
        "新数据块的 ID 和经过混淆的元数据文档 ID 都使用已保存的密钥生成。更改端到端加密口令不会自动派生新密钥。",
    Configured: "已配置",
    "The saved ID key is configured. Its source cannot be shown again.":
        "已配置 ID 密钥。无法再次显示生成此密钥的原始输入。",
    "Leave this input empty to keep the saved ID key.": "留空可保留已保存的 ID 密钥。",
    "Generate a random ID key": "生成随机 ID 密钥",
    "How to set the ID key": "选择 ID 密钥的设置方式",
    "Derive from current E2EE passphrase": "从当前端到端加密口令派生",
    "Enter an ID source": "输入 ID 密钥的源文本",
    "Import an ID recovery code": "导入 ID 恢复码",
    "ID source": "ID 密钥的源文本",
    "ID recovery code": "ID 恢复码",
    "Enter an ID recovery code": "输入 ID 恢复码",
    "Choose a long, unpredictable source. It is used once and cannot be shown again after saving. A recovery code can be displayed on this device later. This input also accepts a tagged recovery code.":
        "请输入一段足够长且难以猜测的源文本。它只用于生成密钥，保存后无法再次查看。之后可在此设备上查看恢复码。此处也接受带标记的恢复码。",
    "Paste a tagged recovery code from an existing device to restore the same ID key.":
        "粘贴已有设备上带标记的恢复码，即可恢复同一把 ID 密钥。",
    "For recovery after losing every device, save the recovery code after setup or choose an ID source you can reproduce.":
        "为防止所有设备丢失后无法恢复密钥，请在设置完成后保存恢复码，或选择你能够准确重现的源文本。",
    "Show current recovery code": "显示当前恢复码",
    "Hide current recovery code": "隐藏当前恢复码",
    "Current ID recovery code": "当前 ID 恢复码",
    "Copy recovery code": "复制恢复码",
    "Recovery code copied.": "已复制恢复码。",
    "The displayed recovery code belongs to the current key. Reopen this dialogue after saving to copy the replacement key.":
        "当前显示的是原密钥的恢复码。保存后请重新打开此对话框，复制新密钥的恢复码。",
    "The recovery code could not be copied. Select and copy the visible code instead.":
        "无法复制恢复码。请选中显示的恢复码并手动复制。",
    "The ID key is derived from the current E2EE passphrase and saved separately. Changing that passphrase later does not change the saved ID key. To reduce the risk of guessing that passphrase from known IDs, use a separate, unpredictable ID source instead.":
        "ID 密钥从当前端到端加密口令派生，并单独保存。之后更改口令不会改变已保存的 ID 密钥。为降低他人通过已知 ID 猜出口令的风险，请使用独立且难以猜测的源文本。",
    "An ID source is required to enable this option.": "请先输入生成 ID 密钥所需的源文本，再启用此选项。",
    "The ID source or recovery code is invalid. Check it and try again.": "ID 密钥的源文本或恢复码无效。请检查后重试。",
    "Read normal-file Metadata and current conflicts locally and in CouchDB, then compare content for suspect groups. Choose original names or pseudonyms before starting.":
        "读取本地和 CouchDB 中的普通文件元数据及当前冲突，随后对照可疑组的内容。开始前请选择使用原名或化名。",
    Inspect: "检查",
    "Return to setup on the next start? Your saved connection details and local database will be kept.":
        "要在下次启动时返回设置向导吗？已保存的连接详情和本地数据库将保留。",
    "Unsaved changes to settings will be discarded.": "未保存的设置变更将被丢弃。",
    "Your Vault files and the remote database will be kept. Obsidian will restart after the reset.":
        "库文件和远端数据库将保留。重置后 Obsidian 会重启。",
    "The new settings could not be saved. The local database was left intact. Synchronisation is paused.":
        "无法保存新设置。本地数据库保持原样，同步已暂停。",
    "Settings have been reset, but the local database may still contain data. Obsidian will restart when you close this message.":
        "已重置设置，但本地数据库中可能仍有数据。关闭此消息后，Obsidian 将重启。",
    "Both reset actions require an open local database.": "两项重置操作都需要打开本地数据库。",
    "This leaves your Vault files and settings in place. If you see a database mismatch warning after restarting Obsidian, synchronisation stays paused.":
        "此操作会保留库文件和设置。如果重启 Obsidian 后出现数据库不匹配警告，同步会保持暂停。",
    "The local database reset did not complete.": "本地数据库重置未完成。",
    "The local database must be open to inspect its integrity or usage. The log and Report are available while it is closed.":
        "需要打开本地数据库才能检查完整性或用量。关闭数据库期间，日志和报告仍可使用。",
    "Inspect database integrity": "检查数据库完整性",
    "Inspection completed. Review the findings and coverage before sharing.":
        "检查已完成。分享前请核对结果和覆盖范围。",
    "Inspection partially completed. Some information could not be checked; review the reported reasons.":
        "部分检查已完成。某些信息无法核对，请查看报告中的原因。",
    "Inspection failed. The report records the available evidence and reasons.":
        "检查失败。报告记录了可用的证据和失败原因。",
    "Inspection cancelled. The report contains only the evidence collected so far.":
        "已取消检查。报告只包含目前为止收集的证据。",
    "Report copied.": "已复制报告。",
    "Copy failed. Select the report text and copy it manually.": "复制失败。请选中报告文本并手动复制。",
    "Download requested. You can also copy the report if downloads are unavailable on this device.":
        "已请求下载。如果设备不支持下载，也可复制报告。",
    "Pseudonyms include a public salt, so guessed paths can be checked. Original names include private filenames. Reports omit file contents and credentials.":
        "化名包含公开的盐值，因此他人可验证猜测的路径。原名包含私密文件名。报告省略文件内容和凭据。",
    "Read available local revisions and report their Chunk references. Settings are left unchanged.":
        "读取可用的本地修订版本并报告它们引用的数据块。设置保持原样。",
    "Inspect normal-file Metadata, current conflicts, and suspect content against the Vault. Remote inspection supports CouchDB. Older history is excluded; findings do not authorise deletion.":
        "对照库检查普通文件的元数据、当前冲突和可疑内容。远端检查支持 CouchDB。检查不包括较早的历史记录，检查结果也不构成删除依据。",
    "Include remote database": "包括远端数据库",
    "Names in this report": "报告中使用的名称",
    "Pseudonyms (recommended)": "化名（推荐）",
    "Original names": "原名",
    "Cancelling inspection…": "正在取消检查…",
    "Items inspected": "已检查项目数",
    "Cancel inspection": "取消检查",
    "This report uses temporary pseudonyms. Counts and relationships remain visible.":
        "此报告使用临时化名。数量和相互关系仍然可见。",
    "This report contains original paths and identifiers. Review them before sharing.":
        "此报告包含原始路径和标识符。分享前请检查。",
    "Partial Usage results are available as JSON so their coverage and reasons stay with the rows.":
        "部分完成的用量检查可导出为 JSON，以便每行保留检查范围及原因。",
    "Report format": "报告格式",
    "Diagnostic report": "诊断报告",
    "Copy report": "复制报告",
    "Save report": "保存报告",
    "The inspection could not finish. Close this dialogue and try again after database startup.":
        "未能完成检查。请关闭此窗口，待数据库启动后重试。",
    "Resume scheduled fetch?": "要继续已安排的拉取吗？",
    "Apply these saved choices to the current remote?\n\nCurrent remote: ${REMOTE}\n\n- ${STAGE1}\n- ${STAGE2}\n\nThe fetch flag may remain after an interruption or an incomplete cleanup. Continue only if this fetch is still intended.":
        "要将这些保存的选项应用于当前远端吗？\n\n当前远端：${REMOTE}\n\n- ${STAGE1}\n- ${STAGE2}\n\n拉取中断或清理未完成时，拉取标记可能会保留。仅在仍打算执行此次拉取时继续。",
    "Continue with these choices": "按这些选项继续",
    "Choose again": "重新选择",
    "Saved fetch choices could not be read": "无法读取已保存的拉取选项",
    "The fetch flag does not contain one supported selection. Choose new options and continue with the current remote?\n\nCurrent remote: ${REMOTE}\n\nThe flag contents will remain unchanged. The new choices apply only to this attempt; another restart will ask again. Completing or cancelling the fetch removes the flag.":
        "拉取标记中没有可用的选项。要为当前远端选择新的选项并继续吗？\n\n当前远端：${REMOTE}\n\n标记内容保持不变。新选项仅对此次尝试有效，再次重启时仍会询问。完成或取消拉取会移除此标记。",
    "Choose new options and continue": "选择新的选项并继续",
    "Batch database updates in LiveSync mode": "在 LiveSync 模式下批量更新数据库",
    "Wait for a bounded local quiet period before processing file updates in LiveSync mode, reducing intermediate database updates while delaying their reflection to remote devices.":
        "在 LiveSync 模式下，先等待本地文件变更暂歇，再处理文件更新，等待时间设有上限。这样可减少中间数据库更新，但会延后这些变更写入远端设备。",
    Apply: "应用",
    Add: "添加",
    Revert: "还原",
    "Vault history": "库历史",
    "From:": "从：",
    "To:": "到：",
    "Info:": "信息：",
    "To stop the countdown, tap anywhere on the dialogue": "点击窗口中的任意位置可停止倒计时",
    "Local database access could not be restored. Please restart Obsidian to check the database again.":
        "无法恢复对本地数据库的访问。请重启 Obsidian 后再次检查数据库。",
    "Could not save the suspension settings. Staying paused for this session.":
        "无法保存暂停设置。本次会话将保持暂停。",
    "The saved local database identity is malformed. Staying paused.": "已保存的本地数据库标识格式有误。继续保持暂停。",
    "Could not remove the previous Fast Fetch checkpoint. Staying paused.":
        "无法移除上次快速拉取的检查点。继续保持暂停。",
    "Could not save the local database identity. Staying paused.": "无法保存本地数据库标识。继续保持暂停。",
    "We could not confirm that this is the correct local database for this Vault.":
        "无法确认这是该库对应的本地数据库。",
    "Please also refer to the troubleshooting guide in the Self-hosted LiveSync repository.":
        "另请参阅 Self-hosted LiveSync 仓库中的故障排除指南。",
    "If the problem persists, stay paused and search for **Generate full report** in the command palette to check the detailed log.":
        "如果问题仍然存在，请保持暂停，并在命令面板中搜索 **生成完整报告** 以查看详细日志。",
    "Local database mismatch detected": "检测到本地数据库不匹配",
    "Could not verify the local database": "无法验证本地数据库",
    "Could not start the local database": "无法启动本地数据库",
    "Close and stay paused": "关闭并保持暂停",
    "Restart Obsidian": "重启 Obsidian",
    "Use this local database": "使用此本地数据库",
    "The local database does not match the saved record for this Vault.": "本地数据库与此库的保存记录不匹配。",
    "We could not find a record of which local database this Vault used before.":
        "未找到此库先前所用本地数据库的记录。",
    "Using this database could apply changes to the wrong version of a note.":
        "使用此数据库可能会把变更应用到错误的笔记版本。",
    "We recommend restarting Obsidian to check the database again.": "建议重启 Obsidian 后再次检查数据库。",
    "Self-hosted LiveSync pauses file updates and synchronisation if the local database cannot be verified.":
        "如果无法验证本地数据库，Self-hosted LiveSync 会暂停文件更新和同步。",
    "We recommend restarting Obsidian to try again.": "建议重启 Obsidian 后重试。",
    "To see the detailed log, close this dialogue and search for **Generate full report** in the command palette.":
        "要查看详细日志，请关闭此窗口并在命令面板中搜索 **生成完整报告**。",
    "Deliberately copying, editing, or restoring this plug-in's `data.json` can leave a record for a different database. If you know this is the database you intend to keep, back up the Vault, then select **${action}**. This records this database for future checks and restarts Obsidian. After restarting, you may be asked whether to resume file monitoring and apply database changes to your Vault. Resuming these operations requires another restart.":
        "手动复制、编辑或恢复此插件的 `data.json` 可能会留下其他数据库的记录。若你确认要保留此数据库，请先备份库，再选择 **${action}**。这样会记录此数据库供后续核对，并重启 Obsidian。重启后，系统可能会询问是否恢复文件监视，以及是否将数据库变更应用到库。恢复这些操作需要再重启一次。",
    "The local database does not match the saved record for this Vault (${comparison}). Staying paused.":
        "本地数据库与此库的保存记录不匹配（${comparison}）。继续保持暂停。",
};
