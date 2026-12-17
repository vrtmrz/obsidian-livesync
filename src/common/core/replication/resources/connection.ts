import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type {
    ConnectionProbeFactory,
    RemoteConnectionProbe,
    RemoteConnectionProbeOptions,
    RemoteConnectionProbeResult,
} from "@vrtmrz/livesync-commonlib/replication";
import {
    LiveSyncCouchDBReplicator,
    type LiveSyncCouchDBReplicatorEnv,
} from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import { inspectDatabasePathIdentity } from "@vrtmrz/livesync-commonlib/replication";
import { LOG_LEVEL_NOTICE, Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { LiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import { createReplicatorDisposer, snapshotRemoteSettings } from "./shared";

/** Host environment sufficient to construct either central connection probe. */
export type ConnectionResourceHost = LiveSyncCouchDBReplicatorEnv;

function createCouchDBConnectionProbe(
    replicator: LiveSyncCouchDBReplicator,
    snapshot: RemoteDBSettings,
    host: ConnectionResourceHost
): RemoteConnectionProbe {
    const dispose = createReplicatorDisposer(replicator);
    return {
        check: async (options: RemoteConnectionProbeOptions = {}) => {
            const failed = (reason: string): RemoteConnectionProbeResult => {
                if (options.showResult) {
                    Logger(
                        host.services.context.translate("liveSyncReplicator.couldNotConnectTo", {
                            uri: snapshot.couchDB_URI,
                            name: snapshot.couchDB_DBNAME,
                            db: reason,
                        }),
                        LOG_LEVEL_NOTICE
                    );
                }
                return { ok: false, reason };
            };
            const connection = await replicator.connectRemoteCouchDBWithSetting(
                snapshot,
                replicator.isMobile(),
                options.createIfMissing ?? true,
                true
            );
            if (typeof connection === "string") return failed(connection);
            try {
                // PouchDB 9's info() accepts JSON error responses. The HTTP adapter's fetch("")
                // runs the same setup and requests the database root, preserving the HTTP status.
                const db = connection.db as typeof connection.db & { fetch(path: string): Promise<Response> };
                const response = await db.fetch("");
                if (!response.ok) return failed(`HTTP ${response.status}`);
                const { db_name: dbName } = (await response.json()) as { db_name?: unknown };
                if (options.showResult) {
                    const name = typeof dbName === "string" ? dbName : snapshot.couchDB_DBNAME;
                    Logger(`Connected to ${name} successfully`, LOG_LEVEL_NOTICE);
                }
                return { ok: true };
            } catch (error) {
                // Automatic setup can reject before fetch returns a response.
                const status = (error as PouchDB.Core.Error | null)?.status;
                return failed(typeof status === "number" && status >= 400 ? `HTTP ${status}` : String(error));
            } finally {
                await connection.close();
            }
        },
        inspectPathIdentity: async () => {
            const connection = await replicator.connectRemoteCouchDBWithSetting(
                { ...snapshot, encrypt: false },
                replicator.isMobile(),
                false,
                false
            );
            if (typeof connection === "string") throw new Error(connection);
            try {
                return await inspectDatabasePathIdentity(connection.db);
            } finally {
                await connection.close();
            }
        },
        getStatus: () => replicator.getRemoteStatus(snapshot),
        dispose,
    };
}

function createObjectStorageConnectionProbe(
    replicator: LiveSyncJournalReplicator,
    snapshot: RemoteDBSettings
): RemoteConnectionProbe {
    const dispose = createReplicatorDisposer(replicator);
    return {
        check: async (options: RemoteConnectionProbeOptions = {}) => {
            try {
                const connected = await replicator.tryConnectRemote(snapshot, options.showResult ?? false);
                return connected ? { ok: true } : { ok: false };
            } catch (error) {
                return { ok: false, reason: error };
            }
        },
        inspectPathIdentity: () => replicator.inspectRemotePathIdentity(snapshot),
        getStatus: () => replicator.getRemoteStatus(snapshot),
        dispose,
    };
}

/**
 * Build an unpublished CouchDB connection probe for one host.
 *
 * The probe owns both its concrete Replicator and each connection it opens. It
 * never publishes that Replicator as the active provider instance. A caller
 * may request the established result Notice explicitly; ordinary probes remain
 * silent.
 */
export function createCouchDBConnectionProbeFactory(host: ConnectionResourceHost): ConnectionProbeFactory {
    return (setting) => {
        const snapshot = snapshotRemoteSettings(setting);
        return Promise.resolve(createCouchDBConnectionProbe(new LiveSyncCouchDBReplicator(host), snapshot, host));
    };
}

/**
 * Build an unpublished Object Storage connection probe for one host.
 *
 * The probe owns its concrete Replicator and never publishes or replaces the
 * active provider instance.
 */
export function createObjectStorageConnectionProbeFactory(host: ConnectionResourceHost): ConnectionProbeFactory {
    return (setting) => {
        const snapshot = snapshotRemoteSettings(setting);
        return Promise.resolve(createObjectStorageConnectionProbe(new LiveSyncJournalReplicator(host), snapshot));
    };
}
