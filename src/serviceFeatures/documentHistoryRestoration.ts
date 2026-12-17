import type { FilePath, FilePathWithPrefix, LoadedEntry, UXFileInfo } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { readAsBlob } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { DatabaseFileAccess } from "@vrtmrz/livesync-commonlib/compat/interfaces/DatabaseFileAccess";
import type { IFileHandler } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileHandler";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";

export type DocumentHistoryRestorationCore = {
    databaseFileAccess: Pick<
        DatabaseFileAccess,
        "fetchEntry" | "fetchEntryMeta" | "getConflictedRevs" | "storeWithLiveBaseRevision"
    >;
    fileHandler: Pick<IFileHandler, "dbToStorageWithSpecificRev">;
};

export type DocumentHistoryRestorationResult =
    | {
          status: "restored";
          path: FilePath;
          revision: string;
          conflictsRemain: boolean | undefined;
          conflictCheckError?: unknown;
      }
    | { status: "source-unavailable" }
    | { status: "current-unavailable" }
    | { status: "unsupported-path" }
    | { status: "database-write-refused" }
    | { status: "stored-not-reflected"; path: FilePath; revision: string; cause?: unknown };

export type DocumentHistoryRestorationOptions = {
    now?: () => number;
    isPathValid?: (path: FilePath) => boolean;
};

/** A bodyless deletion cannot be restored as content. A retained empty file can. */
export function hasHistoryContent(entry: LoadedEntry | false): entry is LoadedEntry {
    return !!entry && (!entry.deleted || (entry.hasRetainedContent !== false && Number.isFinite(entry.size)));
}

/**
 * Restore historical content as a new child of the current database winner, then reflect
 * that exact new revision to the Vault. The historical revision supplies content, not ancestry.
 */
export async function restoreDocumentHistoryRevision(
    { databaseFileAccess, fileHandler }: DocumentHistoryRestorationCore,
    path: FilePathWithPrefix,
    sourceRevision: string,
    options: DocumentHistoryRestorationOptions = {}
): Promise<DocumentHistoryRestorationResult> {
    const now = options.now ?? Date.now;
    const isPathValid = options.isPathValid ?? (() => true);
    const source = await databaseFileAccess.fetchEntry(path, sourceRevision, true, true);
    if (!hasHistoryContent(source)) {
        return { status: "source-unavailable" };
    }

    const current = await databaseFileAccess.fetchEntryMeta(path, undefined, true);
    if (current === false || !current._rev) {
        return { status: "current-unavailable" };
    }

    const body = readAsBlob(source);
    const { prefix, path: storagePath } = splitDocumentPath(parseDocumentPath(current.path));
    if (prefix !== "" || !isPathValid(storagePath)) {
        return { status: "unsupported-path" };
    }
    const file: UXFileInfo = {
        name: storagePath.split("/").pop() ?? storagePath,
        path: storagePath,
        stat: {
            ctime: current.ctime,
            mtime: now(),
            size: body.size,
            type: "file",
        },
        body,
    };
    const revision = await databaseFileAccess.storeWithLiveBaseRevision(file, current._rev, true);
    if (revision === false) {
        return { status: "database-write-refused" };
    }

    try {
        const reflected = await fileHandler.dbToStorageWithSpecificRev(storagePath, revision, true);
        if (!reflected) {
            return { status: "stored-not-reflected", path: storagePath, revision };
        }
    } catch (cause) {
        return { status: "stored-not-reflected", path: storagePath, revision, cause };
    }

    try {
        const conflictsRemain = (await databaseFileAccess.getConflictedRevs(storagePath)).length > 0;
        return { status: "restored", path: storagePath, revision, conflictsRemain };
    } catch (conflictCheckError) {
        return {
            status: "restored",
            path: storagePath,
            revision,
            conflictsRemain: undefined,
            conflictCheckError,
        };
    }
}
