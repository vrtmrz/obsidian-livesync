/**
 * Icons shown in the synchronisation status display (status bar and editor
 * status line), so the projected string and the individual parts agree.
 */

/** Configured LiveSync mode (continuous synchronisation). */
export const SYNC_MODE_LIVESYNC_ICON = "🔗";
/** Configured periodic synchronisation. */
export const SYNC_MODE_PERIODIC_ICON = "⏰";
/** At least one configured event trigger is enabled. */
export const SYNC_MODE_ON_EVENTS_ICON = "✨";
/** Manual synchronisation only; every automatic trigger is disabled. */
export const SYNC_MODE_MANUAL_ONLY_ICON = "🛎";

/** A finite remote operation is in progress. */
export const REMOTE_OPERATION_ACTIVITY_ICON = "📲";
/** Approximate physical remote requests currently in progress. */
export const REMOTE_REQUEST_ACTIVITY_ICON = "🌐";

/** Database document revisions sent by this device. */
export const SENT_ARROW_ICON = "↑";
/** Database document revisions received by this device. */
export const RECEIVED_ARROW_ICON = "↓";

/** The replication session is closed. */
export const REPLICATION_STATUS_CLOSED_ICON = "⏹";
/** Before the first connection and between completed replication runs. */
export const REPLICATION_STATUS_IDLE_ICON = "⚓";
/** Synchronisation is starting. */
export const REPLICATION_STATUS_STARTED_ICON = "⛵";
/** Waiting for changes, or an idle P2P peer. */
export const REPLICATION_STATUS_PAUSED_ICON = "💤";
/** Synchronisation is in progress, or an active P2P transfer. */
export const REPLICATION_STATUS_CONNECTED_ICON = "⚡";
/** Object Storage journal packages are being sent. */
export const REPLICATION_STATUS_JOURNAL_SEND_ICON = `📦${SENT_ARROW_ICON}`;
/** Object Storage journal packages are being received. */
export const REPLICATION_STATUS_JOURNAL_RECEIVE_ICON = `📦${RECEIVED_ARROW_ICON}`;
/** An error occurred. */
export const REPLICATION_STATUS_ERRORED_ICON = "⚠";
/** An unrecognised replication status. */
export const REPLICATION_STATUS_UNKNOWN_ICON = "?";

/** Comparing CouchDB change history, including entries already held locally. */
export const STATUS_FAST_FORWARD_ICON = "⏩";

/** Unprocessed transferred items awaiting reflection. */
export const QUEUE_REPLICATION_ICON = "📥";
/** Working database operation. */
export const QUEUE_DATABASE_ICON = "📄";
/** Working write-storage processes. */
export const QUEUE_STORAGE_ICON = "💾";
/** Pending initial on-demand chunk requests. */
export const QUEUE_CHUNK_INITIAL_ICON = "🛄";
/** Pending chunk retries, including retry delays. */
export const QUEUE_CHUNK_RETRYING_ICON = "🔁";
/** Working customisation items (configuration, snippets, and plug-ins). */
export const QUEUE_PLUGIN_SCAN_ICON = "🔌";
/** Working or pending storage processes for hidden files. */
export const QUEUE_HIDDEN_FILES_ICON = "⚙️";
/** Conflict-processing queue items. */
export const QUEUE_CONFLICT_PROCESSING_ICON = "🔩";

/** Working file-processing items. */
export const FILE_PROCESSING_ICON = "⏳";
/** Pending file-processing items. */
export const FILE_PENDING_ICON = "🛫";
/** Batched file-processing items waiting out their delay. */
export const FILE_BATCHED_ICON = "📬";

/** The active file is excluded from synchronisation. */
export const FILE_EXCLUDED_ICON = "📄⛔";
/** The active file carries a compatibility warning alone. */
export const FILE_COMPATIBILITY_WARNING_ICON = "📄⚠️";

/** Network errors are summarised as an icon instead of log lines. */
export const NETWORK_ERROR_ICON = "🔗❌";
/** Prefix for message-area lines in the editor status display. */
export const MESSAGE_WARNING_ICON = "⚠️";

/** Outgoing changes have not been verified against the destination yet. */
export const OUTGOING_UNVERIFIED_ICON = "🛏️";
/** Outgoing changes are recorded locally and awaiting confirmation. */
export const OUTGOING_PENDING_ICON = "📤";
/** Outgoing changes are confirmed as sent. */
export const OUTGOING_CONFIRMED_ICON = "☕";
/** The outgoing check cannot establish whether all changes were sent. */
export const OUTGOING_UNKNOWN_ICON = "💭";
/** Unresolved conflicts await review. */
export const CONFLICT_PRESENT_ICON = "🪢";
export const FILE_PLATFORM_WINDOWS_ICON = "🪟";
export const FILE_PLATFORM_DARWIN_ICON = "🍎";
export const FILE_PLATFORM_ANDROID_ICON = "🤖";
