import {
    CANCELLED,
    LEAVE_TO_SUBSEQUENT,
    type diff_result,
    type FilePathWithPrefix,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { PathNormalizationVersion } from "@vrtmrz/livesync-commonlib/settings";
import { hasSameParentFilenameCaseConflict } from "@vrtmrz/livesync-commonlib/conflicts";

export const POSTPONED = Symbol("postponed");

export type ConcatFilenameConflictResult = {
    readonly concatWithFilenameFrom: string;
};

export type MergeDialogResult =
    | typeof CANCELLED
    | typeof POSTPONED
    | typeof LEAVE_TO_SUBSEQUENT
    | ConcatFilenameConflictResult
    | string;

/** Whether both leaves have the stored plain-text inputs required for concatenation. */
export function canConcatFilenameConflict(diff: diff_result, version: PathNormalizationVersion = 0): boolean {
    const { left, right } = diff;
    if (!hasSameParentFilenameCaseConflict(left.path, right.path, version)) {
        return false;
    }
    if (left.deleted || right.deleted || left.datatype !== "plain" || right.datatype !== "plain") {
        return false;
    }
    return left.data !== right.data;
}

export interface ConflictResolveDialogue {
    open(): void;
    waitForResult(): Promise<MergeDialogResult>;
}

export type ConflictResolveDialogueFactory = (
    filename: FilePathWithPrefix,
    conflictCheckResult: diff_result
) => ConflictResolveDialogue;
