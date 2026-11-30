import {
    MISSING_OR_ERROR,
    type FilePathWithPrefix,
    type MetaEntry,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isFileMissing, isSoleCurrentRevision } from "./currentRevisions";
import { writeStderrLine } from "@/apps/cli/cliOutput";
import type { CLICommandContext, CLIOptions } from "./types";
import { toDatabaseRelativePath } from "./utils";

/**
 * Keep the requested revision and retire the other conflict candidates.
 * Return true once the database confirms the choice, even if the Vault file could not be updated.
 */
export async function runResolveCommand(
    options: Pick<CLIOptions, "commandArgs">,
    context: Pick<CLICommandContext, "core" | "vaultPath">
): Promise<boolean> {
    if (options.commandArgs.length < 2) {
        throw new Error("resolve requires two arguments: <path> <revision-to-keep>");
    }
    const { core, vaultPath } = context;
    const { standardIo } = core.services.context;
    const targetPath = toDatabaseRelativePath(options.commandArgs[0], vaultPath) as FilePathWithPrefix;
    const revisionToKeep = options.commandArgs[1].trim();
    if (revisionToKeep === "") {
        throw new Error("resolve requires a non-empty revision-to-keep");
    }

    const entry = await core.serviceModules.databaseFileAccess.fetchEntryMeta(targetPath, undefined, true);
    if (!entry) {
        writeStderrLine(standardIo, `[Info] File not found: ${targetPath}`);
        return false;
    }

    const readCurrentRevisions = async () => {
        try {
            return await core.services.database.localDatabase.getRaw<MetaEntry>(entry._id, { conflicts: true });
        } catch (error) {
            writeStderrLine(standardIo, `[Error] Could not read the current revisions for ${targetPath}.`, error);
            return undefined;
        }
    };
    const current = await readCurrentRevisions();
    if (!current) {
        return false;
    }
    if (isSoleCurrentRevision(current, revisionToKeep)) {
        writeStderrLine(standardIo, `[Command] resolve ${targetPath} keep ${revisionToKeep} (already resolved)`);
        return true;
    }
    if (isFileMissing(current)) {
        writeStderrLine(standardIo, `[Info] File not found: ${targetPath}`);
        return false;
    }
    const candidateRevisions = [current._rev, ...(current._conflicts ?? [])];
    if (!candidateRevisions.includes(revisionToKeep)) {
        writeStderrLine(standardIo, `[Info] Revision not found for ${targetPath}: ${revisionToKeep}`);
        return false;
    }

    writeStderrLine(standardIo, `[Command] resolve ${targetPath} keep ${revisionToKeep}`);
    let resolutionInterrupted = false;
    try {
        for (const revision of candidateRevisions) {
            if (revision === revisionToKeep) {
                continue;
            }
            const result = await core.services.conflict.resolveByDeletingRevision(targetPath, revision, "CLI");
            if (result === MISSING_OR_ERROR) {
                resolutionInterrupted = true;
                break;
            }
        }
    } catch (error) {
        resolutionInterrupted = true;
        writeStderrLine(standardIo, `[Notice] Resolution was interrupted for ${targetPath}.`, error);
    }

    const remaining = await readCurrentRevisions();
    if (!remaining) {
        return false;
    }
    if (isSoleCurrentRevision(remaining, revisionToKeep)) {
        if (resolutionInterrupted) {
            writeStderrLine(
                standardIo,
                `[Notice] The database kept revision ${revisionToKeep} for ${targetPath}. The Vault file may still show an earlier version.`
            );
        }
        return true;
    }
    writeStderrLine(
        standardIo,
        `[Info] Could not resolve ${targetPath} to ${revisionToKeep}. Check the revisions with 'info'.`
    );
    return false;
}
