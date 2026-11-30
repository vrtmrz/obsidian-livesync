import type { FilePathWithPrefix, UXFileInfo } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createTextBlob } from "@vrtmrz/livesync-commonlib/compat/common/utils";

/** Return the final path component, preserving the spelling recorded for the revision. */
export function getConflictFilename(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * Prepare generated text for an automatic or manual merge save.
 * Use the encoded body size in bytes and the same current time for creation and modification.
 */
export function createMergedTextFile(path: FilePathWithPrefix, content: string): UXFileInfo {
    const body = createTextBlob(content);
    const now = Date.now();
    return {
        path,
        name: getConflictFilename(path),
        stat: { ctime: now, mtime: now, size: body.size, type: "file" },
        body,
        isInternal: path.startsWith(".") || undefined,
    };
}
