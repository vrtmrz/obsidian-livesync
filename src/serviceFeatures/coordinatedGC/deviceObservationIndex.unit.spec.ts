import type { SimpleStore } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDeviceObservationIndex, type LocalObservationPageSource } from "./deviceObservationIndex";
import { readLocalDocumentObservation, type LocalObservationChange } from "./localObservations";

vi.mock("./localObservations", () => ({ readLocalDocumentObservation: vi.fn() }));

function createStores() {
    const values = new Map<string, unknown>();
    const write = vi.fn<(key: string, value: unknown) => Promise<void>>().mockResolvedValue(undefined);

    return {
        write,
        openSimpleStore<T>(kind: string): SimpleStore<T> {
            const prefix = `${kind}-`;
            return {
                db: undefined,
                get: (key) => Promise.resolve(structuredClone(values.get(prefix + key)) as T | undefined),
                async set(key, value) {
                    await write(key, value);
                    values.set(prefix + key, structuredClone(value));
                },
                delete(key) {
                    values.delete(prefix + key);
                    return Promise.resolve();
                },
                keys(from, to, count) {
                    const lower = prefix + (from ?? "");
                    const upper = to === undefined ? `${kind}.` : prefix + to;
                    const keys = [...values.keys()]
                        .filter((key) => key >= lower && (to === undefined ? key < upper : key <= upper))
                        .sort()
                        .slice(0, count)
                        .map((key) => key.slice(prefix.length));
                    return Promise.resolve(keys);
                },
            };
        },
    };
}

function change(id: string, rev = "1-read"): LocalObservationChange {
    return { id, changes: [{ rev }] };
}

function createSource() {
    return {
        get: vi.fn<LocalObservationPageSource["get"]>(),
        readChanges: vi.fn<LocalObservationPageSource["readChanges"]>(),
    };
}

const readObservation = vi.mocked(readLocalDocumentObservation);

beforeEach(() => {
    readObservation.mockReset().mockImplementation((_source, row) =>
        Promise.resolve({
            kind: "metadata",
            revisions: row.changes.map(({ rev }) => ({ rev, chunkIds: [], embeddedChunkIds: [] })),
        })
    );
});

