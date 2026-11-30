import type { DocumentID, FilePathWithPrefix, diff_result } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { DatabaseFileAccess } from "@vrtmrz/livesync-commonlib/compat/interfaces/DatabaseFileAccess";
import type { IPathService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { haveMatchingRevisionPaths } from "@vrtmrz/livesync-commonlib/conflicts";
import { getPathNormalizationVersion, type PathIdentitySettings } from "@vrtmrz/livesync-commonlib/settings";
import { createMergedTextFile } from "@/serviceFeatures/conflictResolution/mergedText";
import { canConcatFilenameConflict } from "./types";

interface ConcatenationDependencies {
    databaseFileAccess: Pick<DatabaseFileAccess, "storeWithBaseRevision" | "storeWithLiveBaseRevision">;
    path: Pick<IPathService, "path2id">;
    currentSettings: () => Partial<PathIdentitySettings>;
}

/**
 * Reasons to leave the reviewed revisions available for another choice.
 * - `matching-paths-required` means ordinary concatenation lacks two matching recorded paths.
 * - `unsupported-conflict` means the displayed pair cannot be combined under a chosen filename.
 * - `filename-revision-unavailable` means the requested revision supplies no name from the displayed pair.
 * - `different-document` includes the chosen path that now identifies another document.
 */
type ConcatenationTargetRefusal =
    | { status: "matching-paths-required" }
    | { status: "unsupported-conflict" }
    | { status: "filename-revision-unavailable" }
    | { status: "different-document"; path: FilePathWithPrefix };

/** A path selected for the write, or the reason to leave both revisions available. */
type ConcatenationTarget = { status: "selected"; path: FilePathWithPrefix } | ConcatenationTargetRefusal;

/** Report a selection refusal, or the attempted path when the database rejected the write. */
export type ConcatenationSaveRefusal =
    | ConcatenationTargetRefusal
    | { status: "database-write-refused"; path: FilePathWithPrefix };

/** Only a saved revision permits retirement of the reviewed right revision. */
type StoreConcatenatedTextResult = ConcatenationSaveRefusal | { status: "saved"; path: FilePathWithPrefix };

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
    const pathVersion = getPathNormalizationVersion(dependencies.currentSettings());
    let targetPath: FilePathWithPrefix;
    if (filenameRevision === undefined) {
        if (!left.path || !haveMatchingRevisionPaths(left.path, right.path, pathVersion)) {
            return { status: "matching-paths-required" };
        }
        targetPath = left.path;
    } else {
        if (!canConcatFilenameConflict(reviewed, pathVersion)) {
            return { status: "unsupported-conflict" };
        }
        const selectedPath = [left, right].find((leaf) => leaf.rev === filenameRevision)?.path;
        if (!selectedPath) {
            return { status: "filename-revision-unavailable" };
        }
        targetPath = selectedPath;
    }

    // The lookup already identifies this document. Derive an ID only for a different spelling.
    if (targetPath === filename) {
        return { status: "selected", path: filename };
    }
    const targetDocumentId = await dependencies.path.path2id(targetPath);
    if (targetDocumentId === documentId) {
        return { status: "selected", path: targetPath };
    }

    // Ordinary concatenation can keep the lookup path. An explicit filename must be honoured.
    if (filenameRevision === undefined) {
        return { status: "selected", path: filename };
    }
    return { status: "different-document", path: targetPath };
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
    if (target.status !== "selected") {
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
        return { status: "database-write-refused", path: target.path };
    }
    return { status: "saved", path: target.path };
}
