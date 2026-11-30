import type { DocumentID, FilePathWithPrefix, diff_result } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { DatabaseFileAccess } from "@vrtmrz/livesync-commonlib/compat/interfaces/DatabaseFileAccess";
import type { IPathService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { getPathNormalizationVersion, type PathIdentitySettings } from "@vrtmrz/livesync-commonlib/settings";
import { areRecordedRevisionPathsEquivalent } from "@/serviceFeatures/conflictResolution/revisionPaths";
import { createMergedTextFile } from "@/serviceFeatures/conflictResolution/mergedText";
import { canConcatFilenameConflict } from "./types";

/** Services needed to validate a destination and store the reviewed text. */
export interface ConcatenationDependencies {
    databaseFileAccess: Pick<DatabaseFileAccess, "storeWithBaseRevision" | "storeWithLiveBaseRevision">;
    path: Pick<IPathService, "path2id">;
    currentSettings: () => Partial<PathIdentitySettings>;
}

/** Fixed save and target states used to distinguish path selection from a completed write. */
export const ConcatenationStatuses = {
    TARGET: {
        SELECTED: "selected",
        MATCHING_PATHS_REQUIRED: "matching-paths-required",
        UNSUPPORTED_CONFLICT: "unsupported-conflict",
        FILENAME_REVISION_UNAVAILABLE: "filename-revision-unavailable",
        DIFFERENT_DOCUMENT: "different-document",
    },
    SAVE: {
        SAVED: "saved",
        DATABASE_WRITE_REFUSED: "database-write-refused",
    },
} as const;

/**
 * Reasons to leave the reviewed revisions available for another choice.
 * - `matching-paths-required` means ordinary concatenation lacks two matching recorded paths.
 * - `unsupported-conflict` means the displayed pair cannot be combined under a chosen filename.
 * - `filename-revision-unavailable` means the requested revision supplies no name from the displayed pair.
 * - `different-document` includes the chosen path that now identifies another document.
 */
type ConcatenationTargetRefusal =
    | { status: typeof ConcatenationStatuses.TARGET.MATCHING_PATHS_REQUIRED }
    | { status: typeof ConcatenationStatuses.TARGET.UNSUPPORTED_CONFLICT }
    | { status: typeof ConcatenationStatuses.TARGET.FILENAME_REVISION_UNAVAILABLE }
    | { status: typeof ConcatenationStatuses.TARGET.DIFFERENT_DOCUMENT; path: FilePathWithPrefix };

/** A path selected for the write, or the reason to leave both revisions available. */
type ConcatenationTarget =
    | { status: typeof ConcatenationStatuses.TARGET.SELECTED; path: FilePathWithPrefix }
    | ConcatenationTargetRefusal;

/** Report a selection refusal, or the attempted path when the database rejected the write. */
export type ConcatenationSaveRefusal =
    | ConcatenationTargetRefusal
    | { status: typeof ConcatenationStatuses.SAVE.DATABASE_WRITE_REFUSED; path: FilePathWithPrefix };

/** Only a saved revision permits retirement of the reviewed right revision. */
type StoreConcatenatedTextResult =
    | ConcatenationSaveRefusal
    | { status: typeof ConcatenationStatuses.SAVE.SAVED; path: FilePathWithPrefix };

/**
 * Select the path under the current settings before writing.
 * Ordinary concatenation can use the lookup path if the recorded path identifies another document.
 * A filename chosen explicitly must still identify the document being resolved.
 */
async function selectConcatenationTarget(
    dependencies: ConcatenationDependencies,
    filename: FilePathWithPrefix,
    documentId: DocumentID,
    reviewed: diff_result,
    filenameRevision: string | undefined
): Promise<ConcatenationTarget> {
    const { left, right } = reviewed;
    const settings = dependencies.currentSettings();
    let targetPath: FilePathWithPrefix;
    if (filenameRevision === undefined) {
        // This comparison validates the configured version even if either path is missing.
        const pathsAreEquivalent = areRecordedRevisionPathsEquivalent(left.path, right.path, settings);
        if (!left.path || !pathsAreEquivalent) {
            return { status: ConcatenationStatuses.TARGET.MATCHING_PATHS_REQUIRED };
        }
        targetPath = left.path;
    } else {
        const pathVersion = getPathNormalizationVersion(settings);
        if (!canConcatFilenameConflict(reviewed, pathVersion)) {
            return { status: ConcatenationStatuses.TARGET.UNSUPPORTED_CONFLICT };
        }
        const selectedPath = [left, right].find((leaf) => leaf.rev === filenameRevision)?.path;
        if (!selectedPath) {
            return { status: ConcatenationStatuses.TARGET.FILENAME_REVISION_UNAVAILABLE };
        }
        targetPath = selectedPath;
    }

    // The lookup already identifies this document. Derive an ID only for a different spelling.
    if (targetPath === filename) {
        return { status: ConcatenationStatuses.TARGET.SELECTED, path: filename };
    }
    const targetDocumentId = await dependencies.path.path2id(targetPath);
    if (targetDocumentId === documentId) {
        return { status: ConcatenationStatuses.TARGET.SELECTED, path: targetPath };
    }

    // Ordinary concatenation can keep the lookup path. An explicit filename must be honoured.
    if (filenameRevision === undefined) {
        return { status: ConcatenationStatuses.TARGET.SELECTED, path: filename };
    }
    return { status: ConcatenationStatuses.TARGET.DIFFERENT_DOCUMENT, path: targetPath };
}

/**
 * Store the reviewed diff fragments in their displayed order.
 * Omitting `filenameRevision` uses the current database winner as the parent.
 * Choosing a filename uses the displayed left revision as the parent while it remains a live leaf.
 *
 * @returns The saved path, or a refusal for the manual operation to report. I/O failures reject the promise.
 */
export async function storeConcatenatedText(
    dependencies: ConcatenationDependencies,
    filename: FilePathWithPrefix,
    documentId: DocumentID,
    reviewed: diff_result,
    filenameRevision?: string
): Promise<StoreConcatenatedTextResult> {
    const target = await selectConcatenationTarget(dependencies, filename, documentId, reviewed, filenameRevision);
    if (target.status !== ConcatenationStatuses.TARGET.SELECTED) {
        // An unsuitable destination leaves both reviewed revisions available for another choice.
        return target;
    }

    const content = reviewed.diff.map(([, fragment]) => fragment).join("");
    const file = createMergedTextFile(target.path, content);
    let savedRevision: string | false;
    if (filenameRevision === undefined) {
        savedRevision = await dependencies.databaseFileAccess.storeWithBaseRevision(file, undefined);
    } else {
        savedRevision = await dependencies.databaseFileAccess.storeWithLiveBaseRevision(file, reviewed.left.rev);
    }
    if (savedRevision === false) {
        return { status: ConcatenationStatuses.SAVE.DATABASE_WRITE_REFUSED, path: target.path };
    }
    return { status: ConcatenationStatuses.SAVE.SAVED, path: target.path };
}
