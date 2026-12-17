import type { LegacyInlineNote } from "@vrtmrz/livesync-commonlib/diagnostics";
import {
    expandDocumentIDPrefix,
    id2path_base,
    isFilePath,
    isDisallowedVaultPathScheme,
} from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import { parseFilePath } from "@vrtmrz/livesync-commonlib/storage";
import type { DocumentID, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";

/** Original file identity and the exact leaf requested by a conversion action. */
export type LegacyInlineTarget = { id: DocumentID; path: FilePathWithPrefix; revision: string };
/** Resolve an inline document to an actionable Vault file, including older records with only an ID. */
export function legacyInlineTarget(doc: LegacyInlineNote): LegacyInlineTarget | undefined {
    if (doc._deleted) return;
    if (!doc.path && expandDocumentIDPrefix(doc._id)[0]) return;
    const path = doc.path ?? id2path_base(doc._id);
    if (!path || !isFilePath(path) || isDisallowedVaultPathScheme(path)) return;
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
