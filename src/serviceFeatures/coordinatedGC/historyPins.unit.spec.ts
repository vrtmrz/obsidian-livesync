import type { SimpleStore } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileReflectionProvenanceStoreFactory } from "@/serviceModules/FileReflectionProvenance";
import type { LocalObservationSequence } from "./deviceObservationIndex";
import type { PreparedDeviceObservations } from "./deviceObservations.types";
import {
    DEFAULT_HISTORY_PIN_SETTINGS,
    HISTORY_PIN_MAX_AGE_MS,
    openHistoryPins,
    type HistoryPinSettings,
} from "./historyPins";

const MINUTE = 60_000;
const DATABASE_ID = "physical-db-one";
const SCOPE = JSON.stringify([DATABASE_ID, "remote-one", "device-one"]);

function createStores() {
    const values = new Map<string, unknown>();
    const reads: string[] = [];
    const deletions: string[] = [];

    const stores: FileReflectionProvenanceStoreFactory = {
        openSimpleStore<T>(kind: string): SimpleStore<T> {
            const prefix = `${kind}\u0000`;
            return {
                db: undefined,
                async get(key) {
                    reads.push(key);
                    const value = values.get(prefix + key);
                    return value === undefined ? undefined : (structuredClone(value) as T);
                },
                async set(key, value) {
                    values.set(prefix + key, structuredClone(value));
                },
                async delete(key) {
                    deletions.push(key);
                    values.delete(prefix + key);
                },
                async keys(from, to, count) {
                    const keys = [...values.keys()]
                        .filter((key) => key.startsWith(prefix))
                        .map((key) => key.slice(prefix.length))
                        .filter((key) => (from === undefined || key >= from) && (to === undefined || key <= to))
                        .sort();
                    return count === undefined ? keys : keys.slice(0, count);
                },
            };
        },
    };

    return { stores, reads, deletions };
}

type FileRevisionReferences = Readonly<
    Partial<Record<string, readonly { rev: string; chunkIds: readonly string[] }[]>>
>;

function createView(
    initialHeads: readonly { id: string; rev: string }[],
    initialReferences: FileRevisionReferences = {}
) {
    let heads = [...initialHeads];
    let through: LocalObservationSequence = 0;
    let references = initialReferences;
    const branchAnchors = vi.fn<PreparedDeviceObservations["branchAnchors"]>(() =>
        (async function* () {
            for (const anchor of heads) {
                yield { ...anchor };
            }
        })()
    );
    const readRevisionReferences = vi.fn<PreparedDeviceObservations["readRevisionReferences"]>(
        async (id, revision) => references[id]?.find(({ rev }) => rev === revision)?.chunkIds
    );
    const view: PreparedDeviceObservations = {
        databaseId: DATABASE_ID,
        get through() {
            return through;
        },
        branchAnchors,
        readRevisionReferences,
        isDescendant: async () => undefined,
    };

    return {
        view,
        branchAnchors,
        readRevisionReferences,
        set(
            nextHeads: readonly { id: string; rev: string }[],
            nextThrough: LocalObservationSequence,
            nextReferences?: FileRevisionReferences
        ) {
            heads = [...nextHeads];
            through = nextThrough;
            if (nextReferences) {
                references = nextReferences;
            }
        },
    };
}

async function capture(
    pins: ReturnType<typeof openHistoryPins>,
    view: PreparedDeviceObservations,
    now: number,
    settings: HistoryPinSettings = DEFAULT_HISTORY_PIN_SETTINGS,
    check: () => void = () => undefined
) {
    return await pins.capture(view, settings, now, check);
}

