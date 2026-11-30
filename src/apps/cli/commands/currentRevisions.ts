import type { MetaEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isDeletedEntry, isTombstoneRevision } from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";

/** A logical deletion remains a selectable file revision while another live branch exists. */
export function isFileMissing(entry: MetaEntry): boolean {
    if (isTombstoneRevision(entry)) return true;
    return isDeletedEntry(entry) && !entry._conflicts?.length;
}

/** A selected revision is resolved when it is the sole remaining branch, including a logical deletion. */
export function isSoleCurrentRevision(entry: MetaEntry, revision: string): boolean {
    return !isTombstoneRevision(entry) && entry._rev === revision && !entry._conflicts?.length;
}
