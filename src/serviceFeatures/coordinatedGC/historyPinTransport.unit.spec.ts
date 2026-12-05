import type {
    DeviceSyncSummarySession,
    DeviceSyncSummaryStore,
} from "@vrtmrz/livesync-commonlib/replication";
import { describe, expect, it } from "vitest";
import { HISTORY_PIN_MAX_AGE_MS, type HistoryPin, type HistoryPinDirectory } from "./historyPins";
import {
    pruneExpiredHistoryPins,
    publishHistoryPins,
    readHistoryPins,
} from "./historyPinTransport";

type StoredDocument = { payload: unknown; rev: string };
type Event = { operation: "read" | "write" | "remove"; id: string; kind?: unknown; rev?: string };
type Sizer = (payload: unknown, actualBytes: number) => number;

class MemorySummaryStore implements DeviceSyncSummaryStore {
    readonly documents = new Map<string, StoredDocument>();
    readonly events: Event[] = [];
    readonly prepared: { kind: unknown; expectedRev?: string }[] = [];
    size: Sizer = (_payload, actualBytes) => actualBytes;
    failPartWrite?: (payload: unknown) => boolean;
    failAfterCatalogWrite?: number;
    readonly failedRemovals = new Set<string>();
    private readonly revisions = new Map<string, number>();
    private catalogueWrites = 0;

    read(id: string): Promise<StoredDocument | undefined> {
        const stored = this.documents.get(id);
        this.events.push({ operation: "read", id, ...(stored && { kind: this.kind(stored.payload) }) });
        return Promise.resolve(stored && { payload: structuredClone(stored.payload), rev: stored.rev });
    }

    prepare(id: string, payload: unknown, rev?: string) {
        this.prepared.push({ kind: this.kind(payload), expectedRev: rev });
        const bytes = this.size(payload, new TextEncoder().encode(JSON.stringify(payload)).length);
        return Promise.resolve({
            bytes,
            write: () => {
                const current = this.documents.get(id);
                if (rev === undefined ? current !== undefined : current?.rev !== rev) {
                    throw new Error("revision conflict");
                }
                if (this.kind(payload) === "pin" && this.failPartWrite?.(payload)) {
                    throw new Error("interrupted part write");
                }
                const next = (this.revisions.get(id) ?? 0) + 1;
                this.revisions.set(id, next);
                const nextRev = `0-${next}`;
                this.documents.set(id, { payload: structuredClone(payload), rev: nextRev });
                this.events.push({ operation: "write", id, kind: this.kind(payload), rev: nextRev });
                if (this.kind(payload) === "catalog") {
                    this.catalogueWrites++;
                    if (this.failAfterCatalogWrite === this.catalogueWrites) {
                        throw new Error("catalogue response lost");
                    }
                }
                return Promise.resolve();
            },
        });
    }

    remove(id: string, rev: string): Promise<void> {
        this.events.push({ operation: "remove", id, rev });
        const current = this.documents.get(id);
        if (this.failedRemovals.has(id) || current?.rev !== rev) {
            return Promise.reject(new Error("remove failed"));
        }
        this.documents.delete(id);
        return Promise.resolve();
    }

    private kind(payload: unknown): unknown {
        return typeof payload === "object" && payload !== null ? (payload as { kind?: unknown }).kind : undefined;
    }
}

const REMOTE_ID = "remote-one";
const DATABASE_ID = "physical-database-one";
const DEVICE_A = "device-a";
const DEVICE_B = "device-b";
const NOW = 1_800_000_000_000;

function createSession(store: DeviceSyncSummaryStore, deviceId = DEVICE_A): DeviceSyncSummarySession {
    return { remoteId: REMOTE_ID, deviceId, deviceIds: [DEVICE_A, DEVICE_B], store };
}

function createPin(
    sequence: number,
    capturedAt = NOW - sequence * 1_000,
    anchors: HistoryPin["anchors"] = [{ id: `file-${sequence}`, rev: "1-leaf" }]
): HistoryPin {
    return { sequence, capturedAt, anchors };
}

function createDirectory(pins: readonly HistoryPin[]): HistoryPinDirectory & { loadCount: { value: number } } {
    const bySequence = new Map(pins.map((pin) => [pin.sequence, pin]));
    const loadCount = { value: 0 };
    return {
        pins: pins.map(({ sequence, capturedAt }) => ({ sequence, capturedAt })),
        loadCount,
        load: (sequence) => {
            loadCount.value++;
            return Promise.resolve(bySequence.get(sequence));
        },
    };
}

function catalogOf(store: MemorySummaryStore): { id: string; document: StoredDocument } {
    const entry = [...store.documents.entries()].find(([, value]) => (value.payload as { kind?: unknown }).kind === "catalog");
    if (!entry) {
        throw new Error("History Pin catalogue was not stored");
    }
    return { id: entry[0], document: entry[1] };
}

