import {
    CANCELLED,
    EntryTypes,
    LEAVE_TO_SUBSEQUENT,
    type diff_result,
    type diff_result_leaf,
    type FilePathWithPrefix,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { PathNormalizationVersion } from "@vrtmrz/livesync-commonlib/settings";
import { hasSameParentFilenameCaseConflict } from "@vrtmrz/livesync-commonlib/conflicts";

/** Defer automatic dialogues for this file until review resumes or the conflict clears. */
export const POSTPONED = Symbol("postponed");

/** Use the filename recorded on this displayed revision and keep the displayed left revision as the parent. */
export type ConcatFilenameConflictResult = {
    readonly concatWithFilenameFrom: string;
};

/**
 * The choice returned by a conflict dialogue and consumed by manual conflict resolution.
 * - `CANCELLED` closes the comparison without applying a choice, including when superseded.
 * - `POSTPONED` defers automatic dialogues for this file.
 * - `LEAVE_TO_SUBSEQUENT` requests ordinary concatenation.
 * - A filename choice requests concatenation under the name recorded on the selected revision.
 * - A string identifies the displayed revision to retire.
 */
export type MergeDialogResult =
    | typeof CANCELLED
    | typeof POSTPONED
    | typeof LEAVE_TO_SUBSEQUENT
    | ConcatFilenameConflictResult
    | string;

function isLivePlainTextLeaf(leaf: diff_result_leaf): boolean {
    return !leaf.deleted && leaf.datatype === EntryTypes.NOTE_PLAIN;
}

/** Whether two live plain-text leaves differ in content and in filename case within the same parent. */
export function canConcatFilenameConflict(diff: diff_result, version: PathNormalizationVersion = 0): boolean {
    const { left, right } = diff;
    if (!hasSameParentFilenameCaseConflict(left.path, right.path, version)) {
        return false;
    }
    if (!isLivePlainTextLeaf(left) || !isLivePlainTextLeaf(right)) {
        return false;
    }
    return left.data !== right.data;
}

export interface ConflictResolveDialogue {
    open(): void;
    /** Resolve when the dialogue produces a choice or closes. */
    waitForResult(): Promise<MergeDialogResult>;
}

export type ConflictResolveDialogueFactory = (
    filename: FilePathWithPrefix,
    conflictCheckResult: diff_result
) => ConflictResolveDialogue;
