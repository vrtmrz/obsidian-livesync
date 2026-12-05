import type { DeviceSyncSummaryResource, RemoteResourceFactoryMap } from "@vrtmrz/livesync-commonlib/replication";
import {
    LiveSyncCouchDBReplicator,
    type LiveSyncCouchDBReplicatorEnv,
} from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import { createReplicatorDisposer, snapshotRemoteSettings } from "./shared";

export function createCouchDBDeviceSyncSummaryResourceFactory(
    host: LiveSyncCouchDBReplicatorEnv
): RemoteResourceFactoryMap["device-sync-summaries"] {
    return (setting) => {
        const snapshot = snapshotRemoteSettings(setting);
        const replicator = new LiveSyncCouchDBReplicator(host);
        return Promise.resolve<DeviceSyncSummaryResource>({
            withSession: (use) => replicator.withDeviceSyncSummaryStore(snapshot, use),
            dispose: createReplicatorDisposer(replicator),
        });
    };
}
