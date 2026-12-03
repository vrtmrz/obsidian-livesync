import type { DeviceSyncSummarySession } from "@vrtmrz/livesync-commonlib/replication";

export function deviceScopeKey(
    databaseId: string,
    { remoteId, deviceId }: Pick<DeviceSyncSummarySession, "remoteId" | "deviceId">
) {
    return JSON.stringify([databaseId, remoteId, deviceId]);
}
