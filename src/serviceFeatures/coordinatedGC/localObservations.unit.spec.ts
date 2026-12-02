import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    isLocalRevisionDescendant,
    readLocalDocumentObservation,
    type LocalObservationChange,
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

async function changeFor(db: PouchDB.Database, id: string): Promise<LocalObservationChange> {
    const { results } = await db.changes({ style: "all_docs", include_docs: false, doc_ids: [id] });
    expect(results).toHaveLength(1);
    expect(results[0]).not.toHaveProperty("doc");
    return results[0];
}

function metadata(children: string[]) {
    return { type: "plain", path: "different-path.md", children, ctime: 1, mtime: 2, size: 3 };
}

function metadataRevision(rev: string, chunkIds: string[], embeddedChunkIds: string[] = []) {
    return { rev, chunkIds, embeddedChunkIds };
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
        const { changes } = await changeFor(db, id);
        const get = vi.spyOn(db, "get");

        const observed = await readLocalDocumentObservation(db, { id, changes: [...changes, changes[0]] });

        expect(observed?.kind).toBe("metadata");
        expect(observed?.revisions).toHaveLength(5);
        expect(observed?.revisions).toEqual(
            expect.arrayContaining([
                metadataRevision("1-root", ["h:root"]),
                metadataRevision("2-rival", ["h:rival"]),
                metadataRevision("2-discarded", ["h:discarded"]),
                metadataRevision("2-winner", ["h:on-demand", "h:embedded", "h:bad-eden"], ["h:embedded"]),
                metadataRevision("3-tombstone", ["h:deleted"]),
            ])
        );
        expect(
            get.mock.calls.map(([storedId, options]) => [storedId, options && "rev" in options && options.rev])
        ).toEqual(
            expect.arrayContaining(
                ["1-root", "2-rival", "2-discarded", "2-winner", "3-tombstone"].map((rev) => [id, rev])
            )
        );
        expect(get).toHaveBeenCalledTimes(5);
    });

    it("records zero references for bare tombstones and typed or untyped inline Metadata", async () => {
        const db = createDatabase();
        const id = "legacy.md";
        await putRevision(db, id, ["untyped"], { data: "inline" });
        await putRevision(db, id, ["typed", "untyped"], { type: "notes", data: ["more inline"] });
        await putRevision(db, id, ["tombstone", "typed", "untyped"], { _deleted: true });

        const change = await changeFor(db, id);
        expect(change.deleted).toBe(true);
        expect(await readLocalDocumentObservation(db, change)).toEqual({
            kind: "metadata",
            revisions: [
                metadataRevision("3-tombstone", []),
                metadataRevision("2-typed", []),
                metadataRevision("1-untyped", []),
            ],
        });
    });

    it.each([
        ["legacy.md", "notes"],
        ["i:internal.conf", "internalfile"],
        ["untyped.md", undefined],
    ])("tracks explicit references in compatible Metadata at %s", async (id, type) => {
        const db = createDatabase();
        const stored = await db.put({ _id: id, ...metadata(["h:needed"]), type });

        expect(await readLocalDocumentObservation(db, await changeFor(db, id))).toEqual({
            kind: "metadata",
            revisions: [metadataRevision(stored.rev, ["h:needed"])],
        });
    });

    it("reuses verified history, preserves compacted references, and drops revisions outside the retained tree", async () => {
        const db = createDatabase(2);
        const id = "note.md";
        const first = await db.put({
            _id: id,
            ...metadata(["h:first"]),
            eden: { "h:first": { data: "embedded", epoch: 1 } },
        });
        const initial = await readLocalDocumentObservation(db, await changeFor(db, id));
        const second = await db.put({ _id: id, _rev: first.rev, ...metadata(["h:second"]) });
        const secondChange = await changeFor(db, id);
        const get = vi.spyOn(db, "get");

        const previous = await readLocalDocumentObservation(db, secondChange, initial);
        expect(get).toHaveBeenCalledExactlyOnceWith(id, { rev: second.rev, revs_info: true });
        expect(previous).toEqual({
            kind: "metadata",
            revisions: [
                metadataRevision(second.rev, ["h:second"]),
                metadataRevision(first.rev, ["h:first"], ["h:first"]),
            ],
        });

        await db.compact();
        expect(await readLocalDocumentObservation(db, secondChange)).toEqual({
            kind: "metadata",
            revisions: [metadataRevision(second.rev, ["h:second"])],
        });
        expect(await readLocalDocumentObservation(db, secondChange, previous)).toEqual({
            kind: "metadata",
            revisions: [metadataRevision(second.rev, ["h:second"]), metadataRevision(first.rev, ["h:first"])],
        });

        const third = await db.put({ _id: id, _rev: second.rev, ...metadata(["h:third"]) });
        expect(await readLocalDocumentObservation(db, await changeFor(db, id), previous)).toEqual({
            kind: "metadata",
            revisions: [metadataRevision(third.rev, ["h:third"]), metadataRevision(second.rev, ["h:second"])],
        });
    });

    it("records competing readable Chunk leaves, including an empty body, and drops historical and deleted bodies", async () => {
        const db = createDatabase();
        const id = "h:+decoded-chunk";
        await putRevision(db, id, ["former"], { type: "leaf", data: "old" });
        await putRevision(db, id, ["tombstone", "former"], { type: "leaf", data: "deleted", _deleted: true });
        await putRevision(db, id, ["empty"], { type: "leaf", data: "" });
        await putRevision(db, id, ["other"], { type: "leaf", data: "content" });
        const change = await changeFor(db, id);
        const get = vi.spyOn(db, "get");

        const observed = await readLocalDocumentObservation(db, change, { kind: "chunk", revisions: ["1-former"] });

        expect(observed?.kind).toBe("chunk");
        expect(observed?.revisions).toHaveLength(2);
        expect(observed?.revisions).toEqual(expect.arrayContaining(["1-empty", "1-other"]));
        expect(get.mock.calls.map(([, options]) => options && "rev" in options && options.rev)).not.toContain(
            "1-former"
        );
        expect(get).toHaveBeenCalledTimes(3);
    });

    it("returns an empty Chunk observation after its only live leaf is deleted", async () => {
        const db = createDatabase();
        const id = "h:removed";
        const original = await db.put({ _id: id, type: "leaf", data: "content" });
        const previous = await readLocalDocumentObservation(db, await changeFor(db, id));
        await db.remove(original.id, original.rev);

        expect(await readLocalDocumentObservation(db, await changeFor(db, id), previous)).toEqual({
            kind: "chunk",
            revisions: [],
        });
    });

    it("skips known coordination records and packs outside the standalone Chunk namespace", async () => {
        const db = createDatabase();
        const pack = await db.put({ _id: "legacy-pack", type: "chunkpack", data: "unaddressable", children: ["h:a"] });
        const version = await db.put({ _id: "obsydian_livesync_version", type: "versioninfo", version: 1 });
        const changes = await Promise.all([changeFor(db, pack.id), changeFor(db, version.id)]);
        const get = vi.spyOn(db, "get");

        for (const change of changes) {
            expect(await readLocalDocumentObservation(db, change)).toBeUndefined();
        }
        expect(get).toHaveBeenCalledExactlyOnceWith(pack.id, { rev: pack.rev, revs_info: true });
    });

    it.each([
        ["h:pack", { type: "chunkpack", data: "pack" }],
        ["h:deleted-metadata", { ...metadata(["h:needed"]), _deleted: true }],
        ["h:wrong-body", { type: "leaf", data: ["array"] }],
        ["h:corrupt", { type: "leaf", data: "body", isCorrupted: true }],
        ["h:+ciphertext", { type: "leaf", data: "ciphertext", e_: true }],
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
        await db.put({ _id: id, ...body });
        await expect(readLocalDocumentObservation(db, await changeFor(db, id))).rejects.toThrow();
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
        expect(await readLocalDocumentObservation(db, await changeFor(db, id))).toBeUndefined();
        const file = await db.put({ _id: id, _rev: control.rev, ...metadata(["h:kept"]) });
        expect(await readLocalDocumentObservation(db, await changeFor(db, id))).toEqual({
            kind: "metadata",
            revisions: [metadataRevision(file.rev, ["h:kept"])],
        });
    });

    it("omits an unverified ancestor compacted after reading the leaf's revision history", async () => {
        const db = createDatabase();
        const id = "note.md";
        const ancestor = await db.put({ _id: id, ...metadata(["h:old"]) });
        const leaf = await db.put({ _id: id, _rev: ancestor.rev, ...metadata(["h:current"]) });
        const get = vi.fn(async (storedId: string, options: PouchDB.Core.GetOptions) => {
            const body = await db.get(storedId, options);
            await db.compact();
            return body;
        });

        expect(await readLocalDocumentObservation({ get }, await changeFor(db, id))).toEqual({
            kind: "metadata",
            revisions: [metadataRevision(leaf.rev, ["h:current"])],
        });
        expect(get).toHaveBeenLastCalledWith(id, { rev: ancestor.rev });
    });

    it("withdraws embedded body evidence when a later leaf shows the shared ancestor is compacted", async () => {
        const db = createDatabase();
        const id = "note.md";
        await putRevision(db, id, ["root"], {
            ...metadata(["h:embedded"]),
            eden: { "h:embedded": { data: "embedded", epoch: 1 } },
        });
        const previous = await readLocalDocumentObservation(db, await changeFor(db, id));
        await putRevision(db, id, ["first", "root"], metadata(["h:first"]));
        await putRevision(db, id, ["second", "root"], metadata(["h:second"]));
        const change = await changeFor(db, id);
        let firstRead = true;
        const get = vi.fn(async (storedId: string, options: PouchDB.Core.GetOptions) => {
            const body = await db.get(storedId, options);
            if (firstRead) {
                firstRead = false;
                await db.compact();
            }
            return body;
        });

        const observed = await readLocalDocumentObservation({ get }, change, previous);
        expect(observed?.revisions).toContainEqual(metadataRevision("1-root", ["h:embedded"]));
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("distinguishes an ancestor becoming unavailable from a denied read or a missing head", async () => {
        const id = "note.md";
        const head = {
            ...metadata(["h:current"]),
            _id: id,
            _rev: "2-head",
            _revs_info: [
                { rev: "2-head", status: "available" },
                { rev: "1-old", status: "available" },
            ],
        };
        const change = { id, changes: [{ rev: head._rev }] };
        const get = vi.fn().mockResolvedValue(head);
        const missing = { status: 404, name: "not_found", message: "missing" };
        const denied = { status: 403, name: "forbidden" };

        get.mockResolvedValueOnce(head).mockRejectedValueOnce(missing);
        expect(await readLocalDocumentObservation({ get }, change)).toEqual({
            kind: "metadata",
            revisions: [metadataRevision("2-head", ["h:current"])],
        });
        get.mockResolvedValueOnce(head).mockRejectedValueOnce(denied);
        await expect(readLocalDocumentObservation({ get }, change)).rejects.toBe(denied);
        get.mockRejectedValueOnce(missing);
        await expect(readLocalDocumentObservation({ get }, change)).rejects.toBe(missing);
        get.mockResolvedValueOnce({ ...head, _rev: "2-different" });
        await expect(readLocalDocumentObservation({ get }, change)).rejects.toThrow();
        get.mockResolvedValueOnce({ ...head, _id: "other-note.md" });
        await expect(readLocalDocumentObservation({ get }, change)).rejects.toThrow();
        get.mockResolvedValueOnce({ ...head, _revs_info: undefined });
        await expect(readLocalDocumentObservation({ get }, change)).rejects.toThrow();
    });

    it("checks cancellation after a pending read before returning any observation", async () => {
        const controller = new AbortController();
        const cancellation = new Error("cancelled");
        const id = "h:chunk";
        const _rev = "1-leaf";
        const get = vi.fn(async () => {
            controller.abort(cancellation);
            return { _id: id, _rev, type: "leaf", data: "body" };
        });

        await expect(
            readLocalDocumentObservation({ get }, { id, changes: [{ rev: _rev }] }, undefined, controller.signal)
        ).rejects.toBe(cancellation);
    });
});
