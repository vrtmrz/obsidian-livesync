import { NO_INTERACTION } from "@vrtmrz/livesync-commonlib/replication";
import { clearHandlers } from "@vrtmrz/livesync-commonlib/compat/replication/SyncParamsHandler";
import type { InjectableServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableServiceHub";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { UnresolvedErrorManager } from "@vrtmrz/livesync-commonlib/compat/services/base/UnresolvedErrorManager";
import { fireAndForget } from "octagonal-wheels/promises";
import { EVENT_APPLICATION_READY, EVENT_VAULT_REFLECTION_FAILED } from "@/common/events";
import { createAutomaticReplicationTriggers } from "./automaticTriggers";
import { createCentralCompatibilityRecovery } from "./centralCompatibilityRecovery";
import { createOnlineReplicationPreflight, createSecuritySeedPreflight } from "./preflight";
import { ReplicateResultProcessor, type ReflectionRecoveryView } from "./ReplicateResultProcessor";
import { LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { inspectReflection, reconcileScannedDocument } from "./replicateResultContext";

type LocalApplicationActivityOwner = {
    runBoundedLocalApplicationActivity<T>(task: () => T | PromiseLike<T>, options?: { label?: string }): Promise<T>;
};

function ownsLocalApplicationActivity(value: object): value is LocalApplicationActivityOwner {
    return (
        "runBoundedLocalApplicationActivity" in value && typeof value.runBoundedLocalApplicationActivity === "function"
    );
}

/**
 * Host services and modules consumed by the replication feature.
 *
 * Database handles stay lazy through `services.database.localDatabase` and
 * `services.keyValueDB.kvDB`. The scanner host is the same host, which already
 * satisfies the `processFilePair` contract.
 */
export type ReplicationFeatureHost = NecessaryServices<
    | "API"
    | "appLifecycle"
    | "conflict"
    | "database"
    | "databaseEvents"
    | "keyValueDB"
    | "path"
    | "replication"
    | "replicator"
    | "setting"
    | "tweakValue"
    | "UI"
    | "vault",
    "fileHandler" | "rebuilder" | "storageAccess",
    InjectableServiceHub
>;

/**
 * Prepare result application, automatic triggers, preflight, and central
 * compatibility recovery without registering their handlers.
 *
 * Registration order is observable for equal-priority handlers. The host must
 * call the returned `register` after host serviceFeatures and add-ons are composed, but before
 * legacy modules are bound, so lifecycle handlers observe the required order.
 * ServiceModules must already be constructed; their capabilities are retained
 * for this feature's lifetime.
 */
export function createReplicationFeature(host: ReplicationFeatureHost) {
    const { services, serviceModules } = host;
    // Keep the modules selected at composition. The services resolve live database handles on demand.
    const featureHost = { services, serviceModules };
    // Obsidian adds an application-activity owner to its ReplicatorService.
    // Generic hosts retain the former direct-execution fallback.
    const localApplicationActivityOwner = ownsLocalApplicationActivity(services.replicator)
        ? services.replicator
        : undefined;
    // Host-specific replication keeps its own recovery and snapshot intent.
    // A missing capability registers no retry listeners.
    const reflectionRecovery = services.replication.reflectionRecovery;
    const defersSnapshotRestoration = services.replication.defersSnapshotRestoration;
    const resultProcessor = new ReplicateResultProcessor(
        {
            onVaultReflectionFailure: () => services.context.events.emitEvent(EVENT_VAULT_REFLECTION_FAILED),
            inspectReflection: (entry, source) => inspectReflection(featureHost, entry, source),
            reconcileScannedDocument: (entry, operation) => reconcileScannedDocument(featureHost, entry, operation),
            currentSettings: () => services.setting.currentSettings(),
            getKeyValueDB: () => services.keyValueDB.kvDB,
            getLocalDatabase: () => services.database.localDatabase,
            requestActiveReplicatorRetirement: () => {
                // Do not await a retirement transition from result application: it
                // may be draining the replication work which delivered this item.
                fireAndForget(() => services.replicator.onCloseActiveReplication());
            },
            runLocalApplicationActivity: async (task, options) =>
                localApplicationActivityOwner
                    ? await localApplicationActivityOwner.runBoundedLocalApplicationActivity(task, options)
                    : await task(),
            services,
        },
        defersSnapshotRestoration
    );
    const register = () => {
        services.databaseEvents.onBeforeDatabaseRecovery.addHandler(async () => {
            await resultProcessor.pauseForDatabaseRecovery();
            return true;
        });
        services.databaseEvents.onAfterDatabaseRecovery.addHandler(() => {
            // A readable connection also completes recovery after a transaction-only failure.
            // Resuming this hold is idempotent and preserves explicit user suspension.
            resultProcessor.resumeAfterDatabaseRecovery();
            if (reflectionRecovery) {
                // A retry may await a file lock still held by the recovery producer.
                fireAndForget(async () => {
                    try {
                        await resultProcessor.retryWaitingReflections("local-database");
                    } catch (error) {
                        createInstanceLogFunction("SF:ReflectionRecovery", services.API)(error, LOG_LEVEL_VERBOSE);
                    }
                });
            }
            return Promise.resolve(true);
        });
        if (defersSnapshotRestoration || reflectionRecovery) {
            services.database.onDatabaseReset.addHandler(async () => {
                await resultProcessor.completeStartupDatabaseReset();
                return true;
            });
        }
        const unresolvedErrorManager = new UnresolvedErrorManager(services.appLifecycle, services.context.events);
        const initialiseAutomaticReplicationTriggers = createAutomaticReplicationTriggers({
            currentSettings: () => services.setting.currentSettings(),
            isSuspended: () => services.appLifecycle.isSuspended(),
            replicateDatabaseEvent: () =>
                services.replication.replicateUnattendedByEvent({
                    trigger: "database-event",
                    interaction: NO_INTERACTION,
                }),
            reprocessStoredDocuments: () => resultProcessor.reprocessStoredDocuments(),
            resumeResultApplication: () => resultProcessor.resume(),
            suspendResultApplication: () => resultProcessor.suspend(),
        });
        const onlinePreflight = createOnlineReplicationPreflight(unresolvedErrorManager, featureHost);
        const securitySeedPreflight = createSecuritySeedPreflight(unresolvedErrorManager, featureHost);
        const centralCompatibilityRecovery = createCentralCompatibilityRecovery(featureHost);

        services.replicator.onBeforeReplicatorPublication.addHandler(() => {
            // Key-derivation handlers belong to the candidate which is about to
            // become active; discard callbacks retained by the previous owner.
            clearHandlers();
            return Promise.resolve(true);
        });
        services.databaseEvents.onDatabaseInitialised.addHandler(() => {
            fireAndForget(() => resultProcessor.restoreFromSnapshotOnce());
            return Promise.resolve(true);
        });
        // Commonlib emits this each time it establishes readiness. Documents held until then, such as those restored
        // from the snapshot or received during a fetch, continue from here.
        services.context.events.onEvent(EVENT_APPLICATION_READY, () => resultProcessor.continueHeldDocuments());
        services.appLifecycle.onSettingLoaded.addHandler(initialiseAutomaticReplicationTriggers);
        services.replication.parseSynchroniseResult.addHandler((documents) => {
            resultProcessor.enqueueAll(documents);
            return Promise.resolve(true);
        });
        services.replication.onBeforeReplicate.addHandler(onlinePreflight, 10);
        services.replication.onPrepareCentralRemoteReplication.addHandler(securitySeedPreflight);
        services.replication.onBeforeReplicate.addHandler(async () => {
            await resultProcessor.restoreFromSnapshotOnce();
            unresolvedErrorManager.clearErrors();
            return true;
        }, 100);
        services.replication.onReplicationFailed.addHandler(centralCompatibilityRecovery.handleReplicationFailure);
        if (reflectionRecovery) {
            const stopObservingReflections = services.context.events.onEvent("event-file-changed", ({ file }) => {
                if (!resultProcessor.hasPendingReflections) {
                    return;
                }
                fireAndForget(async () => {
                    try {
                        const documentId = await services.path.path2id(file);
                        await resultProcessor.reconcilePendingDocument(documentId);
                    } catch (error) {
                        createInstanceLogFunction("SF:ReflectionRecovery", services.API)(error, LOG_LEVEL_VERBOSE);
                    }
                });
            });
            services.replication.onFileReflectionFailed.addHandler(async (target, error) => {
                await resultProcessor.registerReflectionFailure(target, error, "scan");
                return true;
            });
            services.replication.onFiniteReplicationCompleted.addHandler(() => {
                // Recovery inspection can await a file lock whose Chunk read still
                // observes this producer. Let its finite activity release first.
                fireAndForget(async () => {
                    try {
                        await resultProcessor.retryWaitingReflections();
                    } catch (error) {
                        createInstanceLogFunction("SF:ReflectionRecovery", services.API)(error, LOG_LEVEL_VERBOSE);
                    }
                });
                return Promise.resolve(true);
            });
            services.appLifecycle.onBeforeUnload.addHandler(async () => {
                stopObservingReflections();
                await resultProcessor.stop();
                return true;
            });
        }
    };
    return { recovery: resultProcessor.recovery, register };
}

/** Compose directly when the host does not need the recovery view during its earlier UI composition. */
export function useReplicationFeature(host: ReplicationFeatureHost): ReflectionRecoveryView {
    const feature = createReplicationFeature(host);
    feature.register();
    return feature.recovery;
}
