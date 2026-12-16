import { isLegacyInlineNote } from "@vrtmrz/livesync-commonlib/diagnostics";
import { expandDocumentIDPrefix, id2path_base, isFilePath } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import { parseFilePath } from "@vrtmrz/livesync-commonlib/storage";
import type { DocumentID, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";

export type LegacyInlineTarget = { id: DocumentID; path: FilePathWithPrefix; revision: string };
export function legacyInlineTarget(doc: unknown): LegacyInlineTarget | undefined {
    if (!isLegacyInlineNote(doc) || doc._deleted) return;
    if (!doc.path && expandDocumentIDPrefix(doc._id)[0]) return;
    const path = doc.path ?? id2path_base(doc._id);
    if (!path || !isFilePath(path) || /^file:/i.test(path)) return;
    try {
        parseFilePath(path);
    } catch {
        return;
    }
    return { id: doc._id, path, revision: doc._rev };
}

export const EVENT_LEGACY_INLINE_SKIPPED = "legacy-inline-skipped";
export const EVENT_CONVERT_LEGACY_INLINE = "convert-legacy-inline";

declare global {
    interface LSEvents {
        [EVENT_LEGACY_INLINE_SKIPPED]: LegacyInlineTarget;
        [EVENT_CONVERT_LEGACY_INLINE]: LegacyInlineTarget;
    }
}
