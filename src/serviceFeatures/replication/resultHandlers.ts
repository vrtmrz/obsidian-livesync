import type { EntryDoc, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ReflectionTarget } from "@vrtmrz/livesync-commonlib/replication";
import type { NecessaryServicesInterfaces } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { UnresolvedErrorManager } from "@vrtmrz/livesync-commonlib/compat/services/base/UnresolvedErrorManager";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { LOG_LEVEL_VERBOSE } from "octagonal-wheels/common/logger";
import { fireAndForget } from "octagonal-wheels/promises";
import type { ServiceModules } from "@/types";
import type { ReplicateResultProcessor } from "@/serviceModules/replication/ReplicateResultProcessor";

type ResultHandlerHost = NecessaryServicesInterfaces<"API" | "path" | "replication", never> & {
    serviceModules: Pick<ServiceModules, "replicateResultProcessor">;
};

/** A failed restore must leave earlier errors visible and stop this replication attempt. */
export async function restoreBeforeReplication(processor: ReplicateResultProcessor, errors: UnresolvedErrorManager) {
    await processor.restoreFromSnapshotOnce();
    errors.clearErrors();
    return true;
}

/** Connect the host's events to the processor that owns the pending work. */
export function createResultHandlers({ services, serviceModules }: ResultHandlerHost) {
    const { API, path, replication } = services;
    const { replicateResultProcessor: processor } = serviceModules;
    const { reflectionRecovery } = replication;

    // A file lock or a Chunk read may be waiting for the producer that raised the event.
    // Let the producer finish without waiting for inspection, but keep failures in the log.
    function runRecovery(task: () => Promise<void>): void {
        fireAndForget(async () => {
            try {
                await task();
            } catch (error) {
                createInstanceLogFunction("SF:ReflectionRecovery", API)(error, LOG_LEVEL_VERBOSE);
            }
        });
    }

    /** Wait for the processor to hold file application and save outstanding work. */
    async function beforeDatabaseRecovery() {
        await processor.pauseForDatabaseRecovery();
        return true;
    }

    function afterDatabaseRecovery() {
        // A readable connection also completes recovery after a transaction-only failure.
        // Releasing the recovery hold preserves explicit user suspension.
        processor.resumeAfterDatabaseRecovery();
        if (reflectionRecovery) {
            runRecovery(() => processor.retryWaitingReflections("local-database"));
        }
        return Promise.resolve(true);
    }

    async function onDatabaseReset() {
        await processor.completeStartupDatabaseReset();
        return true;
    }

    /** Begin restoration here. The replication preflight waits for it to complete. */
    function onDatabaseInitialised() {
        fireAndForget(() => processor.restoreFromSnapshotOnce());
        return Promise.resolve(true);
    }

    // Each ready event releases work held during a Fetch or snapshot restoration.
    function onApplicationReady() {
        processor.continueHeldDocuments();
    }

    function parseSynchroniseResult(documents: PouchDB.Core.ExistingDocument<EntryDoc>[]) {
        processor.enqueueAll(documents);
        return Promise.resolve(true);
    }

    function onFileChanged({ file }: { file: FilePathWithPrefix }) {
        if (!processor.hasPendingReflections) {
            return;
        }
        runRecovery(async () => {
            const documentId = await path.path2id(file);
            await processor.reconcilePendingDocument(documentId);
        });
    }

    async function onFileReflectionFailed(target: ReflectionTarget, error: unknown) {
        await processor.registerReflectionFailure(target, error, "scan");
        return true;
    }

    function onFiniteReplicationCompleted() {
        runRecovery(() => processor.retryWaitingReflections());
        return Promise.resolve(true);
    }

    /** Stop accepting file events before the processor flushes its final snapshot. */
    async function beforeUnload(stopObserving: () => void) {
        stopObserving();
        await processor.stop();
        return true;
    }

    return {
        beforeDatabaseRecovery,
        afterDatabaseRecovery,
        onDatabaseReset,
        onDatabaseInitialised,
        onApplicationReady,
        parseSynchroniseResult,
        onFileChanged,
        onFileReflectionFailed,
        onFiniteReplicationCompleted,
        beforeUnload,
    };
}
