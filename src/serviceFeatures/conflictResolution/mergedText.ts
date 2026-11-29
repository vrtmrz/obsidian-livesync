import type { FilePathWithPrefix, UXFileInfo } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { createTextBlob } from "@vrtmrz/livesync-commonlib/compat/common/utils";

export function getConflictFilename(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
}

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
