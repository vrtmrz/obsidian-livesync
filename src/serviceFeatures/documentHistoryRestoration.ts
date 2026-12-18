import type { FileAccessObsidian } from "@/serviceModules/FileAccessObsidian";
import type { FilePath, FilePathWithPrefix, LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { readContent } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";

type HistoryContentHost = NecessaryServices<"path", "databaseFileAccess"> & {
    serviceModules: { vaultAccess: Pick<FileAccessObsidian, "writeVaultEdit"> };
};

export type DocumentHistoryRestorationResult =
    | { status: "restored"; path: FilePath }
    | { status: "source-unavailable" }
    | { status: "current-unavailable" }
    | { status: "unsupported-path" };

/** A bodyless deletion cannot be restored as content. A retained empty file can. */
export function hasHistoryContent(entry: LoadedEntry | false): entry is LoadedEntry {
    return !!entry && (!entry.deleted || (entry.hasRetainedContent !== false && Number.isFinite(entry.size)));
}

/**
 * The current document supplies the destination and the selected revision supplies the bytes.
 * Completion means the Vault write succeeded. The ordinary watcher handles ancestry and conflicts.
 */
export async function restoreDocumentHistoryRevision(
    { services, serviceModules: { databaseFileAccess, vaultAccess } }: HistoryContentHost,
    path: FilePathWithPrefix,
    sourceRevision: string,
    isPathValid: (path: FilePath) => boolean
): Promise<DocumentHistoryRestorationResult> {
    const source = await databaseFileAccess.fetchEntry(path, sourceRevision, true, true);
    if (!hasHistoryContent(source)) return { status: "source-unavailable" };

    const current = await databaseFileAccess.fetchEntryMeta(path, undefined, true);
    if (!current || !current._rev || current._id !== source._id) return { status: "current-unavailable" };

    const { prefix, path: storagePath } = splitDocumentPath(parseDocumentPath(current.path));
    if (prefix || !isPathValid(storagePath) || (await services.path.path2id(storagePath)) !== current._id) {
        return { status: "unsupported-path" };
    }
    await vaultAccess.writeVaultEdit(storagePath, readContent(source));
    return { status: "restored", path: storagePath };
}