function pinPartIds(store: MemorySummaryStore, sequence?: number): string[] {
    return [...store.documents.entries()]
        .filter(([, value]) => {
            const payload = value.payload as { kind?: unknown; sequence?: number };
            return payload.kind === "pin" && (sequence === undefined || payload.sequence === sequence);
        })
        .map(([id]) => id);
}

describe("history pin remote transport", () => {
    it("marks pending parts, publishes after all writes, and reuses unchanged Pin bodies", async () => {
        const store = new MemorySummaryStore();
        const pin = createPin(1, NOW - 1_000, [
            { id: "a.md", rev: "1-a", chunkIds: ["h:chunk-b", "h:chunk-a"] },
        ]);
        const directory = createDirectory([pin]);
        const session = createSession(store);

        await expect(publishHistoryPins(session, DATABASE_ID, directory, NOW)).resolves.toBe("published");
        const writes = store.events.filter(({ operation }) => operation === "write");
        expect(writes.map(({ kind }) => kind)).toEqual(["catalog", "pin", "catalog"]);
        expect(writes[0].id).toBe(catalogOf(store).id);
        expect(writes[1].id).not.toBe(writes[0].id);

        await expect(
            readHistoryPins(createSession(store, DEVICE_B), { deviceId: DEVICE_A, databaseId: DATABASE_ID }, NOW)
        ).resolves.toEqual([{
            sequence: 1,
            capturedAt: pin.capturedAt,
            anchors: [{ id: "a.md", rev: "1-a", chunkIds: ["h:chunk-a", "h:chunk-b"] }],
        }]);

        store.events.length = 0;
        const loadCount = directory.loadCount.value;
        await expect(publishHistoryPins(session, DATABASE_ID, directory, NOW)).resolves.toBe("unchanged");
        expect(directory.loadCount.value).toBe(loadCount);
        expect(store.events.filter(({ operation, kind }) => operation === "read" && kind === "pin")).toHaveLength(0);
    });

    it("splits only an oversized Pin and drops optional chunk IDs when one row cannot fit", async () => {
        const splitStore = new MemorySummaryStore();
        const splitPin = createPin(2, NOW - 1_000, [
            { id: `a${"x".repeat(600_000)}`, rev: "1-a" },
            { id: `b${"y".repeat(600_000)}`, rev: "1-b" },
        ]);
        await expect(
            publishHistoryPins(createSession(splitStore), DATABASE_ID, createDirectory([splitPin]), NOW)
        ).resolves.toBe("published");
        expect(pinPartIds(splitStore, splitPin.sequence)).toHaveLength(2);
        await expect(
            readHistoryPins(createSession(splitStore, DEVICE_B), { deviceId: DEVICE_A, databaseId: DATABASE_ID }, NOW)
        ).resolves.toEqual([splitPin]);

        const optionalStore = new MemorySummaryStore();
        const optionalPin = createPin(3, NOW - 1_000, [
            { id: "single-row.md", rev: "1-a", chunkIds: [`h:${"z".repeat(1_050_000)}`] },
        ]);
        await expect(
            publishHistoryPins(createSession(optionalStore), DATABASE_ID, createDirectory([optionalPin]), NOW)
        ).resolves.toBe("published");
        await expect(
            readHistoryPins(createSession(optionalStore, DEVICE_B), { deviceId: DEVICE_A, databaseId: DATABASE_ID }, NOW)
        ).resolves.toEqual([{
            sequence: optionalPin.sequence,
            capturedAt: optionalPin.capturedAt,
            anchors: [{ id: "single-row.md", rev: "1-a" }],
        }]);
    });

    it("keeps the newest and oldest representative Pins within the owner byte budget", async () => {
        const store = new MemorySummaryStore();
        store.size = (payload, actualBytes) =>
            (payload as { kind?: unknown }).kind === "pin" ? 600_000 : actualBytes;
        const pins = Array.from({ length: 32 }, (_, index) => createPin(index + 1));

        await expect(
            publishHistoryPins(createSession(store), DATABASE_ID, createDirectory(pins), NOW)
        ).resolves.toBe("published");
        const result = await readHistoryPins(
            createSession(store, DEVICE_B),
            { deviceId: DEVICE_A, databaseId: DATABASE_ID },
            NOW
        );
        expect(result).toHaveLength(26);
        expect(result?.map(({ sequence }) => sequence)).toContain(32);
        expect(result?.map(({ sequence }) => sequence)).toContain(1);
        expect(result?.every(({ anchors }) => anchors.length === 1)).toBe(true);
    });

    it("preserves a previous catalogue when the newest Pin is oversized and accepts a later smaller Pin", async () => {
        const store = new MemorySummaryStore();
        let rejectSequenceTwo = false;
        store.size = (payload, actualBytes) => {
            const value = payload as { kind?: unknown; sequence?: number };
            return rejectSequenceTwo && value.kind === "pin" && value.sequence === 2 ? 1_000_001 : actualBytes;
        };
        const first = createPin(1);
        const session = createSession(store);
        await expect(publishHistoryPins(session, DATABASE_ID, createDirectory([first]), NOW)).resolves.toBe("published");
        const oldCatalog = catalogOf(store).document;

        rejectSequenceTwo = true;
        const oversized = createPin(2);
        await expect(
            publishHistoryPins(session, DATABASE_ID, createDirectory([first, oversized]), NOW)
        ).resolves.toBe("pin-too-large");
        expect(catalogOf(store).document).toEqual(oldCatalog);

        const smaller = createPin(3);
        await expect(
            publishHistoryPins(session, DATABASE_ID, createDirectory([first, oversized, smaller]), NOW)
        ).resolves.toBe("published");
        const result = await readHistoryPins(
            createSession(store, DEVICE_B),
            { deviceId: DEVICE_A, databaseId: DATABASE_ID },
            NOW
        );
        expect(result?.map(({ sequence }) => sequence)).toEqual([1, 3]);
    });

    it("prunes only expired Pins for the requested database and accepts opaque local revisions", async () => {
        const store = new MemorySummaryStore();
        const capturedAt = NOW - HISTORY_PIN_MAX_AGE_MS + 1_000;
        const expiring = createPin(1, capturedAt);
        const retained = createPin(2, NOW - 1_000);
        await expect(
            publishHistoryPins(createSession(store), DATABASE_ID, createDirectory([expiring, retained]), NOW)
        ).resolves.toBe("published");
        expect(catalogOf(store).document.rev).toBe("0-2");
        const expiredPart = pinPartIds(store, expiring.sequence)[0];

        await expect(
            pruneExpiredHistoryPins(
                createSession(store, DEVICE_B),
                { deviceId: DEVICE_A, databaseId: DATABASE_ID },
                NOW + 1_000
            )
        ).resolves.toBe("pruned");
        expect(store.documents.has(expiredPart)).toBe(false);
        expect(store.prepared.some(({ kind, expectedRev }) => kind === "catalog" && expectedRev === "0-2")).toBe(true);
        expect(store.events.some(({ operation, rev }) => operation === "remove" && rev === "0-1")).toBe(true);
        await expect(
            readHistoryPins(createSession(store, DEVICE_B), { deviceId: DEVICE_A, databaseId: DATABASE_ID }, NOW + 1_000)
        ).resolves.toEqual([retained]);
        await expect(
            readHistoryPins(
                createSession(store, DEVICE_B),
                { deviceId: DEVICE_A, databaseId: "different-physical-database" },
                NOW + 1_000
            )
        ).resolves.toBeUndefined();
    });

    it("keeps older Pins readable when a participant's newest timestamp is slightly ahead", async () => {
        const store = new MemorySummaryStore();
        const older = createPin(1, NOW - 1_000);
        const ahead = createPin(2, NOW + 1_000);
        await expect(
            publishHistoryPins(
                createSession(store),
                DATABASE_ID,
                createDirectory([older, ahead]),
                NOW + 1_001
            )
        ).resolves.toBe("published");

        await expect(
            readHistoryPins(createSession(store, DEVICE_B), { deviceId: DEVICE_A, databaseId: DATABASE_ID }, NOW)
        ).resolves.toEqual([older]);
    });

    it("does not accept an incomplete Pin and reclaims pending parts after an interrupted upload", async () => {
        const store = new MemorySummaryStore();
        const pin = createPin(4, NOW - 1_000, [
            { id: `a${"x".repeat(600_000)}`, rev: "1-a" },
            { id: `b${"y".repeat(600_000)}`, rev: "1-b" },
        ]);
        store.failPartWrite = (payload) => (payload as { part?: number }).part === 1;
        await expect(
            publishHistoryPins(createSession(store), DATABASE_ID, createDirectory([pin]), NOW)
        ).resolves.toBe("unavailable");
        await expect(
            readHistoryPins(createSession(store, DEVICE_B), { deviceId: DEVICE_A, databaseId: DATABASE_ID }, NOW)
        ).resolves.toEqual([]);

        store.failPartWrite = undefined;
        await expect(
            publishHistoryPins(createSession(store), DATABASE_ID, createDirectory([pin]), NOW)
        ).resolves.toBe("published");
        const result = await readHistoryPins(
            createSession(store, DEVICE_B),
            { deviceId: DEVICE_A, databaseId: DATABASE_ID },
            NOW
        );
        expect(result).toEqual([pin]);
    });

    it("keeps staged parts when the final catalogue write response is uncertain", async () => {
        const store = new MemorySummaryStore();
        store.failAfterCatalogWrite = 2;
        const pin = createPin(5);

        await expect(
            publishHistoryPins(createSession(store), DATABASE_ID, createDirectory([pin]), NOW)
        ).resolves.toBe("unavailable");
        expect(pinPartIds(store, pin.sequence)).toHaveLength(1);
        await expect(
            readHistoryPins(createSession(store, DEVICE_B), { deviceId: DEVICE_A, databaseId: DATABASE_ID }, NOW)
        ).resolves.toEqual([pin]);
    });
});
