import type { ObsidianLiveSyncSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type {
    CouchDBGcManagement,
    CouchDBGcRejoinDeviceRequest,
    CouchDBGcRemoveDeviceRequest,
} from "@vrtmrz/livesync-commonlib/replication";

type MembershipReplicator = Pick<
    CouchDBGcManagement,
    "getCouchDBGcMembership" | "removeCouchDBGcDevice" | "rejoinCouchDBGcDevice"
>;

/** Management operations available to Device Review, including while ordinary transfer is closed. */
export function createDeviceMembershipManagement(
    withReplicator: <T>(
        settings: ObsidianLiveSyncSettings,
        use: (replicator: MembershipReplicator) => Promise<T>
    ) => Promise<T>,
    publishForReadmission: CouchDBGcRejoinDeviceRequest["publishForReadmission"]
) {
    return {
        read(settings: ObsidianLiveSyncSettings, signal: AbortSignal) {
            return withReplicator(settings, (replicator) => replicator.getCouchDBGcMembership(settings, signal));
        },
        remove(settings: ObsidianLiveSyncSettings, request: CouchDBGcRemoveDeviceRequest) {
            return withReplicator(settings, (replicator) => replicator.removeCouchDBGcDevice(settings, request));
        },
        rejoin(settings: ObsidianLiveSyncSettings, request: Omit<CouchDBGcRejoinDeviceRequest, "publishForReadmission">) {
            return withReplicator(settings, (replicator) =>
                replicator.rejoinCouchDBGcDevice(settings, { ...request, publishForReadmission })
            );
        },
    };
}

export type DeviceMembershipManagement = ReturnType<typeof createDeviceMembershipManagement>;
