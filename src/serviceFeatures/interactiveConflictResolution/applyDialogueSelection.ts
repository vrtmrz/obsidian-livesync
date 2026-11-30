import {
    LEAVE_TO_SUBSEQUENT,
    LOG_LEVEL_NOTICE,
    LOG_LEVEL_VERBOSE,
    MISSING_OR_ERROR,
    type DocumentID,
    type FilePathWithPrefix,
    type diff_result,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { IConflictService } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { ContentReadError } from "@vrtmrz/livesync-commonlib/replication";
import { isNonNullObject } from "@/common/core/isNonNullObject";
import type { LogFunction } from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import {
    type ConcatenationDependencies,
    ConcatenationStatuses,
    type ConcatenationSaveRefusal,
    storeConcatenatedText,
} from "./storeConcatenatedText";
import type { ConcatFilenameConflictResult, MergeDialogResult } from "./types";

interface ApplyDialogueSelectionDependencies extends ConcatenationDependencies {
    readonly conflict: Pick<IConflictService, "resolveByDeletingRevision">;
    readonly log: LogFunction;
}

function isConcatFilenameConflictResult(result: MergeDialogResult): result is ConcatFilenameConflictResult {
    return isNonNullObject(result) && typeof result.concatWithFilenameFrom === "string";
}

function isRevisionInReviewedPair(revision: string, reviewed: diff_result): boolean {
    return revision === reviewed.left.rev || revision === reviewed.right.rev;
}

function getConcatenationRefusalMessage(refusal: ConcatenationSaveRefusal, filename: FilePathWithPrefix): string {
    switch (refusal.status) {
        case ConcatenationStatuses.TARGET.MATCHING_PATHS_REQUIRED:
            return `Merge: Concat both requires matching recorded filenames for ${filename}`;
        case ConcatenationStatuses.TARGET.UNSUPPORTED_CONFLICT:
            return `Merge: Cannot concatenate this filename conflict for ${filename}`;
        case ConcatenationStatuses.TARGET.FILENAME_REVISION_UNAVAILABLE:
            return `Merge: Choose a displayed revision to name the concatenated file for ${filename}`;
        case ConcatenationStatuses.TARGET.DIFFERENT_DOCUMENT:
            return `Saving as '${refusal.path}' would write to a different file under the current settings. Both versions are still available for review.`;
        case ConcatenationStatuses.SAVE.DATABASE_WRITE_REFUSED:
            return `Could not save the combined text for '${refusal.path}'.`;
    }
}

/** Save concatenated text or apply a selected revision after the displayed pair has been revalidated. */
export async function applyDialogueSelection(
    dependencies: ApplyDialogueSelectionDependencies,
    filename: FilePathWithPrefix,
    documentId: DocumentID,
    reviewed: diff_result,
    selection: MergeDialogResult
): Promise<boolean> {
    if (selection === LEAVE_TO_SUBSEQUENT) {
        return await applyConcatenation(dependencies, filename, documentId, reviewed);
    }
    if (isConcatFilenameConflictResult(selection)) {
        return await applyConcatenation(
            dependencies,
            filename,
            documentId,
            reviewed,
            selection.concatWithFilenameFrom
        );
    }
    if (typeof selection !== "string" || !isRevisionInReviewedPair(selection, reviewed)) {
        const unexpected = typeof selection === "string" ? selection : typeof selection;
        dependencies.log(`Merge: Something went wrong: ${filename}, (${unexpected})`, LOG_LEVEL_NOTICE);
        return false;
    }
    // A direct selection returns the revision to delete.
    const deletionResult = await dependencies.conflict.resolveByDeletingRevision(filename, selection, "UI Selected");
    if (deletionResult === MISSING_OR_ERROR) {
        dependencies.log(`Merge: Something went wrong: ${filename}, (${selection})`, LOG_LEVEL_NOTICE);
        return false;
    }
    return true;
}

/** Save combined text before retiring the reviewed right revision. */
async function applyConcatenation(
    dependencies: ApplyDialogueSelectionDependencies,
    filename: FilePathWithPrefix,
    documentId: DocumentID,
    reviewed: diff_result,
    filenameRevision?: string
): Promise<boolean> {
    const result = await storeConcatenatedText(dependencies, filename, documentId, reviewed, filenameRevision);
    if (result.status !== ConcatenationStatuses.SAVE.SAVED) {
        dependencies.log(getConcatenationRefusalMessage(result, filename), LOG_LEVEL_NOTICE);
        return false;
    }
    // Retiring the right revision also reflects the result to the Vault when it resolves the final conflict.
    const { path: targetPath } = result;

    const deletionResult = await dependencies.conflict
        .resolveByDeletingRevision(filename, reviewed.right.rev, "UI Concatenated")
        .catch((error: unknown) => {
            // The combined text was saved. A local database read can still interrupt cleanup or Vault reflection.
            if (!(error instanceof ContentReadError) || !error.failure.resources.includes("local-database")) {
                throw error;
            }
            dependencies.log(error, LOG_LEVEL_VERBOSE);
            return MISSING_OR_ERROR;
        });
    if (deletionResult === MISSING_OR_ERROR) {
        dependencies.log(
            `The text was combined. However, '${targetPath}' may still show an earlier version. Please check the file and any remaining conflicts.`,
            LOG_LEVEL_NOTICE
        );
        return false;
    }
    return true;
}
