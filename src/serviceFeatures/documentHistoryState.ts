import type { FilePath, FilePathWithPrefix, MetaEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { FileReflectionProvenance } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileReflectionProvenance";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { computeFileContentHash } from "@vrtmrz/livesync-commonlib/hashing";
import { getPathNormalizationVersion, normalisePathForIdentity } from "@vrtmrz/livesync-commonlib/settings";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";
import { isValidPath } from "@/common/utils";
import { storeHistoricalDeletion, type DeletionDatabase } from "./documentHistoryDeletion";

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

export async function verifyHistoryReflection(host: HistoryStateHost, path: FilePath, rev: string, deleted: boolean) {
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

export async function applyHistoryLeaf(
    host: HistoryStateHost,
    path: FilePathWithPrefix,
    selection: HistorySelection,
    confirm: ConfirmTarget
) {
    const source = await host.serviceModules.databaseFileAccess.fetchEntryMeta(path, selection.revision, true);
    if (!source || source._rev !== selection.revision || !!(source.deleted || source._deleted) !== selection.deleted) {
        return { status: "stale" } as const;
    }
    const target = await confirmTarget(host, path, source, confirm, selection.revision);
    if (target.status !== "confirmed") return target;
    return reflectRevision(host, target.path, selection.revision, selection.deleted);
}

export async function restoreHistoryDeletion(
    host: HistoryStateHost,
    db: DeletionDatabase,
    path: FilePathWithPrefix,
    sourceRevision: string,
    confirm: ConfirmTarget
) {
    const source = await host.serviceModules.databaseFileAccess.fetchEntryMeta(path, sourceRevision, true);
    if (!source || source._rev !== sourceRevision || !(source.deleted || source._deleted))
        return { status: "stale" } as const;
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
        if ((error as { status?: number })?.status === 409) return { status: "stale" } as const;
        throw error;
    }
    if (!stored) return { status: "stale" } as const;
    return reflectRevision(host, target.path, stored.rev, true);
}
