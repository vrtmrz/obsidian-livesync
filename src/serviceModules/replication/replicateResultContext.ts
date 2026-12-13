import { LOG_LEVEL_VERBOSE, type LoadedEntry, type MetaEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isAnyNote } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import {
    FilePairProcessResults,
    FullScanModes,
    processFilePair,
} from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import { createInstanceLogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import type {
    NecessaryServices,
    NecessaryServicesInterfaces,
} from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import type { ReflectionOperationContext } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileHandler";
import type { PendingReflectionRecord } from "./PendingReflectionRegistry";

type ReflectionInspectionHost = NecessaryServicesInterfaces<
    "API" | "setting" | "conflict" | "database" | "path",
    "storageAccess" | "fileHandler"
>;

type ScannedDocumentHost = NecessaryServices<
    "API" | "setting" | "vault" | "path" | "keyValueDB",
    "storageAccess" | "fileHandler"
>;

/** Confirm current provenance or deletion; keep unresolved and policy-owned work distinct. */
export async function inspectReflection(
    host: ReflectionInspectionHost,
    entry: LoadedEntry,
    source: PendingReflectionRecord["source"]
): Promise<"reflected" | "policy" | "pending"> {
    const { services, serviceModules } = host;
    if (entry._conflicts?.length && !services.setting.currentSettings().writeDocumentsIfConflicted) {
        await services.conflict.queueCheckForIfOpen(services.path.getPath(entry));
        return "policy";
    }
    if (source === "received" && (entry.deleted || entry._deleted)) {
        try {
            if (await serviceModules.storageAccess.isExists(services.path.getPath(entry))) {
                return "pending";
            }
            const current = await services.database.localDatabase.getRaw<LoadedEntry>(entry._id, { conflicts: true });
            const confirmed =
                current._id === entry._id &&
                current._rev === entry._rev &&
                isAnyNote(current) &&
                (current.deleted || current._deleted) &&
                (!current._conflicts?.length || services.setting.currentSettings().writeDocumentsIfConflicted);
            return confirmed ? "reflected" : "pending";
        } catch (error) {
            createInstanceLogFunction("ReflectionRecovery", services.API)(error, LOG_LEVEL_VERBOSE);
            return "pending";
        }
    }
    const confirmed = await serviceModules.fileHandler.inspectCurrentFileProvenance?.(
        services.path.getPath(entry),
        entry._rev!
    );
    return confirmed ? "reflected" : "pending";
}

/** Re-enter the ordinary scanner with the existing attempt scope and preserve its failure. */
export async function reconcileScannedDocument(
    host: ScannedDocumentHost,
    entry: LoadedEntry,
    operation: ReflectionOperationContext
): Promise<unknown> {
    const { API, context, setting, vault, path, keyValueDB } = host.services;
    const { storageAccess, fileHandler } = host.serviceModules;
    const file = await storageAccess.getFileStub(path.getPath(entry));
    operation.checkpoint?.();
    const result = await processFilePair(
        { services: { context, setting, vault, path, keyValueDB }, serviceModules: { storageAccess, fileHandler } },
        createInstanceLogFunction("ReflectionRecovery", API),
        { file: file ?? undefined, doc: entry as MetaEntry },
        {
            mode: FullScanModes.NEWER_WINS,
            strictContentCheck: true,
            reflectionOperation: operation,
            onReflectionFailed: (_target, error) => {
                throw error;
            },
        }
    );
    if (result === FilePairProcessResults.FAILED) {
        throw new Error("Scanner reflection did not complete");
    }
    operation.checkpoint?.();
    return result;
}
