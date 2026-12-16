import { isLegacyInlineNote, readLegacyInlineContent } from "@vrtmrz/livesync-commonlib/diagnostics";
import type { DocumentID, EntryDoc, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { isNotFoundError } from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { isValidPath } from "@/common/utils";
import { legacyInlineTarget, type LegacyInlineTarget } from "./legacyInlineEvents";

type ReadDatabase = Pick<LiveSyncLocalDB, "getRaw" | "findAllDocNames" | "allDocsRaw">;
type WriteDatabase = Pick<LiveSyncLocalDB, "getRaw" | "putDBEntryWithLiveBaseRevision">;

async function readExact(db: Pick<ReadDatabase, "getRaw">, id: DocumentID, rev?: string) {
    try {
        return await db.getRaw(id, rev ? { rev } : { conflicts: true });
    } catch (error) {
        if (isNotFoundError(error)) return;
        throw error;
    }
}

/** The normal file listing deliberately excludes inline documents. Include unresolved leaves as well as winners. */
export async function listLegacyInlineFiles(db: ReadDatabase) {
    const targets: LegacyInlineTarget[] = [];
    async function inspect(keys: string[]) {
        const { rows } = await db.allDocsRaw<EntryDoc>({ keys, include_docs: true, conflicts: true });
        for (const row of rows) {
            if (!row.doc) continue;
            const target = legacyInlineTarget(row.doc);
            if (target) targets.push(target);
            for (const rev of row.doc._conflicts ?? []) {
                const conflict = legacyInlineTarget(await readExact(db, row.doc._id, rev));
                if (conflict) targets.push(conflict);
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

export async function convertLegacyInlineFile(
    db: WriteDatabase,
    paths: { path2id(path: FilePathWithPrefix): Promise<DocumentID> },
    target: LegacyInlineTarget
): Promise<"converted" | "stale" | "identity-mismatch" | "failed"> {
    const { id, revision, path } = target;
    const source = await readExact(db, id, revision);
    if (!isLegacyInlineNote(source) || legacyInlineTarget(source)?.path !== path) return "stale";
    if (!isValidPath(path) || (await paths.path2id(path)) !== id) return "identity-mismatch";
    const winner = await readExact(db, id);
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
