import {
    LOG_LEVEL_NOTICE,
    type DocumentID,
    type FilePathWithPrefix,
    type diff_result,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { DatabaseFileAccess } from "@vrtmrz/livesync-commonlib/compat/interfaces/DatabaseFileAccess";
import type { IPathService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import type { LogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { haveMatchingRevisionPaths } from "@vrtmrz/livesync-commonlib/conflicts";
import { getPathNormalizationVersion, type PathIdentitySettings } from "@vrtmrz/livesync-commonlib/settings";
import { createMergedTextFile } from "@/serviceFeatures/conflictResolution/mergedText";
import { canConcatFilenameConflict } from "./types";

interface ConcatenationDependencies {
    databaseFileAccess: Pick<DatabaseFileAccess, "storeWithBaseRevision" | "storeWithLiveBaseRevision">;
    path: Pick<IPathService, "path2id">;
    currentSettings: () => Partial<PathIdentitySettings>;
    log: LogFunction;
}

async function selectConcatenationTarget(
    dependencies: ConcatenationDependencies,
    filename: FilePathWithPrefix,
    documentId: DocumentID,
    reviewed: diff_result,
    filenameRevision: string | undefined
): Promise<FilePathWithPrefix | undefined> {
    const { left, right } = reviewed;
    const pathVersion = getPathNormalizationVersion(dependencies.currentSettings());
    if (filenameRevision !== undefined) {
        if (!canConcatFilenameConflict(reviewed, pathVersion)) {
            dependencies.log(`Merge: Cannot concatenate this filename conflict for ${filename}`, LOG_LEVEL_NOTICE);
            return undefined;
        }
        const selectedPath = [left, right].find((leaf) => leaf.rev === filenameRevision)?.path;
        if (!selectedPath) {
            dependencies.log(
                `Merge: Choose a displayed revision to name the concatenated file for ${filename}`,
                LOG_LEVEL_NOTICE
            );
            return undefined;
        }
        if (selectedPath !== filename && (await dependencies.path.path2id(selectedPath)) !== documentId) {
            dependencies.log(
                `Saving as '${selectedPath}' would write to a different file under the current settings. Both versions are still available for review.`,
                LOG_LEVEL_NOTICE
            );
            return undefined;
        }
        return selectedPath;
    }

    if (!left.path || !haveMatchingRevisionPaths(left.path, right.path, pathVersion)) {
        dependencies.log(`Merge: Concat both requires matching recorded filenames for ${filename}`, LOG_LEVEL_NOTICE);
        return undefined;
    }
    if (left.path !== filename && (await dependencies.path.path2id(left.path)) !== documentId) {
        return filename;
    }
    return left.path;
}

/** Return the chosen path only after saving a revision containing the combined text. */
export async function storeConcatenatedText(
    dependencies: ConcatenationDependencies,
    filename: FilePathWithPrefix,
    documentId: DocumentID,
    reviewed: diff_result,
    filenameRevision: string | undefined
): Promise<FilePathWithPrefix | undefined> {
    const targetPath = await selectConcatenationTarget(dependencies, filename, documentId, reviewed, filenameRevision);
    if (targetPath === undefined) {
        return undefined;
    }

    const content = reviewed.diff.map(([, fragment]) => fragment).join("");
    const file = createMergedTextFile(targetPath, content);
    const savedRevision =
        filenameRevision === undefined
            ? await dependencies.databaseFileAccess.storeWithBaseRevision(file, undefined)
            : await dependencies.databaseFileAccess.storeWithLiveBaseRevision(file, reviewed.left.rev);
    if (savedRevision === false) {
        dependencies.log(`Could not save the combined text for '${targetPath}'.`, LOG_LEVEL_NOTICE);
        return undefined;
    }
    return targetPath;
}
