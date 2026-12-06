import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { RemoteRequestError } from "@vrtmrz/livesync-commonlib/compat/common/LSError";
import { LiveSyncCouchDBReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator";
import {
    applyCouchDBGCCatchUp,
    EVENT_REPLICATION_ABORT_REQUESTED,
    GCLockConflictError,
    GCRemoteMismatchError,
    GCStateError,
    onAbort,
    readCouchDBGCControl,
    readLocalGCPosition,
    runCoordinatedGCCollection,
    suspendPeerTransports,
    throwIfAborted,
    type ActiveReplicatorContext,
    type GCCollectorContext,
} from "@vrtmrz/livesync-commonlib/replication";
import {
    createCoordinatedGCMaintenance,
    type MaintenanceTarget,
} from "@/serviceFeatures/coordinatedGCMaintenance.ts";

type Services = NecessaryServices<
    "context" | "database" | "databaseEvents" | "setting" | "replicator" | "remote" | "replication" | "appLifecycle",
    never
>["services"];
type Options = { signal?: AbortSignal; log?: GCCollectorContext["log"] };

const TARGET_CHANGED = "The database or settings changed. Please try Coordinated GC again.";
const SYNCHRONISATION_IN_PROGRESS = "Please try this Coordinated GC operation again after synchronisation finishes.";

function checkFiniteTransfers(services: Services) {
    if (services.replicator.finiteReplicationActivityCount.value > 0) {
        throw new GCLockConflictError(SYNCHRONISATION_IN_PROGRESS);
    }
}

async function stopTransfers(services: Services, { provider, replicator }: ActiveReplicatorContext, signal: AbortSignal) {
    throwIfAborted(signal);
    checkFiniteTransfers(services);
    services.context.events.emitEvent(EVENT_REPLICATION_ABORT_REQUESTED);
    const stop = provider.stopActiveTransfer;
    if (stop.kind !== "supported") {
        throw new GCStateError("Could not stop synchronisation with the configured CouchDB remote.");
    }
    const result = await stop.run(replicator);
    if (result.status === "failed") {
        throw result.error;
    }
    if (result.status !== "completed") {
        throw new GCStateError("Could not stop synchronisation with the configured CouchDB remote.");
    }
    throwIfAborted(signal);
    checkFiniteTransfers(services);
}

function gcPreferences(settings: RemoteDBSettings) {
    return [settings.useCoordinatedGC, settings.readChunksOnline, settings.useEden] as const;
}

/**
 * Own one maintenance session and admit at most one operation at a time.
 * @param services - The host services for the selected database and remote.
 * @param options - Optional parent lifetime and diagnostics supplied by the caller.
 * @returns The shared maintenance operations, lifetime, and closing operation.
 */
export function createCoordinatedGCForHost(services: Services, options: Options = {}) {
    const controller = new AbortController();
    const signal = controller.signal;
    const settings = { ...services.setting.currentSettings() };
    const owner = services.database.localDatabaseDirect;
    const local = owner?.localDatabase;
    const preferences = gcPreferences(settings);
    let activeOperation: Promise<unknown> | undefined;
    let publication: ActiveReplicatorContext | undefined;

    function abort() {
        controller.abort(new GCRemoteMismatchError(TARGET_CHANGED));
    }

    function onTransition() {
        abort();
        return Promise.resolve(true);
    }

    function checkSettings(current: RemoteDBSettings) {
        if (
            current.remoteType !== settings.remoteType ||
            gcPreferences(current).some((value, index) => value !== preferences[index])
        ) {
            abort();
        } else if (publication && publication.provider.configurationIdentity(current) !== publication.configurationIdentity) {
            abort();
        }
    }

    if (options.signal) {
        const detach = onAbort(options.signal, abort);
        onAbort(signal, detach);
    }
    if (owner?.closeSignal) {
        const detach = onAbort(owner.closeSignal, abort);
        onAbort(signal, detach);
    }
    services.databaseEvents.onCloseDatabase.addHandler(onTransition, { signal });
    services.databaseEvents.onResetDatabase.addHandler(onTransition, { signal });
    services.databaseEvents.onBeforeDatabaseRecovery.addHandler(onTransition, { signal });
    services.replicator.onBeforeReplicatorPublication.addHandler(onTransition, { signal });
    services.appLifecycle.onBeforeUnload.addHandler(onTransition, { signal });
    services.setting.onBeforeSaveSettingData.addHandler((current) => {
        checkSettings(current);
        return Promise.resolve();
    }, { signal });
    const settingsChanged = (current: RemoteDBSettings) => {
        checkSettings(current);
        return Promise.resolve(true);
    };
    services.setting.onSettingChanged.addHandler(settingsChanged, { signal });
    services.setting.onSettingSaved.addHandler(settingsChanged, { signal });

    function observeSelection() {
        checkSettings(services.setting.currentSettings());
        if (services.database.localDatabaseDirect !== owner || owner?.localDatabase !== local) {
            abort();
        }
        if (publication && (!owner?.isReady || !services.database.isDatabaseReady())) {
            abort();
        }
    }

    function checkSelection() {
        observeSelection();
        throwIfAborted(signal);
    }

    async function runOnSelectedTarget<T>(work: (target: MaintenanceTarget) => Promise<T>) {
        checkSelection();
        const result = await services.replicator.runWithActiveReplicatorContext(async (current) => {
            checkSelection();
            const { replicator, provider, configurationIdentity } = current;
            if (
                !(replicator instanceof LiveSyncCouchDBReplicator) || !replicator.nodeid ||
                !provider.isConfigured(settings) || !local || !owner?.isReady || !services.database.isDatabaseReady()
            ) {
                throw new GCStateError("Coordinated GC requires a ready local database and a configured CouchDB remote.");
            }
            if (provider.configurationIdentity(settings) !== configurationIdentity) {
                abort();
            }
            publication = current;
            checkSelection();

            const getSalt = () => replicator.getReplicationPBKDF2Salt(settings);
            const stopLocalTransfers = async () => {
                checkSelection();
                await stopTransfers(services, current, signal);
                checkSelection();
            };
            const target: MaintenanceTarget = {
                local,
                signal,
                configurationIdentity,
                deviceId: replicator.nodeid,
                settings,
                log: options.log,
                getSalt,
                stopLocalTransfers,
                openConnection: async (overrides) => {
                    checkSelection();
                    const connection = await replicator.connectRemoteCouchDBWithSetting(
                        { ...settings, ...overrides }, replicator.isMobile(), false, true, { signal }
                    );
                    if (typeof connection === "string") {
                        throwIfAborted(signal);
                        throw new RemoteRequestError(connection);
                    }
                    // The caller closes this connection even when the selection changed during the open.
                    observeSelection();
                    return connection;
                },
                pauseP2P: async () => {
                    const resume = await suspendPeerTransports(services.replication);
                    // Let Commonlib register cleanup before it checks cancellation.
                    observeSelection();
                    return resume;
                },
                runCollection: (request) => runCoordinatedGCCollection(services.remote, request),
                applyCatchUp: async (request) => {
                    await stopLocalTransfers();
                    await replicator.runMaintenancePull(settings, async (processPull, connection) => {
                        checkSelection();
                        let expectedControlRev: string;
                        if ("expectedControlRev" in request) {
                            expectedControlRev = request.expectedControlRev;
                        } else {
                            const control = await readCouchDBGCControl(connection.db);
                            throwIfAborted(signal);
                            if (control?.state !== "open" || control.completedGeneration !== request.completedGeneration) {
                                throw new GCLockConflictError("The Coordinated GC status changed. Please refresh and try again.");
                            }
                            expectedControlRev = control._rev;
                        }
                        return await applyCouchDBGCCatchUp(services.remote, {
                            remoteId: request.remoteId,
                            member: request.member,
                            connection, settings, processPull, signal, expectedControlRev,
                            localOwner: owner,
                            getSecuritySeed: getSalt,
                        });
                    });
                    const position = await readLocalGCPosition(local);
                    throwIfAborted(signal);
                    return position?.lastAppliedGC ?? 0;
                },
            };
            return { value: await work(target) };
        });
        if (!result) {
            throwIfAborted(signal);
            throw new GCStateError("Coordinated GC requires an active CouchDB connection configuration.");
        }
        return result.value;
    }

    const operations = createCoordinatedGCMaintenance(async (work) => {
        throwIfAborted(signal);
        if (activeOperation) {
            throw new GCLockConflictError("Another Coordinated GC operation is already in progress.");
        }
        // Reserve the operation before the host starts any asynchronous work.
        const pending = Promise.resolve().then(() => runOnSelectedTarget(work));
        activeOperation = pending;
        try {
            return await pending;
        } finally {
            activeOperation = undefined;
        }
    });

    return {
        ...operations,
        signal,
        async close() {
            abort();
            await activeOperation?.catch(() => {});
        },
    };
}
