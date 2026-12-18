import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { EVENT_LEGACY_INLINE_SKIPPED, legacyInlineTarget } from "@/serviceFeatures/legacyInlineEvents";
import { EVENT_VAULT_REFLECTION_FAILED } from "@/common/events";
import { ReplicateResultProcessor } from "./ReplicateResultProcessor";
import { inspectReflection, reconcileScannedDocument } from "./replicateResultContext";

type ProcessorHost = NecessaryServices<
    | "API"
    | "appLifecycle"
    | "conflict"
    | "database"
    | "keyValueDB"
    | "path"
    | "replication"
    | "replicator"
    | "setting"
    | "vault",
    "fileHandler" | "storageAccess"
>;

/** Compose one processor per host. Only Obsidian tracks local activity while applying changes. */
export function createReplicateResultProcessor(
    host: ProcessorHost,
    runLocalApplicationActivity: <T>(
        task: () => T | PromiseLike<T>,
        options?: { label?: string }
    ) => Promise<T> = async (task) => await task()
) {
    const {
        API,
        appLifecycle,
        conflict,
        context,
        database,
        keyValueDB,
        path,
        replication,
        replicator,
        setting,
        vault,
    } = host.services;
    const { fileHandler, storageAccess } = host.serviceModules;
    // Hold the selected Services and modules, resolving their live database handles during each operation.
    const inspection = {
        services: { API, conflict, database, path, setting },
        serviceModules: { fileHandler, storageAccess },
    };
    const scan = {
        services: { API, context, keyValueDB, path, setting, vault },
        serviceModules: { fileHandler, storageAccess },
    };
    return new ReplicateResultProcessor(
        {
            services: { appLifecycle, database, keyValueDB, path, replication, replicator, setting, vault },
            inspectReflection: (entry, source) => inspectReflection(inspection, entry, source),
            reconcileScannedDocument: (entry, operation) => reconcileScannedDocument(scan, entry, operation),
            onLegacyInlineNote: (doc) => {
                const target = legacyInlineTarget(doc);
                if (target) context.events.emitEvent(EVENT_LEGACY_INLINE_SKIPPED, target);
            },
            onVaultReflectionFailure: () => context.events.emitEvent(EVENT_VAULT_REFLECTION_FAILED),
            runLocalApplicationActivity,
        },
        replication.defersSnapshotRestoration
    );
}
