import type { SimpleStore } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { describe, expect, it, vi } from "vitest";
import { openDeviceObservationIndex, type LocalObservationPageSource } from "./deviceObservationIndex";
import type { LocalObservationChange } from "./localObservations";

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

async function* anchors(...selected: { id: string; rev: string }[]) {
    yield* selected;
}

describe("device observation index", () => {
    it("resumes opaque cursors without sorting them and isolates replaced databases", async () => {
        const stores = createStores();
        const source = createSource();
        const first = openDeviceObservationIndex("local", stores);
        source.readChanges.mockResolvedValueOnce({ results: [change("f:note.md")], last_seq: "9-first" });
        await expect(first.preparePage(source, 0)).resolves.toEqual({ through: "9-first", more: false });

        const reopened = openDeviceObservationIndex("local", stores);
        const checkpoint = await reopened.readCheckpoint();
        expect(checkpoint).toBe("9-first");
        source.readChanges.mockResolvedValueOnce({ results: [change("f:note.md", "2-updated")], last_seq: "1-later" });
        await expect(reopened.preparePage(source, checkpoint!)).resolves.toEqual({ through: "1-later", more: false });
        expect(source.readChanges).toHaveBeenLastCalledWith("9-first", 32);
        await expect(openDeviceObservationIndex("local-replacement", stores).readCheckpoint()).resolves.toBeUndefined();
    });

    it("bounds changes pages and skips all bodies unless an exact Metadata revision is selected", async () => {
        const index = openDeviceObservationIndex("local", createStores());
        const source = createSource();
        const ids = Array.from({ length: 32 }, (_, index) => `h:chunk-${index}`);
        source.readChanges
            .mockResolvedValueOnce({ results: ids.map((id) => change(id)), last_seq: 32 })
            .mockResolvedValueOnce({ results: [change("a.md"), change("b.md")], last_seq: 34 });

        await expect(index.preparePage(source, 0)).resolves.toEqual({ through: 32, more: true });
        const readSelected = () => index.recordCurrentAnchors(source, anchors({ id: "b.md", rev: "1-read" }));
        source.get.mockResolvedValue({ _id: "b.md", _rev: "1-read", type: "plain", children: ["h:required"] });
        await expect(index.preparePage(source, 32, readSelected)).resolves.toEqual({ through: 34, more: false });
        expect(source.get).toHaveBeenCalledExactlyOnceWith("b.md", { rev: "1-read" });
        await expect(index.readRevisionReferences(source, "h:chunk-0", "1-read")).resolves.toBeUndefined();
        expect(source.get).toHaveBeenCalledTimes(1);
    });

    it("refreshes current references on the same cursor and retains only current selected positives after reopening", async () => {
        const stores = createStores();
        const source = createSource();
        const first = openDeviceObservationIndex("local", stores);
        const note = { id: "note.md", rev: "1-read" };
        const next = { ...note, rev: "2-later" };
        source.readChanges
            .mockResolvedValueOnce({ results: [change(note.id)], last_seq: 1 })
            .mockResolvedValue({ results: [], last_seq: 1 });
        source.get
            .mockResolvedValueOnce({ _id: note.id, _rev: note.rev, type: "plain", children: ["h:initial"] })
            .mockResolvedValueOnce({ _id: next.id, _rev: next.rev, type: "plain", children: ["h:latest"] })
            .mockRejectedValue({ status: 404, name: "not_found", message: "missing" });
        await first.preparePage(source, 0, () => first.recordCurrentAnchors(source, anchors(note)));
        await first.preparePage(source, 1, () => first.recordCurrentAnchors(source, anchors(next)));

        const reopened = openDeviceObservationIndex("local", stores);
        await expect(reopened.readCheckpoint()).resolves.toBe(1);
        await expect(reopened.readRevisionReferences(source, next.id, next.rev)).resolves.toEqual(["h:latest"]);
        await expect(reopened.readRevisionReferences(source, note.id, note.rev)).resolves.toBeUndefined();
    });

    it("updates only the changed file and retires removed current references after a complete sample", async () => {
        const stores = createStores();
        const index = openDeviceObservationIndex("local", stores);
        const source = createSource();
        const stable = { id: "a.md", rev: "1-stable" };
        const changing = { id: "b.md", rev: "1-old" };
        const updated = { ...changing, rev: "2-updated" };
        source.get.mockImplementation(async (id, { rev }) => ({
            _id: id,
            _rev: rev,
            type: "plain",
            children: ["h:one"],
        }));
        await index.recordCurrentAnchors(source, anchors(stable, changing));
        stores.write.mockClear();
        source.get.mockClear();

        await index.recordCurrentAnchors(source, anchors(stable, updated));
        expect(stores.write).toHaveBeenCalledExactlyOnceWith('current:"b.md"', {
            rev: updated.rev,
            chunkIds: ["h:one"],
        });
        expect(source.get).toHaveBeenCalledExactlyOnceWith(updated.id, { rev: updated.rev });
        await index.recordCurrentAnchors(source, anchors(updated));
        await expect(index.readCachedRevisionReferences(stable.id, stable.rev)).resolves.toBeUndefined();
        await expect(index.readCachedRevisionReferences(updated.id, updated.rev)).resolves.toEqual(["h:one"]);
    });

    it("uses a positive exact v1 entry and its cursor without enumerating the legacy inventory", async () => {
        const stores = createStores();
        const legacy = stores.openSimpleStore("gc-device-observations-v1-physical");
        await legacy.set("checkpoint", "opaque-v1");
        await legacy.set("document:note.md", {
            kind: "metadata",
            revisions: [{ rev: "1-selected", chunkIds: ["h:legacy"], embeddedChunkIds: [] }],
        });
        const source = createSource();
        source.get.mockRejectedValue({ status: 404, name: "not_found", message: "missing" });
        const index = openDeviceObservationIndex("physical", stores);
        await expect(index.readCheckpoint()).resolves.toBe("opaque-v1");
        await expect(index.readRevisionReferences(source, "note.md", "1-selected")).resolves.toEqual(["h:legacy"]);
        expect(source.get).not.toHaveBeenCalled();
        await expect(index.readRevisionReferences(source, "note.md", "1-unobserved")).resolves.toBeUndefined();
    });

    it("restarts a failed page at its previous durable cursor and reuses the recorded selection", async () => {
        const stores = createStores();
        const first = openDeviceObservationIndex("local", stores);
        const source = createSource();
        const note = { id: "note.md", rev: "1-read" };
        source.readChanges
            .mockResolvedValueOnce({ results: [change("h:example")], last_seq: 1 })
            .mockResolvedValue({ results: [change(note.id)], last_seq: 2 });
        source.get.mockResolvedValue({ _id: note.id, _rev: note.rev, type: "plain", children: ["h:required"] });
        await first.preparePage(source, 0);
        const writeError = new Error("Checkpoint write failed");
        stores.write.mockResolvedValueOnce(undefined).mockRejectedValueOnce(writeError);
        await expect(
            first.preparePage(source, 1, () => first.recordCurrentAnchors(source, anchors(note)))
        ).rejects.toBe(writeError);

        const reopened = openDeviceObservationIndex("local", stores);
        const checkpoint = await reopened.readCheckpoint();
        expect(checkpoint).toBe(1);
        await expect(
            reopened.preparePage(source, checkpoint!, () => reopened.recordCurrentAnchors(source, anchors(note)))
        ).resolves.toEqual({ through: 2, more: false });
        expect(source.readChanges).toHaveBeenLastCalledWith(1, 32);
        expect(source.get).toHaveBeenCalledTimes(1);
        await expect(reopened.readCheckpoint()).resolves.toBe(2);
    });

    it("leaves the cursor uncommitted when cancelled while selected references are being written", async () => {
        const stores = createStores();
        const index = openDeviceObservationIndex("local", stores);
        const source = createSource();
        const controller = new AbortController();
        const note = { id: "note.md", rev: "1-read" };
        source.readChanges.mockResolvedValue({ results: [change(note.id)], last_seq: 1 });
        source.get.mockResolvedValue({ _id: note.id, _rev: note.rev, type: "plain", children: [] });
        stores.write.mockImplementationOnce(() => {
            controller.abort();
            return Promise.resolve();
        });

        await expect(
            index.preparePage(source, 0, () => index.recordCurrentAnchors(source, anchors(note)), controller.signal)
        ).rejects.toMatchObject({ name: "AbortError" });
        await expect(index.readCheckpoint()).resolves.toBeUndefined();
        expect(stores.write).toHaveBeenCalledTimes(1);
    });

    it("retries reference recording and checkpoint persistence after a selection write fails", async () => {
        const stores = createStores();
        const index = openDeviceObservationIndex("local", stores);
        const source = createSource();
        const selection = { id: "note.md", rev: "1-read" };
        source.readChanges.mockResolvedValue({ results: [change(selection.id)], last_seq: 1 });
        source.get.mockResolvedValue({ _id: selection.id, _rev: selection.rev, type: "plain", children: [] });
        const record = () => index.recordCurrentAnchors(source, anchors(selection));
        const blocked = new Error("Store write failed");
        stores.write.mockRejectedValueOnce(blocked);
        await expect(index.preparePage(source, 0, record)).rejects.toBe(blocked);
        await expect(index.readCheckpoint()).resolves.toBeUndefined();
        await expect(index.preparePage(source, 0, record)).resolves.toEqual({ through: 1, more: false });
        await expect(index.readRevisionReferences(source, selection.id, selection.rev)).resolves.toEqual([]);
        await expect(index.readCheckpoint()).resolves.toBe(1);
    });

    it.each([
        { results: [change("note.md")], last_seq: "opaque-cursor" },
        { results: [change("note.md")], last_seq: "" },
        { results: [change("")], last_seq: "another-cursor" },
        { results: [change("f:invalid", "invalid")], last_seq: 1 },
        { results: Array.from({ length: 33 }, () => change("note.md")), last_seq: 1 },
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