describe("device observation index", () => {
    it("matches a fresh preparation after incremental changes and isolates replaced databases", async () => {
        const stores = createStores();
        const source = createSource();
        const first = openDeviceObservationIndex("local", stores);
        const old = change("checkpoint");
        const updated = change("checkpoint", "2-updated");
        const newDoc = change("新規.md");
        source.readChanges.mockResolvedValueOnce({ results: [old], last_seq: "9-first" });

        await expect(first.preparePage(source, 0)).resolves.toEqual({ through: "9-first", more: false });
        const reopened = openDeviceObservationIndex("local", stores);
        const checkpoint = await reopened.readCheckpoint();
        expect(checkpoint).toBe("9-first");
        source.readChanges.mockResolvedValueOnce({ results: [updated, newDoc], last_seq: "1-later" });
        await expect(reopened.preparePage(source, checkpoint ?? 0)).resolves.toEqual({
            through: "1-later",
            more: false,
        });
        expect(source.readChanges).toHaveBeenLastCalledWith("9-first", expect.any(Number));

        const replacement = openDeviceObservationIndex("local-replacement", stores);
        await expect(replacement.readCheckpoint()).resolves.toBeUndefined();
        await expect(replacement.listDocumentIds()).resolves.toEqual([]);
        await expect(replacement.readDocument(old.id)).resolves.toBeUndefined();
        source.readChanges.mockResolvedValueOnce({
            results: [updated, newDoc, change("replacement-only")],
            last_seq: 3,
        });
        await replacement.preparePage(source, 0);

        await expect(reopened.readCheckpoint()).resolves.toBe("1-later");
        await expect(reopened.listDocumentIds()).resolves.toEqual([old.id, newDoc.id]);
        for (const id of [old.id, newDoc.id]) {
            const observation = await replacement.readDocument(id);
            expect(observation).toMatchObject({ kind: "metadata" });
            await expect(reopened.readDocument(id)).resolves.toEqual(observation);
        }
    });

    it("bounds the changes reads and document enumeration and continues from the last completed page", async () => {
        const index = openDeviceObservationIndex("local", createStores());
        const source = createSource();
        const ids: string[] = [];
        source.readChanges.mockImplementationOnce((_since, limit) => {
            ids.push(...Array.from({ length: limit }, (_, i) => `${String(i).padStart(5, "0")}.md`));
            return Promise.resolve({ results: ids.map((id) => change(id)), last_seq: 11 });
        });

        await expect(index.preparePage(source, 0)).resolves.toEqual({ through: 11, more: true });
        source.readChanges.mockResolvedValueOnce({ results: [change("final.md")], last_seq: 12 });
        await expect(index.preparePage(source, 11)).resolves.toEqual({ through: 12, more: false });
        await expect(index.listDocumentIds()).resolves.toEqual(ids);
        await expect(index.listDocumentIds(ids[ids.length - 1])).resolves.toEqual(["final.md"]);
        await expect(index.listDocumentIds("final.md")).resolves.toEqual([]);
    });

    it("restarts a failed page at its previous durable cursor and reuses records already written", async () => {
        const stores = createStores();
        const first = openDeviceObservationIndex("local", stores);
        const source = createSource();
        const initial = { results: [change("initial.md")], last_seq: 1 };
        const next = { results: [change("first.md"), change("second.md")], last_seq: 2 };
        source.readChanges.mockResolvedValueOnce(initial).mockResolvedValue(next);
        await first.preparePage(source, 0);

        const readError = new Error("Exact revision read failed");
        const read = readObservation.getMockImplementation()!;
        readObservation.mockImplementation((_source, row, previous, signal) => {
            if (row.id === "second.md") {
                return Promise.reject(readError);
            }
            return read(_source, row, previous, signal);
        });
        await expect(first.preparePage(source, 1)).rejects.toBe(readError);
        await expect(first.readDocument("first.md")).resolves.toMatchObject({ kind: "metadata" });
        await expect(first.readDocument("second.md")).resolves.toBeUndefined();

        readObservation.mockImplementation(read);
        stores.write.mockClear();
        const reopened = openDeviceObservationIndex("local", stores);
        const checkpoint = await reopened.readCheckpoint();
        expect(checkpoint).toBe(1);
        await expect(reopened.preparePage(source, checkpoint ?? 0)).resolves.toEqual({ through: 2, more: false });
        expect(source.readChanges).toHaveBeenLastCalledWith(1, expect.any(Number));
        expect(stores.write).toHaveBeenCalledTimes(2);
        await expect(reopened.readDocument("second.md")).resolves.toMatchObject({ kind: "metadata" });
        await expect(reopened.readCheckpoint()).resolves.toBe(2);
    });

    it("leaves the cursor uncommitted when cancelled while a record write is settling", async () => {
        const stores = createStores();
        const index = openDeviceObservationIndex("local", stores);
        const source = createSource();
        const controller = new AbortController();
        source.readChanges.mockResolvedValue({ results: [change("note.md")], last_seq: 1 });
        stores.write.mockImplementationOnce(() => {
            controller.abort();
            return Promise.resolve();
        });

        await expect(index.preparePage(source, 0, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
        await expect(index.readDocument("note.md")).resolves.toMatchObject({ kind: "metadata" });
        await expect(index.readCheckpoint()).resolves.toBeUndefined();
        expect(stores.write).toHaveBeenCalledTimes(1);
    });

    it.each(["document", "checkpoint"])("surfaces a blocked %s write and retries from the same cursor", async (key) => {
        const stores = createStores();
        const index = openDeviceObservationIndex("local", stores);
        const source = createSource();
        source.readChanges.mockResolvedValue({ results: [change("note.md")], last_seq: 1 });
        const blocked = new Error("Store write failed");
        if (key === "checkpoint") {
            stores.write.mockResolvedValueOnce(undefined);
        }
        stores.write.mockRejectedValueOnce(blocked);

        await expect(index.preparePage(source, 0)).rejects.toBe(blocked);
        await expect(index.readCheckpoint()).resolves.toBeUndefined();
        await expect(index.preparePage(source, 0)).resolves.toEqual({ through: 1, more: false });
        await expect(index.readDocument("note.md")).resolves.toMatchObject({ kind: "metadata" });
        await expect(index.readCheckpoint()).resolves.toBe(1);
    });

    it("removes a previous Chunk record when exact observations contain no live bodies", async () => {
        const index = openDeviceObservationIndex("local", createStores());
        const source = createSource();
        const chunk = change("h:chunk");
        readObservation.mockResolvedValueOnce({ kind: "chunk", revisions: ["1-read"] });
        source.readChanges.mockResolvedValueOnce({ results: [chunk], last_seq: 1 });
        await index.preparePage(source, 0);

        readObservation.mockResolvedValueOnce({ kind: "chunk", revisions: [] });
        source.readChanges.mockResolvedValueOnce({
            results: [{ ...change(chunk.id, "2-deleted"), deleted: true }],
            last_seq: 2,
        });
        await index.preparePage(source, 1);
        await expect(index.readDocument(chunk.id)).resolves.toBeUndefined();
        await expect(index.listDocumentIds()).resolves.toEqual([]);
        await expect(index.readCheckpoint()).resolves.toBe(2);
    });

    it.each([
        { results: [change("note.md")], last_seq: "opaque-cursor" },
        { results: [change("note.md")], last_seq: "" },
        { results: [change("")], last_seq: "another-cursor" },
    ])("rejects an invalid or non-advancing feed page", async (page) => {
        const stores = createStores();
        const index = openDeviceObservationIndex("local", stores);
        const source = createSource();
        source.readChanges.mockResolvedValueOnce(page);

        await expect(index.preparePage(source, "opaque-cursor")).rejects.toThrow();
        await expect(index.readCheckpoint()).resolves.toBeUndefined();
        expect(stores.write).not.toHaveBeenCalled();
    });
});
