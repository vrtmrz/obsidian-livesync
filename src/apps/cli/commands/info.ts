import { ContentReadError } from "@vrtmrz/livesync-commonlib/compat/common/LSError";
import type { FilePathWithPrefix, MetaEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    isDeletedEntry,
    isTombstoneRevision,
    tryGetFilePath,
} from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";
import { isErrorOfMissingDoc } from "@vrtmrz/livesync-commonlib/compat/pouchdb/utils_couchdb";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";
import { path } from "@vrtmrz/livesync-commonlib/node";
import { writeStderrLine, writeStdoutLine } from "@/apps/cli/cliOutput";
import type { CLICommandContext, CLIOptions } from "./types";
import { toDatabaseRelativePath } from "./utils";
import { isFileMissing } from "./currentRevisions";

type ConflictCandidate = {
    revision: string;
    path: string | null;
    deleted?: true;
};

/**
 * Describe an `info` candidate so its full revision ID can be passed to `resolve`.
 * Show the Vault path recorded on this revision, or null when no path was recorded.
 */
function describeCandidate(revision: string, entry: MetaEntry): ConflictCandidate {
    const storedPath = tryGetFilePath(entry);
    const candidate: ConflictCandidate = {
        revision,
        path: storedPath ? splitDocumentPath(parseDocumentPath(storedPath)).path : null,
    };
    // A LiveSync deletion can be kept with `resolve`. CouchDB uses `_deleted` to mark a tombstone.
    if (!isTombstoneRevision(entry) && isDeletedEntry(entry)) {
        candidate.deleted = true;
    }
    return candidate;
}

async function readConflictCandidates(
    database: Pick<LiveSyncLocalDB, "getRaw">,
    current: MetaEntry & PouchDB.Core.GetMeta
): Promise<ConflictCandidate[]> {
    const others = current._conflicts ?? [];
    if (others.length === 0) return [];

    async function readCandidate(revision: string): Promise<ConflictCandidate> {
        try {
            return describeCandidate(revision, await database.getRaw<MetaEntry>(current._id, { rev: revision }));
        } catch (error) {
            // Keep the listed revision ID visible even if its metadata has since disappeared.
            if (isErrorOfMissingDoc(error)) return { revision, path: null };
            throw new ContentReadError({
                documentId: current._id,
                revision,
                resources: ["local-database"],
                cause: error,
            });
        }
    }

    return [describeCandidate(current._rev, current), ...(await Promise.all(others.map(readCandidate)))];
}

/** Write file metadata and the recorded name of each conflict candidate to stdout. Return false for a missing file. */
export async function runInfoCommand(
    options: Pick<CLIOptions, "commandArgs">,
    context: Pick<CLICommandContext, "core" | "vaultPath">
): Promise<boolean> {
    if (options.commandArgs.length < 1) {
        throw new Error("info requires one argument: <path>");
    }
    const { core, vaultPath } = context;
    const { standardIo } = core.services.context;
    const { databaseFileAccess } = core.serviceModules;
    const { localDatabase } = core.services.database;
    const targetPath = toDatabaseRelativePath(options.commandArgs[0], vaultPath) as FilePathWithPrefix;
    const currentMeta = await databaseFileAccess.fetchEntryMeta(targetPath, undefined, true);
    if (currentMeta === false) {
        writeStderrLine(standardIo, `[Info] File not found: ${targetPath}`);
        return false;
    }

    const current = await localDatabase
        .getRaw<MetaEntry>(currentMeta._id, { conflicts: true, revs_info: true })
        .catch((error) => {
            if (isErrorOfMissingDoc(error)) {
                return undefined;
            }
            throw error;
        });
    if (!current || isFileMissing(current)) {
        writeStderrLine(standardIo, `[Info] File not found: ${targetPath}`);
        return false;
    }

    const conflicts = current._conflicts ?? [];
    const docPath = splitDocumentPath(parseDocumentPath(tryGetFilePath(current) || currentMeta.path)).path;
    const children = current.children ?? [];
    const pastRevisions = (current._revs_info ?? [])
        .filter(({ rev, status }) => rev && rev !== current._rev && status === "available")
        .map(({ rev }) => rev);
    const out = {
        id: current._id,
        revision: current._rev,
        conflicts: conflicts.length > 0 ? conflicts.join("\n           ") : "N/A",
        filename: path.basename(docPath),
        path: docPath,
        size: current.size,
        revisions: pastRevisions.length > 0 ? pastRevisions : ["N/A"],
        chunks: children.length,
        children,
        conflictCandidates: await readConflictCandidates(localDatabase, current),
    };
    writeStdoutLine(standardIo, JSON.stringify(out, null, 2));
    return true;
}
