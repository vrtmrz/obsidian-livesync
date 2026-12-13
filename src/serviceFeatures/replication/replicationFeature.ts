import { NO_INTERACTION } from "@vrtmrz/livesync-commonlib/replication";
import { clearHandlers } from "@vrtmrz/livesync-commonlib/compat/replication/SyncParamsHandler";
import type { InjectableServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableServiceHub";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { UnresolvedErrorManager } from "@vrtmrz/livesync-commonlib/compat/services/base/UnresolvedErrorManager";
import { EVENT_FILE_CHANGED } from "@vrtmrz/livesync-commonlib/compat/events/coreEvents";
import { EVENT_APPLICATION_READY } from "@/common/events";
import { createAutomaticReplicationTriggers } from "./automaticTriggers";
import { createCentralCompatibilityRecovery } from "./centralCompatibilityRecovery";
import { createOnlineReplicationPreflight, createSecuritySeedPreflight } from "./preflight";
import type { ServiceModules } from "@/types";
import { createResultHandlers, restoreBeforeReplication } from "./resultHandlers";

/** Services which supply registration points and the host modules used by their handlers. */
export type ReplicationFeatureHost = NecessaryServices<
    | "API"
    | "appLifecycle"
    | "database"
    | "databaseEvents"
    | "path"
    | "replication"
    | "replicator"
    | "setting"
    | "tweakValue"
    | "UI",
    "rebuilder",
    InjectableServiceHub
> & { serviceModules: Pick<ServiceModules, "replicateResultProcessor"> };

/** Release the previous owner's key-derivation callbacks before publishing its replacement. */
function beforeReplicatorPublication() {
    clearHandlers();
    return Promise.resolve(true);
}

/** Register after host features and add-ons to preserve equal-priority handler order. */
export function useReplicationFeature({ services, serviceModules }: ReplicationFeatureHost): void {
    const {
        API,
        appLifecycle,
        context,
        database,
        databaseEvents,
        path,
        replication,
        replicator,
        setting,
        tweakValue,
        UI,
    } = services;
    const { rebuilder, replicateResultProcessor } = serviceModules;
    const results = createResultHandlers({
        services: { API, path, replication },
        serviceModules: { replicateResultProcessor },
    });
    databaseEvents.onBeforeDatabaseRecovery.addHandler(results.beforeDatabaseRecovery);
    databaseEvents.onAfterDatabaseRecovery.addHandler(results.afterDatabaseRecovery);
    if (replication.defersSnapshotRestoration || replication.reflectionRecovery) {
        database.onDatabaseReset.addHandler(results.onDatabaseReset);
    }

    const unresolvedErrorManager = new UnresolvedErrorManager(appLifecycle, context.events);
    const initialiseAutomaticReplicationTriggers = createAutomaticReplicationTriggers({
        currentSettings: () => setting.currentSettings(),
        isSuspended: () => appLifecycle.isSuspended(),
        replicateDatabaseEvent: () =>
            replication.replicateUnattendedByEvent({
                trigger: "database-event",
                interaction: NO_INTERACTION,
            }),
        reprocessStoredDocuments: () => replicateResultProcessor.reprocessStoredDocuments(),
        resumeResultApplication: () => replicateResultProcessor.resume(),
        suspendResultApplication: () => replicateResultProcessor.suspend(),
    });
    const onlinePreflight = createOnlineReplicationPreflight(unresolvedErrorManager, {
        services: { API },
        serviceModules: {},
    });
    const securitySeedPreflight = createSecuritySeedPreflight(unresolvedErrorManager, {
        services: { replicator, setting },
        serviceModules: {},
    });
    const centralCompatibilityRecovery = createCentralCompatibilityRecovery({
        services: { appLifecycle, replicator, setting, tweakValue, UI },
        serviceModules: { rebuilder },
    });

    replicator.onBeforeReplicatorPublication.addHandler(beforeReplicatorPublication);
    databaseEvents.onDatabaseInitialised.addHandler(results.onDatabaseInitialised);
    context.events.onEvent(EVENT_APPLICATION_READY, results.onApplicationReady);
    appLifecycle.onSettingLoaded.addHandler(initialiseAutomaticReplicationTriggers);
    replication.parseSynchroniseResult.addHandler(results.parseSynchroniseResult);
    replication.onBeforeReplicate.addHandler(onlinePreflight, 10);
    replication.onPrepareCentralRemoteReplication.addHandler(securitySeedPreflight);
    replication.onBeforeReplicate.addHandler(
        () => restoreBeforeReplication(replicateResultProcessor, unresolvedErrorManager),
        100
    );
    replication.onReplicationFailed.addHandler(centralCompatibilityRecovery.handleReplicationFailure);
    if (replication.reflectionRecovery) {
        const stopObserving = context.events.onEvent(EVENT_FILE_CHANGED, results.onFileChanged);
        replication.onFileReflectionFailed.addHandler(results.onFileReflectionFailed);
        replication.onFiniteReplicationCompleted.addHandler(results.onFiniteReplicationCompleted);
        appLifecycle.onBeforeUnload.addHandler(() => results.beforeUnload(stopObserving));
    }
}
