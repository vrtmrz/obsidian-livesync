import type { AnyEntry, DocumentID, FilePath } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { createDeletedEntry, isDeletedEntry } from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";
import type PouchDB from "pouchdb-core";

export type DeletionDatabase = Pick<LiveSyncLocalDB, "putRaw"> & {
    getRaw(id: DocumentID, options: { rev: string }): Promise<AnyEntry>;
};

/**
 * Write a logical deletion under the confirmed winner. The selected revision supplies
 * the Chunk references and retained-content marker. The winner supplies the path and
 * creation time. A normal PouchDB write refuses a parent that has since advanced.
 */
export async function storeHistoricalDeletion(
    db: DeletionDatabase,
    id: DocumentID,
    revision: string,
    parent: string,
    path: FilePath,
    ctime: number
): Promise<PouchDB.Core.Response | false> {
    const source = await db.getRaw(id, { rev: revision });
    if (!isDeletedEntry(source)) return false;
    if (source.type !== "plain" && source.type !== "newnote") return false;
    return db.putRaw(createDeletedEntry({ ...source, _rev: parent, path, ctime }));
}
