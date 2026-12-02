import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";

/**
 * Whether continuous replication already carries local changes, so that an event
 * trigger must not request a one-shot which the replicator would refuse.
 * Ownership, rather than `liveSync` alone, keeps the one-shot for P2P and for the
 * CLI daemon with an interval, where continuous replication is not started.
 */
export function isEventReplicationCoveredByContinuous(
    settings: Pick<ObsidianLiveSyncSettings, "liveSync">,
    continuousOwnsSynchronisation: boolean
): boolean {
    return settings.liveSync === true && continuousOwnsSynchronisation;
}
