import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { ObsidianLiveSyncSettings, RemoteDBSettings } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { getCouchDBReplicatorConfigurationIdentity } from "@/common/core/replication/configurationIdentity.ts";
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
} from "@vrtmrz/livesync-commonlib/replication";
import {
    createCoordinatedGCMaintenance,
    type MaintenanceTarget,
} from "@/serviceFeatures/coordinatedGCMaintenance.ts";

export type CoordinatedGCMaintenanceHost = NecessaryServices<
    "API" | "context" | "database" | "databaseEvents" | "setting" | "replicator" | "remote" | "replication" | "appLifecycle",
    never
>;
type Services = CoordinatedGCMaintenanceHost["services"];
type LocalOwner = Services["database"]["localDatabaseDirect"];
type MaintenanceOperation = {
    owner: LocalOwner;
    local: MaintenanceTarget["local"];
    settings: ObsidianLiveSyncSettings;
    signal: AbortSignal;
    observeSelection(): void;
};
type CatchUpRequest = Parameters<MaintenanceTarget["applyCatchUp"]>[0];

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

function settingsMatch(settings: RemoteDBSettings, current: RemoteDBSettings): boolean {
    return (
        current.remoteType === settings.remoteType &&
        current.useCoordinatedGC === settings.useCoordinatedGC &&
        current.readChunksOnline === settings.readChunksOnline &&
        current.useEden === settings.useEden &&
        getCouchDBReplicatorConfigurationIdentity(current) === getCouchDBReplicatorConfigurationIdentity(settings)
    );
}

function bindSessionCancellation(
    services: Services,
    signal: AbortSignal,
    parentSignal: AbortSignal | undefined,
    abort: () => void,
    checkSettings: (current: RemoteDBSettings) => void
): void {
    if (parentSignal) {
        onAbort(signal, onAbort(parentSignal, abort));
    }

    const onTransition = () => {
        abort();
        return Promise.resolve(true);
    };
    services.databaseEvents.onCloseDatabase.addHandler(onTransition, { signal });
    services.databaseEvents.onResetDatabase.addHandler(onTransition, { signal });
    services.databaseEvents.onBeforeDatabaseRecovery.addHandler(onTransition, { signal });
    services.replicator.onBeforeReplicatorPublication.addHandler(onTransition, { signal });
    services.appLifecycle.onBeforeUnload.addHandler(onTransition, { signal });
    // Cancel writes as soon as a conflicting setting is about to be saved.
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
}

function checkSelection(operation: MaintenanceOperation): void {
    operation.observeSelection();
    throwIfAborted(operation.signal);
}

async function openMaintenanceConnection(
    replicator: LiveSyncCouchDBReplicator,
    operation: MaintenanceOperation,
    overrides?: Parameters<MaintenanceTarget["openConnection"]>[0]
) {
    checkSelection(operation);
    const { settings, signal } = operation;
    const connection = await replicator.connectRemoteCouchDBWithSetting(
        { ...settings, ...overrides }, replicator.isMobile(), false, true, { signal }
    );
    // The caller closes this connection even when the selection changed during the open.
    operation.observeSelection();
    if (typeof connection === "string") {
        throwIfAborted(signal);
        throw new RemoteRequestError(connection);
    }
    return connection;
}

async function resolveCatchUpControlRev(
    connection: Awaited<ReturnType<MaintenanceTarget["openConnection"]>>,
    request: CatchUpRequest,
    signal: AbortSignal
): Promise<string> {
    if ("expectedControlRev" in request) {
        return request.expectedControlRev;
    }
    const control = await readCouchDBGCControl(connection.db);
    throwIfAborted(signal);
    if (control?.state !== "open" || control.completedGeneration !== request.completedGeneration) {
        throw new GCLockConflictError("The Coordinated GC status changed. Please refresh and try again.");
    }
    return control._rev;
}

