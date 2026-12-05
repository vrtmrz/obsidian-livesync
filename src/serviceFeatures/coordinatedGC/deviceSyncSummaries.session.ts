import { REMOTE_RESOURCE_KINDS, type DeviceSyncSummarySession } from "@vrtmrz/livesync-commonlib/replication";
import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity";
import { withOwnedRemoteResource } from "@/common/core/replication/ownedRemoteResource";

/** Capture the local and remote configuration for each bounded summary exchange. */
export function createDeviceSummarySessionFactory(
    settings: () => RemoteDBSettings,
    replicator: Pick<IReplicatorService, "createRemoteResource">
) {
    return (checkCurrent: () => void) => {
        const snapshot = { ...settings() };
        const identity = getCouchDBReplicatorConfigurationIdentity(snapshot);
        function check() {
            checkCurrent();
            if (getCouchDBReplicatorConfigurationIdentity(settings()) !== identity) {
                throw new Error("Device Sync Summary exchange retired");
            }
        }
        async function withSession<T>(use: (remote: DeviceSyncSummarySession) => Promise<T>): Promise<T | undefined> {
            check();
            const resource = await replicator.createRemoteResource(
                REMOTE_RESOURCE_KINDS.DEVICE_SYNC_SUMMARIES,
                snapshot
            );
            if (!resource) {
                return;
            }
            return await withOwnedRemoteResource(resource, (owned) => {
                check();
                return owned.withSession((remote) => {
                    check();
                    return use(remote);
                });
            });
        }
        return { check, withSession };
    };
}

export type CaptureDeviceSummarySession = ReturnType<typeof createDeviceSummarySessionFactory>;
export type CapturedDeviceSummarySession = ReturnType<CaptureDeviceSummarySession>;
