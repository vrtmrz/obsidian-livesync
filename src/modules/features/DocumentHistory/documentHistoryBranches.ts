import type { DocumentID, LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { isErrorOfMissingDoc } from "@vrtmrz/livesync-commonlib/compat/pouchdb/utils_couchdb";
import type PouchDB from "pouchdb-core";

export type HistoryBranch = {
    head: string;
    mtime?: number;
    revisions: PouchDB.Core.RevisionInfo[];
};

async function readHistoryWinner(db: Pick<LiveSyncLocalDB, "getRaw" | "allDocsRaw">, id: DocumentID) {
    const options = { conflicts: true, revs_info: true };
    return db.getRaw<LoadedEntry>(id, options).catch(async (error: unknown) => {
        if (!isErrorOfMissingDoc(error)) throw error;
        // A normal get hides a PouchDB tombstone. The keyed index still identifies it.
        const row = (await db.allDocsRaw({ keys: [id] })).rows[0];
        if (!row?.value?.deleted) throw error;
        return db.getRaw<LoadedEntry>(id, { ...options, rev: row.value.rev });
    });
}

/** Return the winner first, followed by readable conflict heads and the available ancestors of each. */
export async function readHistoryBranches(
    db: Pick<LiveSyncLocalDB, "getRaw" | "allDocsRaw">,
    id: DocumentID
): Promise<HistoryBranch[]> {
    const winner = await readHistoryWinner(db, id);
    function branch(doc: typeof winner): HistoryBranch {
        return {
            head: doc._rev,
            mtime: doc.mtime,
            revisions: doc._revs_info?.filter((revision) => revision.status === "available") ?? [],
        };
    }
    const others = await Promise.all(
        (winner._conflicts ?? []).map(async (rev) => {
            try {
                return branch(await db.getRaw<LoadedEntry>(id, { rev, revs_info: true }));
            } catch (error) {
                if (!isErrorOfMissingDoc(error)) throw error;
                return undefined;
            }
        })
    );
    return [branch(winner), ...others.filter((entry): entry is HistoryBranch => entry !== undefined)];
}
