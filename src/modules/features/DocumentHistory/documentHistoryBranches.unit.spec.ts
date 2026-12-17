import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import type { DocumentID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { expect, it } from "vitest";
import { readHistoryBranches } from "./documentHistoryBranches";

PouchDB.plugin(MemoryAdapter);

it("keeps the winner and both competing histories in their own order with their shared ancestor", async () => {
    const db = new PouchDB("history-branches", { adapter: "memory" });
    const id = "note.md" as DocumentID;
    try {
        const base = await db.put({ _id: id, mtime: 1 });
        for (const [name, count] of [
            ["winner", 3],
            ["other", 2],
            ["third", 1],
        ] as const) {
            const ids = [base.rev.split("-")[1]];
            for (let i = 1; i <= count; i++) {
                ids.unshift(name + i);
                await db.bulkDocs(
                    [{ _id: id, _rev: ids.length + "-" + ids[0], _revisions: { start: ids.length, ids }, mtime: i }],
                    { new_edits: false }
                );
            }
        }
        const branches = await readHistoryBranches(
            { getRaw: db.get.bind(db), allDocsRaw: db.allDocs.bind(db) } as unknown as LiveSyncLocalDB,
            id
        );
        expect(branches[0].head).toBe("4-winner3");
        expect(Object.fromEntries(branches.map((b) => [b.head, b.revisions.map((r) => r.rev)]))).toEqual({
            "4-winner3": ["4-winner3", "3-winner2", "2-winner1", base.rev],
            "3-other2": ["3-other2", "2-other1", base.rev],
            "2-third1": ["2-third1", base.rev],
        });
    } finally {
        await db.destroy();
    }
});

it("can browse the available parent when the current winner is a tombstone", async () => {
    const db = new PouchDB("history-tombstone", { adapter: "memory" });
    const id = "deleted.md" as DocumentID;
    try {
        const base = await db.put({ _id: id });
        const deletion = await db.remove(id, base.rev);
        const [branch] = await readHistoryBranches(
            { getRaw: db.get.bind(db), allDocsRaw: db.allDocs.bind(db) } as unknown as LiveSyncLocalDB,
            id
        );
        expect(branch.revisions.map((r) => r.rev)).toEqual([deletion.rev, base.rev]);
    } finally {
        await db.destroy();
    }
});
