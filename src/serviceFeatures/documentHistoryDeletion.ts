import type { AnyEntry, DocumentID, FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type PouchDB from "pouchdb-core";

export type DeletionDatabase = Pick<LiveSyncLocalDB, "putRaw"> & {
    getRaw(id: DocumentID, options: { rev: string }): Promise<AnyEntry>;
};

/** Replay the selected logical deletion on the current winner using its existing Chunk references. */
export async function storeHistoricalDeletion(
    db: DeletionDatabase,
    id: DocumentID,
    revision: string,
    parent: string,
    path: FilePath,
    ctime: number
): Promise<PouchDB.Core.Response | false> {
    const source = await db.getRaw(id, { rev: revision });
    if (!source.deleted && !source._deleted) return false;
    if (source.type !== "plain" && source.type !== "newnote") return false;
    return db.putRaw({ ...source, _rev: parent, path, ctime, mtime: Date.now(), _deleted: false, deleted: true });
}