async function applyMaintenanceCatchUp(
    remote: Services["remote"],
    replicator: LiveSyncCouchDBReplicator,
    operation: MaintenanceOperation,
    { getSalt, stopLocalTransfers }: Pick<MaintenanceTarget, "getSalt" | "stopLocalTransfers">,
    request: CatchUpRequest
): Promise<number> {
    const { owner, local, settings, signal } = operation;
    await stopLocalTransfers();
    await replicator.runMaintenancePull(settings, async (processPull, connection) => {
        checkSelection(operation);
        const expectedControlRev = await resolveCatchUpControlRev(connection, request, signal);
        return await applyCouchDBGCCatchUp(remote, {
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
}

function createMaintenanceTarget(
    services: Services,
    publication: ActiveReplicatorContext,
    replicator: LiveSyncCouchDBReplicator,
    operation: MaintenanceOperation,
    log: MaintenanceTarget["log"]
): MaintenanceTarget {
    const { local, settings, signal } = operation;
    const getSalt = () => replicator.getReplicationPBKDF2Salt(settings);
    const stopLocalTransfers = async () => {
        checkSelection(operation);
        await stopTransfers(services, publication, signal);
        checkSelection(operation);
    };
    return {
        local,
        signal,
        configurationIdentity: publication.configurationIdentity,
        deviceId: replicator.nodeid,
        settings,
        log,
        getSalt,
        stopLocalTransfers,
        openConnection: (overrides) => openMaintenanceConnection(replicator, operation, overrides),
        pauseP2P: async () => {
            const resume = await suspendPeerTransports(services.replication);
            // Let Commonlib register cleanup before it checks cancellation.
            operation.observeSelection();
            return resume;
        },
        runCollection: (request) => runCoordinatedGCCollection(services.remote, request),
        applyCatchUp: (request) =>
            applyMaintenanceCatchUp(services.remote, replicator, operation, { getSalt, stopLocalTransfers }, request),
    };
}

async function runOnSelectedTarget<T>(
    services: Services,
    settings: ObsidianLiveSyncSettings,
    signal: AbortSignal,
    abort: () => void,
    log: MaintenanceTarget["log"],
    work: (target: MaintenanceTarget) => Promise<T>
): Promise<T> {
    throwIfAborted(signal);
    const owner = services.database.localDatabaseDirect;
    const local = owner?.localDatabase;
    if (!local) {
        throw new GCStateError("Coordinated GC requires a ready local database and a configured CouchDB remote.");
    }
    const operation: MaintenanceOperation = {
        owner, local, settings, signal,
        observeSelection() {
            if (
                !settingsMatch(settings, services.setting.currentSettings()) ||
                services.database.localDatabaseDirect !== owner ||
                owner.localDatabase !== local ||
                !owner.isReady ||
                !services.database.isDatabaseReady()
            ) {
                abort();
            }
        },
    };
    const detachOwner = owner.closeSignal && onAbort(owner.closeSignal, abort);
    try {
        checkSelection(operation);
        const result = await services.replicator.runWithActiveReplicatorContext(async (current) => {
            checkSelection(operation);
            const { replicator, provider, configurationIdentity } = current;
            if (!(replicator instanceof LiveSyncCouchDBReplicator) || !replicator.nodeid || !provider.isConfigured(settings)) {
                throw new GCStateError("Coordinated GC requires a ready local database and a configured CouchDB remote.");
            }
            if (provider.configurationIdentity(settings) !== configurationIdentity) {
                abort();
                throwIfAborted(signal);
            }
            return { value: await work(createMaintenanceTarget(services, current, replicator, operation, log)) };
        });
        if (!result) {
            throwIfAborted(signal);
            throw new GCStateError("Coordinated GC requires an active CouchDB connection configuration.");
        }
        return result.value;
    } finally {
        detachOwner?.();
    }
}

/**
 * Own one maintenance session and admit at most one operation at a time.
 * @param host - The host services for the selected database and remote.
 * @param parentSignal - The optional lifetime of the caller.
 * @returns The shared maintenance operations, lifetime, and closing operation.
 */
export function createCoordinatedGCForHost(host: CoordinatedGCMaintenanceHost, parentSignal?: AbortSignal) {
    const { services } = host;
    const controller = new AbortController();
    const signal = controller.signal;
    const log = createInstanceLogFunction("SF:CoordinatedGC", services.API);
    let activeOperation: { settings: ObsidianLiveSyncSettings; pending: Promise<unknown> } | undefined;
    const abort = () => controller.abort(new GCRemoteMismatchError(TARGET_CHANGED));
    bindSessionCancellation(services, signal, parentSignal, abort, (current) => {
        if (activeOperation && !settingsMatch(activeOperation.settings, current)) {
            abort();
        }
    });

    const operations = createCoordinatedGCMaintenance(async (work) => {
        throwIfAborted(signal);
        if (activeOperation) {
            throw new GCLockConflictError("Another Coordinated GC operation is already in progress.");
        }
        // Reserve the operation before the host starts any asynchronous work.
        const settings = { ...services.setting.currentSettings() };
        const pending = Promise.resolve().then(() => runOnSelectedTarget(services, settings, signal, abort, log, work));
        activeOperation = { settings, pending };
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
            await activeOperation?.pending.catch(() => {});
        },
    };
}
