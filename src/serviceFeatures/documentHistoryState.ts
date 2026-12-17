import type { FilePath, FilePathWithPrefix, MetaEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { FileReflectionProvenance } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileReflectionProvenance";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import { getPathNormalizationVersion, normalisePathForIdentity } from "@vrtmrz/livesync-commonlib/settings";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";
import { isDeletedEntry, isConflictError } from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";
import { isValidPath } from "@/common/utils";
import { restoreDocumentHistoryRevision, type DocumentHistoryRestorationCore } from "./documentHistoryRestoration";
import { storeHistoricalDeletion, type DeletionDatabase } from "./documentHistoryDeletion";

/** Identity and deletion state shown when the user selected the revision. */
export type HistorySelection = { revision: string; deleted: boolean };
type ConfirmTarget = (path: FilePath) => Promise<boolean>;
type Services = NecessaryServices<"path" | "setting", "fileHandler" | "storageAccess" | "databaseFileAccess">;
type HistoryStateHost = {
    services: {
        path: Pick<Services["services"]["path"], "path2id">;
        setting: Pick<Services["services"]["setting"], "currentSettings">;
    };
    serviceModules: {
        fileHandler: Pick<Services["serviceModules"]["fileHandler"], "dbToStorageWithSpecificRev">;
        databaseFileAccess: Pick<
            Services["serviceModules"]["databaseFileAccess"],
            "fetchEntryMeta" | "readRevisionPath"
        >;
        storageAccess: Pick<
            Services["serviceModules"]["storageAccess"],
            "isExistsIncludeHidden" | "readHiddenFileBinary" | "getStub"
        >;
    };
    provenance: Pick<FileReflectionProvenance, "get">;
};

/**
 * Check what actually reached the Vault. For a file, the provenance record must match
 * both the applied revision and the bytes on disk. A deletion requires an absent
 * Vault path and a cleared provenance record.
 */
async function verifyHistoryReflection(host: HistoryStateHost, path: FilePath, rev: string, deleted: boolean) {
    const { storageAccess } = host.serviceModules;
    const exists = await storageAccess.isExistsIncludeHidden(path);
    const version = getPathNormalizationVersion(host.services.setting.currentSettings());
    const key = normalisePathForIdentity(path, version) as FilePath;
    if (deleted) return !exists && (await host.provenance.get(key)) === undefined;
    if (!exists) return false;
    const bytes = await storageAccess.readHiddenFileBinary(path);
    const hash = await computeFileContentHash(new Blob([bytes]));
    const recorded = await host.provenance.get(key);
    return recorded?.revision === rev && recorded.contentSize === bytes.byteLength && recorded.contentHash === hash;
}

/**
 * Ask about the exact stored spelling after resolving the Vault identity. Check again
 * after the prompt because sync may move the file or a folder may occupy the path.
 * Omitting `rev` follows the winner at confirmation time for a new successor.
 */
async function confirmTarget(
    host: HistoryStateHost,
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

/** Apply this exact leaf. Return its revision even when reflection or verification fails. */
async function reflectRevision(host: HistoryStateHost, path: FilePath, revision: string, deleted: boolean) {
    try {
        if (
            (await host.serviceModules.fileHandler.dbToStorageWithSpecificRev(path, revision, true)) &&
            (await verifyHistoryReflection(host, path, revision, deleted))
        ) {
            return { status: "applied", path, revision } as const;
        }
    } catch (cause) {
        return { status: "unconfirmed", revision, cause } as const;
    }
    return { status: "unconfirmed", revision } as const;
}

/**
 * Reflect a selected live leaf to the Vault. This updates provenance without writing
 * a new database revision.
 *
 * @param selection - Revision and deletion state displayed by the open dialogue.
 * @param confirm - Prompt for the exact Vault path before applying the selected state.
 * @returns `applied` after Vault and provenance checks, `unconfirmed` if reflection
 * could not be verified, or the reason the operation stopped before reflection.
 */
export async function applyHistoryLeaf(
    host: HistoryStateHost,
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
    return reflectRevision(host, target.path, selection.revision, selection.deleted);
}

/**
 * Replay a historical deletion as a child of the confirmed winner and reflect the new
 * revision. A conflicting write returns `stale`. Once stored, a reflection failure
 * returns `unconfirmed` with the new revision so callers can identify the saved change.
 *
 * @param sourceRevision - Historical deletion supplying the Chunk references and retention marker.
 * @param confirm - Prompt for the current winner's resolved path before creating the successor.
 */
export async function restoreHistoryDeletion(
    host: HistoryStateHost,
    db: DeletionDatabase,
    path: FilePathWithPrefix,
    sourceRevision: string,
    confirm: ConfirmTarget
) {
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
    return reflectRevision(host, target.path, stored.rev, true);
}

/**
 * Restore the selected bytes under the current winner and verify the successor's
 * provenance. Pass through a refused write or failed reflection. If reflection
 * reported success but the Vault bytes cannot be verified, return `unconfirmed`
 * with the revision already written to the database.
 */
export async function restoreHistoryContent(
    host: HistoryStateHost & { serviceModules: DocumentHistoryRestorationCore },
    file: FilePathWithPrefix,
    revision: string
) {
    const result = await restoreDocumentHistoryRevision(host.serviceModules, file, revision, {
        isPathValid: isValidPath,
    });
    if (result.status !== "restored") return result;
    try {
        if (await verifyHistoryReflection(host, result.path, result.revision, false)) return result;
    } catch (cause) {
        return { status: "unconfirmed", revision: result.revision, cause } as const;
    }
    return { status: "unconfirmed", revision: result.revision } as const;
}
