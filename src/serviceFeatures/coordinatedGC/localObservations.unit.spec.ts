import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    isLocalRevisionDescendant,
    readLocalRevisionReferenceObservation,
    readLocalRevisionReferences,
} from "./localObservations";

PouchDB.plugin(MemoryAdapter);

const databases: PouchDB.Database[] = [];

function createDatabase(revsLimit?: number) {
    const db = new PouchDB(`gc-observation-${crypto.randomUUID()}`, { adapter: "memory", revs_limit: revsLimit });
    databases.push(db);
    return db;
}

afterEach(async () => {
    for (const db of databases.splice(0)) {
        await db.destroy();
    }
});

function putRevision(db: PouchDB.Database, id: string, history: string[], body: Record<string, unknown>) {
    return db.bulkDocs(
        [
            {
                ...body,
                _id: id,
                _rev: `${history.length}-${history[0]}`,
                _revisions: { start: history.length, ids: history },
            },
        ],
        { new_edits: false }
    );
}

function metadata(children: string[]) {
    return { type: "plain", path: "different-path.md", children, ctime: 1, mtime: 2, size: 3 };
}

describe("local GC document observations", () => {
    it("proves ancestry through missing bodies and leaves a truncated history unresolved", async () => {
        const db = createDatabase(3);
        const id = "note.md";
        await putRevision(db, id, ["four", "three", "two", "one"], metadata(["h:tip"]));
        await expect(db.get(id, { rev: "3-three" })).rejects.toMatchObject({ status: 404 });
        await expect(isLocalRevisionDescendant(db, id, "3-three", "4-four")).resolves.toBe(true);
        await expect(isLocalRevisionDescendant(db, id, "3-rival", "4-four")).resolves.toBe(false);
        await expect(isLocalRevisionDescendant(db, id, "1-one", "4-four")).resolves.toBeUndefined();
        await expect(isLocalRevisionDescendant(db, id, "2-two", "3-three")).resolves.toBeUndefined();
    });

    it("reads local Metadata by stored ID on all branches, including a deletion, without reading Chunk bodies", async () => {
        const db = createDatabase();
        const id = "i:f:stored-id";
        await putRevision(db, id, ["root"], metadata(["h:root"]));
        await putRevision(db, id, ["rival", "root"], metadata(["h:rival"]));
        await putRevision(db, id, ["discarded", "root"], metadata(["h:discarded"]));
        await putRevision(db, id, ["tombstone", "discarded", "root"], {
            ...metadata(["h:deleted"]),
            _deleted: true,
        });
        await putRevision(db, id, ["winner", "root"], {
            ...metadata(["h:on-demand", "h:embedded", "h:embedded", "h:bad-eden"]),
            eden: { "h:embedded": { data: "", epoch: 1 }, "h:unused": { data: "private" }, "h:bad-eden": {} },
            deleted: true,
        });
        const get = vi.spyOn(db, "get");
        await expect(readLocalRevisionReferences(db, id, "2-rival")).resolves.toEqual(["h:rival"]);
        await expect(readLocalRevisionReferences(db, id, "3-tombstone")).resolves.toEqual(["h:deleted"]);
        await expect(readLocalRevisionReferences(db, id, "2-winner")).resolves.toEqual([
            "h:on-demand",
            "h:embedded",
            "h:bad-eden",
        ]);
        expect(get.mock.calls).toEqual([
            [id, { rev: "2-rival" }],
            [id, { rev: "3-tombstone" }],
            [id, { rev: "2-winner" }],
        ]);
    });

    it("records zero references for bare tombstones and typed or untyped inline Metadata", async () => {
        const db = createDatabase();
        const id = "legacy.md";
        await putRevision(db, id, ["untyped"], { data: "inline" });
        await putRevision(db, id, ["typed", "untyped"], { type: "notes", data: ["more inline"] });
        await putRevision(db, id, ["tombstone", "typed", "untyped"], { _deleted: true });

        for (const rev of ["1-untyped", "2-typed", "3-tombstone"]) {
            await expect(readLocalRevisionReferences(db, id, rev)).resolves.toEqual([]);
        }
    });

    it.each([
        ["legacy.md", "notes"],
        ["i:internal.conf", "internalfile"],
        ["untyped.md", undefined],
    ])("tracks explicit references in compatible Metadata at %s", async (id, type) => {
        const db = createDatabase();
        const stored = await db.put({ _id: id, ...metadata(["h:needed"]), type });

        await expect(readLocalRevisionReferences(db, id, stored.rev)).resolves.toEqual(["h:needed"]);
    });

    it("skips all Chunk bodies, including conflicting, empty, or deleted leaves", async () => {
        const db = createDatabase();
        const id = "h:+decoded-chunk";
        await putRevision(db, id, ["former"], { type: "leaf", data: "old" });
        await putRevision(db, id, ["tombstone", "former"], { type: "leaf", data: "deleted", _deleted: true });
        await putRevision(db, id, ["empty"], { type: "leaf", data: "" });
        await putRevision(db, id, ["other"], { type: "leaf", data: "content" });
        const get = vi.spyOn(db, "get");

        for (const rev of ["1-former", "2-tombstone", "1-empty", "1-other"]) {
            await expect(readLocalRevisionReferences(db, id, rev)).resolves.toBeUndefined();
        }
        expect(get).not.toHaveBeenCalled();
    });

    it("skips known coordination records and packs outside the standalone Chunk namespace", async () => {
        const db = createDatabase();
        const pack = await db.put({ _id: "legacy-pack", type: "chunkpack", data: "unaddressable", children: ["h:a"] });
        const version = await db.put({ _id: "obsydian_livesync_version", type: "versioninfo", version: 1 });
        const get = vi.spyOn(db, "get");

        await expect(readLocalRevisionReferences(db, version.id, version.rev)).resolves.toBeUndefined();
        await expect(readLocalRevisionReferences(db, pack.id, pack.rev)).resolves.toBeUndefined();
        expect(get).toHaveBeenCalledExactlyOnceWith(pack.id, { rev: pack.rev });
    });

    it.each([
        ["bad-child.md", { type: "plain", children: ["ordinary-id"] }],
        ["corrupt-metadata.md", { ...metadata(["h:needed"]), isCorrupted: true }],
        ["unreadable-metadata.md", { ...metadata(["h:needed"]), e_: true }],
        ["f:encrypted-properties", { ...metadata([]), path: "/\\:%=ciphertext" }],
        ["f:encrypted-legacy-path", { ...metadata([]), path: `%${"a".repeat(64)}ciphertext` }],
        [
            "encrypted-eden.md",
            { ...metadata(["h:needed"]), eden: { "h:++encrypted-hkdf": { data: "ciphertext", epoch: 999999 } } },
        ],
        ["unknown.md", { type: "unknown", children: ["h:a"] }],
    ])("rejects malformed or unsupported content at %s", async (id, body) => {
        const db = createDatabase();
        const { rev } = await db.put({ _id: id, ...body });
        await expect(readLocalRevisionReferenceObservation(db, id, rev)).rejects.toThrow();
        await expect(readLocalRevisionReferences(db, id, rev)).resolves.toBeUndefined();
    });

    it("recognises the GC control record and retains file references at the same ID", async () => {
        const db = createDatabase();
        const id = "livesync-gc-control-v1";
        const control = await db.put({
            _id: id,
            version: 1,
            remoteId: "a".repeat(64),
            members: [{ deviceId: "a", databaseId: "db-a" }],
        });
        await expect(readLocalRevisionReferences(db, id, control.rev)).resolves.toBeUndefined();
        const file = await db.put({ _id: id, _rev: control.rev, ...metadata(["h:kept"]) });
        await expect(readLocalRevisionReferences(db, id, file.rev)).resolves.toEqual(["h:kept"]);
    });

    it("leaves compacted references unknown when the exact body was never observed", async () => {
        const db = createDatabase();
        const id = "note.md";
        const ancestor = await db.put({ _id: id, ...metadata(["h:old"]) });
        const leaf = await db.put({ _id: id, _rev: ancestor.rev, ...metadata(["h:current"]) });
        await db.compact();

        await expect(readLocalRevisionReferences(db, id, ancestor.rev)).resolves.toBeUndefined();
        await expect(readLocalRevisionReferences(db, id, leaf.rev)).resolves.toEqual(["h:current"]);
    });

    it("distinguishes an unavailable revision from denied reads and mismatched exact results", async () => {
        const id = "note.md";
        const head = { ...metadata(["h:current"]), _id: id, _rev: "2-head" };
        const get = vi.fn().mockResolvedValue(head);
        const missing = { status: 404, name: "not_found", message: "missing" };
        const denied = { status: 403, name: "forbidden" };

        get.mockRejectedValueOnce(missing);
        await expect(readLocalRevisionReferences({ get }, id, head._rev)).resolves.toBeUndefined();
        get.mockRejectedValueOnce(denied);
        await expect(readLocalRevisionReferences({ get }, id, head._rev)).rejects.toBe(denied);
        get.mockResolvedValueOnce({ ...head, _rev: "2-different" });
        await expect(readLocalRevisionReferences({ get }, id, head._rev)).rejects.toThrow();
        get.mockResolvedValueOnce({ ...head, _id: "other-note.md" });
        await expect(readLocalRevisionReferences({ get }, id, head._rev)).rejects.toThrow();
        get.mockResolvedValueOnce({ ...head, _deleted: "invalid" });
        await expect(readLocalRevisionReferences({ get }, id, head._rev)).rejects.toThrow();
    });

    it("checks cancellation after a pending read before returning any observation", async () => {
        const controller = new AbortController();
        const cancellation = new Error("cancelled");
        const id = "f:note.md";
        const _rev = "1-leaf";
        const get = vi.fn(async () => {
            controller.abort(cancellation);
            return { _id: id, _rev, ...metadata(["h:body"]) };
        });

        await expect(readLocalRevisionReferences({ get }, id, _rev, controller.signal)).rejects.toBe(cancellation);
    });
});
