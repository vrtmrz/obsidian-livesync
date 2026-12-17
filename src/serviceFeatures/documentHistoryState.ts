import type { FilePath, FilePathWithPrefix, MetaEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";
import { isDeletedEntry, isConflictError } from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";
import { isValidPath } from "@/common/utils";
import { storeHistoricalDeletion } from "./documentHistoryDeletion";

/** Identity and deletion state shown when the user selected the revision. */
export type HistorySelection = { revision: string; deleted: boolean };
type ConfirmTarget = (path: FilePath) => Promise<boolean>;

/**
 * Ask about the exact stored spelling after resolving the Vault identity. Check again
 * after the prompt because sync may move the file or a folder may occupy the path.
 * Omitting `rev` follows the winner at confirmation time for a new successor.
 */
async function confirmTarget(
    host: NecessaryServices<"path", "databaseFileAccess" | "storageAccess">,
    path: FilePathWithPrefix,
    current: MetaEntry,
    confirm: ConfirmTarget,
    rev?: string
) {
    const { databaseFileAccess, storageAccess } = host.serviceModules;
    if (!current._rev) return { status: "stale" } as const;
    const recordedPath = (await databaseFileAccess.readRevisionPath?.(current._id, current._rev)) || current.path;
    const { path: storagePath, prefix } = splitDocumentPath(parseDocumentPath(recordedPath));
    if (prefix || !isValidPath(storagePath) || (await host.services.path.path2id(storagePath)) !== current._id) {
        return { status: "unsupported" } as const;
    }
    async function checkVaultTarget() {
        const observed = await storageAccess.getStub(storagePath);
        if (observed && observed.path !== storagePath) return { status: "stale" } as const;
        if (observed?.isFolder) return { status: "folder", path: storagePath } as const;
    }
    const before = await checkVaultTarget();
    if (before) return before;
    if (!(await confirm(storagePath))) return { status: "cancelled" } as const;
    const latest = await databaseFileAccess.fetchEntryMeta(path, rev, true);
    if (!latest || !latest._rev || latest._id !== current._id) return { status: "stale" } as const;
    const latestPath = (await databaseFileAccess.readRevisionPath?.(latest._id, latest._rev)) || latest.path;
    if (latestPath !== recordedPath) return { status: "stale" } as const;
    const after = await checkVaultTarget();
    if (after) return after;
    return { status: "confirmed", path: storagePath, revision: latest._rev, ctime: latest.ctime } as const;
}

/** Delegate the exact revision to FileHandler, which owns Vault writes and provenance updates. */
async function reflectRevision(
    { serviceModules }: NecessaryServices<never, "fileHandler">,
    path: FilePath,
    revision: string
) {
    try {
        if (await serviceModules.fileHandler.dbToStorageWithSpecificRev(path, revision, true)) {
            return { status: "handled", revision } as const;
        }
    } catch (cause) {
        return { status: "reflection-failed", revision, cause } as const;
    }
    return { status: "reflection-failed", revision } as const;
}

/**
 * Request reflection of a selected live leaf without creating a database revision.
 *
 * @param selection - Revision and deletion state displayed by the open dialogue.
 * @param confirm - Prompt for the exact Vault path before applying the selected state.
 * @returns the file handler's outcome or the reason the action stopped before reflection.
 */
export async function applyHistoryLeaf(
    host: NecessaryServices<"path", "databaseFileAccess" | "storageAccess" | "fileHandler">,
    path: FilePathWithPrefix,
    selection: HistorySelection,
    confirm: ConfirmTarget
) {
    const source = await host.serviceModules.databaseFileAccess.fetchEntryMeta(path, selection.revision, true);
    if (!source || source._rev !== selection.revision || isDeletedEntry(source) !== selection.deleted) {
        return { status: "stale" } as const;
    }
    const target = await confirmTarget(host, path, source, confirm, selection.revision);
    if (target.status !== "confirmed") return target;
    return reflectRevision(host, target.path, selection.revision);
}

/**
 * Replay a historical deletion as a child of the confirmed winner and reflect the new
 * revision. A conflicting write returns `stale`. Once stored, a reflection failure
 * returns `stored-not-reflected` with the new revision so callers can identify the saved change.
 *
 * @param sourceRevision - Historical deletion supplying the Chunk references and retention marker.
 * @param confirm - Prompt for the current winner's resolved path before creating the successor.
 */
export async function restoreHistoryDeletion(
    host: NecessaryServices<"database" | "path", "databaseFileAccess" | "storageAccess" | "fileHandler">,
    path: FilePathWithPrefix,
    sourceRevision: string,
    confirm: ConfirmTarget
) {
    const db = host.services.database.localDatabase;
    const source = await host.serviceModules.databaseFileAccess.fetchEntryMeta(path, sourceRevision, true);
    if (!source || source._rev !== sourceRevision || !isDeletedEntry(source)) return { status: "stale" } as const;
    const current = await host.serviceModules.databaseFileAccess.fetchEntryMeta(path, undefined, true);
    if (!current || current._id !== source._id) return { status: "stale" } as const;
    const target = await confirmTarget(host, path, current, confirm);
    if (target.status !== "confirmed") return target;
    let stored;
    try {
        stored = await storeHistoricalDeletion(
            db,
            current._id,
            sourceRevision,
            target.revision,
            target.path,
            target.ctime
        );
    } catch (error) {
        if (error && typeof error === "object" && isConflictError(error)) return { status: "stale" } as const;
        throw error;
    }
    if (!stored) return { status: "stale" } as const;
    const result = await reflectRevision(host, target.path, stored.rev);
    if (result.status === "reflection-failed") return { ...result, status: "stored-not-reflected" } as const;
    return result;
}
