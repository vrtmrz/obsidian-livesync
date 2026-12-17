import {
    isLegacyInlineNote,
    readLegacyInlineContent,
    type InlineNoteCandidate,
} from "@vrtmrz/livesync-commonlib/diagnostics";
import type { DocumentID, EntryDoc, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { resolveWithIgnoreKnownError } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { isValidPath } from "@/common/utils";
import { legacyInlineTarget, type LegacyInlineTarget } from "./legacyInlineEvents";

/** The normal file listing deliberately excludes inline documents. Include unresolved leaves as well as winners. */
export async function listLegacyInlineFiles(db: Pick<LiveSyncLocalDB, "getRaw" | "findAllDocNames" | "allDocsRaw">) {
    const targets: LegacyInlineTarget[] = [];
    function collect(doc: InlineNoteCandidate | undefined) {
        if (!doc || !isLegacyInlineNote(doc)) return;
        const target = legacyInlineTarget(doc);
        if (target) targets.push(target);
    }
    async function inspect(keys: string[]) {
        const { rows } = await db.allDocsRaw<EntryDoc>({ keys, include_docs: true, conflicts: true });
        for (const row of rows) {
            if (!row.doc) continue;
            collect(row.doc);
            for (const rev of row.doc._conflicts ?? []) {
                collect(await resolveWithIgnoreKnownError(db.getRaw(row.doc._id, { rev }), undefined));
            }
        }
    }
    let keys: string[] = [];
    for await (const id of db.findAllDocNames()) {
        keys.push(id);
        if (keys.length === 100) {
            await inspect(keys);
            keys = [];
        }
    }
    if (keys.length) await inspect(keys);
    return targets;
}

/**
 * Convert one still-live revision with its original timestamps. A bodyless deletion
 * retains its missing-content marker. A concurrent edit refuses the exact-base write.
 */
export async function convertLegacyInlineFile(
    db: Pick<LiveSyncLocalDB, "getRaw" | "putDBEntryWithLiveBaseRevision">,
    paths: { path2id(path: FilePathWithPrefix): Promise<DocumentID> },
    target: LegacyInlineTarget
): Promise<"converted" | "stale" | "identity-mismatch" | "failed"> {
    const { id, revision, path } = target;
    const source = await resolveWithIgnoreKnownError(db.getRaw(id, { rev: revision }), undefined);
    if (!source || !isLegacyInlineNote(source) || legacyInlineTarget(source)?.path !== path) return "stale";
    if (!isValidPath(path) || (await paths.path2id(path)) !== id) return "identity-mismatch";
    const winner = await resolveWithIgnoreKnownError(db.getRaw(id, { conflicts: true }), undefined);
    if (!winner || (winner._rev !== revision && !winner._conflicts?.includes(revision))) return "stale";
    const content = readLegacyInlineContent(source);
    const data = content ?? new Blob([], { type: "application/octet-stream" });
    const result = await db.putDBEntryWithLiveBaseRevision(
        {
            _id: id,
            path,
            ctime: source.ctime,
            mtime: source.mtime,
            deleted: source.deleted,
            ...(content === undefined && { hasRetainedContent: false as const }),
            type: "newnote",
            datatype: "newnote",
            data,
            size: data.size,
            children: [],
            eden: {},
        },
        revision
    );
    return result && result.ok ? "converted" : "failed";
}