describe("history pins", () => {
    beforeEach(() => {
        expect(DEFAULT_HISTORY_PIN_SETTINGS).toEqual({ intervalMinutes: 10, maxPins: 32 });
        expect(HISTORY_PIN_MAX_AGE_MS).toBe(32 * 24 * 60 * 60 * 1000);
    });

    it("captures every initial provenance row and attaches exact revision references when available", async () => {
        const { stores } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView(
            [
                { id: "a", rev: "1-a" },
                { id: "b", rev: "1-b" },
                { id: "c", rev: "1-c" },
            ],
            {
                a: [{ rev: "1-a", chunkIds: ["chunk-a", "chunk-a"] }],
                b: [{ rev: "1-old", chunkIds: ["chunk-b"] }],
            }
        );

        await capture(pins, fixture.view, 0);

        await expect(pins.list(0)).resolves.toEqual([
            {
                sequence: 1,
                capturedAt: 0,
                anchors: [
                    { id: "a", rev: "1-a", chunkIds: ["chunk-a"] },
                    { id: "b", rev: "1-b" },
                    { id: "c", rev: "1-c" },
                ],
            },
        ]);
        expect(fixture.readRevisionReferences.mock.calls).toEqual([
            ["a", "1-a"],
            ["b", "1-b"],
            ["c", "1-c"],
        ]);
    });

    it("does no per-file work before the interval and does not recapture equal heads", async () => {
        const { stores } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView([{ id: "a", rev: "1-a" }], {
            a: [{ rev: "1-a", chunkIds: ["chunk-a"] }],
        });
        await capture(pins, fixture.view, 0);

        fixture.set([{ id: "a", rev: "1-a" }], 1);
        fixture.readRevisionReferences.mockClear();
        await expect(capture(pins, fixture.view, 5 * MINUTE)).resolves.toBe(10 * MINUTE);
        expect(fixture.branchAnchors).toHaveBeenCalledTimes(1);
        expect(fixture.readRevisionReferences).not.toHaveBeenCalled();

        await expect(capture(pins, fixture.view, 10 * MINUTE)).resolves.toBeUndefined();
        await expect(capture(pins, fixture.view, 20 * MINUTE)).resolves.toBeUndefined();
        expect(fixture.branchAnchors).toHaveBeenCalledTimes(3);
        expect(fixture.readRevisionReferences).not.toHaveBeenCalled();
        await expect(pins.list(20 * MINUTE)).resolves.toHaveLength(1);
    });

    it("captures delayed provenance at the next eligible interval with the same observation cursor", async () => {
        const { stores } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView([{ id: "a", rev: "1-a" }], {
            a: [
                { rev: "1-a", chunkIds: ["chunk-a1"] },
                { rev: "2-a", chunkIds: ["chunk-a2"] },
            ],
        });
        fixture.set([{ id: "a", rev: "1-a" }], "5-processed");
        await capture(pins, fixture.view, 0);

        fixture.set([{ id: "a", rev: "2-a" }], "5-processed");
        await capture(pins, fixture.view, 5 * MINUTE);
        await capture(pins, fixture.view, 10 * MINUTE);

        await expect(pins.list(10 * MINUTE)).resolves.toEqual([
            { sequence: 1, capturedAt: 0, anchors: [{ id: "a", rev: "1-a", chunkIds: ["chunk-a1"] }] },
            { sequence: 2, capturedAt: 10 * MINUTE, anchors: [{ id: "a", rev: "2-a", chunkIds: ["chunk-a2"] }] },
        ]);
        expect(fixture.readRevisionReferences.mock.calls).toEqual([
            ["a", "1-a"],
            ["a", "2-a"],
        ]);
    });

    it("reuses unchanged exact revision evidence, reads only changed versions, and records covered deletes", async () => {
        const { stores } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView(
            [
                { id: "a", rev: "1-a" },
                { id: "b", rev: "1-b" },
            ],
            {
                a: [{ rev: "1-a", chunkIds: ["chunk-a"] }],
                b: [{ rev: "1-b", chunkIds: ["chunk-b1"] }],
            }
        );
        await capture(pins, fixture.view, 0);

        fixture.readRevisionReferences.mockClear();
        fixture.set(
            [
                { id: "a", rev: "1-a" },
                { id: "b", rev: "2-b" },
            ],
            1,
            {
                b: [{ rev: "2-b", chunkIds: ["chunk-b2"] }],
            }
        );
        await capture(pins, fixture.view, 10 * MINUTE);
        expect(fixture.readRevisionReferences.mock.calls).toEqual([["b", "2-b"]]);

        fixture.readRevisionReferences.mockClear();
        fixture.set([{ id: "b", rev: "2-b" }], 2);
        await capture(pins, fixture.view, 20 * MINUTE);
        expect(fixture.readRevisionReferences).not.toHaveBeenCalled();

        const history = await pins.list(20 * MINUTE);
        expect(history.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
        expect(history[0].anchors).toEqual([
            { id: "a", rev: "1-a", chunkIds: ["chunk-a"] },
            { id: "b", rev: "1-b", chunkIds: ["chunk-b1"] },
        ]);
        expect(history[1].anchors).toEqual([
            { id: "a", rev: "1-a", chunkIds: ["chunk-a"] },
            { id: "b", rev: "2-b", chunkIds: ["chunk-b2"] },
        ]);
        expect(history[1].anchors[0].chunkIds).not.toBe(history[0].anchors[0].chunkIds);
        expect(history[2].anchors).toEqual([{ id: "b", rev: "2-b", chunkIds: ["chunk-b2"] }]);
    });

    it("loads bodies lazily and does not re-pin an unchanged head after clear", async () => {
        const { stores, reads } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView([{ id: "a", rev: "1-a" }], {
            a: [{ rev: "1-a", chunkIds: ["chunk-a"] }],
        });
        await capture(pins, fixture.view, 0);
        reads.length = 0;

        const directory = await pins.directory(0);
        expect(directory.pins).toEqual([{ sequence: 1, capturedAt: 0 }]);
        expect(reads.some((key) => key.includes(":pin:"))).toBe(false);
        await expect(directory.load(1)).resolves.toMatchObject({ sequence: 1 });
        expect(reads.filter((key) => key.includes(":pin:"))).toHaveLength(1);

        await pins.clear();
        fixture.branchAnchors.mockClear();
        fixture.readRevisionReferences.mockClear();
        await capture(pins, fixture.view, 10 * MINUTE);
        expect(fixture.branchAnchors).toHaveBeenCalledTimes(1);
        expect(fixture.readRevisionReferences).not.toHaveBeenCalled();
        await expect(pins.directory(10 * MINUTE)).resolves.toMatchObject({ pins: [] });

        fixture.set([{ id: "a", rev: "1-a" }], 1);
        await capture(pins, fixture.view, 10 * MINUTE);
        expect(fixture.branchAnchors).toHaveBeenCalledTimes(2);
        expect(fixture.readRevisionReferences).not.toHaveBeenCalled();
        await expect(pins.list(10 * MINUTE)).resolves.toEqual([]);

        fixture.set([{ id: "a", rev: "2-a" }], 2, {
            a: [{ rev: "2-a", chunkIds: ["chunk-a2"] }],
        });
        await capture(pins, fixture.view, 20 * MINUTE);
        await expect(pins.list(20 * MINUTE)).resolves.toMatchObject([{ sequence: 2, anchors: [{ rev: "2-a" }] }]);
    });

    it("retains the latest points and UTC slot representatives, expires at 32 days, and keeps sequences across restart", async () => {
        const { stores, deletions } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView([], {});
        for (let sequence = 1; sequence <= 40; sequence++) {
            const rev = `${sequence}-rev`;
            fixture.set([{ id: "a", rev }], sequence, { a: [{ rev, chunkIds: [`chunk-${sequence}`] }] });
            await capture(pins, fixture.view, (sequence - 1) * 10 * MINUTE);
        }

        const now = 39 * 10 * MINUTE;
        const directory = await pins.directory(now);
        const sequences = directory.pins.map(({ sequence }) => sequence);
        expect(sequences).toEqual([1, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40]);
        expect(sequences).toHaveLength(13);
        expect(await openHistoryPins(stores, SCOPE).list(now)).toHaveLength(13);

        const afterExpiry = HISTORY_PIN_MAX_AGE_MS + now;
        const reopened = openHistoryPins(stores, SCOPE);
        deletions.length = 0;
        await expect(reopened.directory(afterExpiry)).resolves.toMatchObject({ pins: [] });
        expect(deletions).toHaveLength(0);
        await capture(reopened, fixture.view, afterExpiry);
        expect(deletions.length).toBeGreaterThan(0);
        await expect(reopened.list(afterExpiry)).resolves.toHaveLength(0);

        fixture.set([{ id: "a", rev: "41-rev" }], 41, {
            a: [{ rev: "41-rev", chunkIds: ["chunk-41"] }],
        });
        await capture(reopened, fixture.view, afterExpiry + 10 * MINUTE);
        await expect(reopened.list(afterExpiry + 10 * MINUTE)).resolves.toMatchObject([{ sequence: 41 }]);
    });

    it("clears all Pins when the configured limit is zero and keeps sequence allocation monotone", async () => {
        const { stores } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView([{ id: "a", rev: "1-a" }], {
            a: [{ rev: "1-a", chunkIds: ["chunk-a"] }],
        });
        await capture(pins, fixture.view, 0);
        await expect(
            capture(pins, fixture.view, 5 * MINUTE, { intervalMinutes: 10, maxPins: 0 })
        ).resolves.toBeUndefined();
        await expect(pins.directory(10 * MINUTE)).resolves.toMatchObject({ pins: [] });

        fixture.set([{ id: "a", rev: "2-a" }], 1, {
            a: [{ rev: "2-a", chunkIds: ["chunk-a2"] }],
        });
        await capture(pins, fixture.view, 20 * MINUTE);
        await expect(pins.list(20 * MINUTE)).resolves.toMatchObject([{ sequence: 2 }]);
    });

    it("honours cancellation before reading local provenance", async () => {
        const { stores } = createStores();
        const pins = openHistoryPins(stores, SCOPE);
        const fixture = createView([{ id: "a", rev: "1-a" }]);
        const cancelled = new Error("cancelled");
        const check = vi.fn(() => {
            throw cancelled;
        });

        await expect(capture(pins, fixture.view, 0, DEFAULT_HISTORY_PIN_SETTINGS, check)).rejects.toBe(cancelled);
        expect(fixture.branchAnchors).not.toHaveBeenCalled();
        expect(fixture.readRevisionReferences).not.toHaveBeenCalled();
    });
});
