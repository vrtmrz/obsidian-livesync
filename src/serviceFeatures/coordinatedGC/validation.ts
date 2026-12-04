import { isMetadataChunkId } from "@vrtmrz/livesync-commonlib/compat/common/typeUtils";
import { isNonEmptyString, isNonNegativeSafeInteger } from "@vrtmrz/livesync-commonlib/compat/common/utils.type";

export { isNonEmptyString, isNonNegativeSafeInteger };
export { isPositiveSafeInteger, isRecord } from "@vrtmrz/livesync-commonlib/compat/common/utils.type";

export function compareCodeUnits(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

/** The cursor accepted by the local observation store. */
export function isLocalObservationSequence(value: unknown): value is string | number {
    return isNonEmptyString(value) || isNonNegativeSafeInteger(value);
}

/** Verify that every entry names a Chunk, including for a valid empty reference list. */
export function isMetadataChunkList(value: unknown): value is readonly string[] {
    return Array.isArray(value) && value.every(isMetadataChunkId);
}
