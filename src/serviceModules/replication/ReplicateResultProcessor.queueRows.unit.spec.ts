import { reactiveSource } from "octagonal-wheels/dataobject/reactive";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { describe, expect, it, vi } from "vitest";
import type { EntryDoc } from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    createReplicationResultQueueStore,
    type FileReflectionResult,
    type ReplicationResultQueueBacking,
    type ReplicationResultQueueWrite,
} from "@vrtmrz/livesync-commonlib/replication";
import { ReplicateResultProcessor } from "./ReplicateResultProcessor";
import type { ReplicationResultQueue } from "./replicationResultQueueRows";

const LEGACY_KEY = "replicationResultProcessorSnapshot";
const ROW_PREFIX = "replication-result-queue:v1:";

function note(id: string, rev = "1-test"): PouchDB.Core.ExistingDocument<EntryDoc> {
    return {
        _id: id,
        _rev: rev,
        path: `${id}.md`,
        ctime: 1,
        mtime: 2,
        size: 1,
        children: [],
        datatype: "plain",
        type: "plain",
        eden: {},
    } as unknown as PouchDB.Core.ExistingDocument<EntryDoc>;
}

/** Key-value storage which applies each batch atomically and records what every batch wrote. */
function memoryStorage(initial: Record<string, unknown> = {}) {
    const entries = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)]));
    const batches: ReplicationResultQueueWrite[][] = [];
    const state: { failure?: "before" | "after" } = {};
    const backing: ReplicationResultQueueBacking = {
        read: async (key) => (entries.has(key) ? (JSON.parse(entries.get(key)!) as unknown) : undefined),
        listKeys: async (prefix) => [...entries.keys()].filter((key) => key.startsWith(prefix)),
        writeBatch: async (operations) => {
            const failure = state.failure;
            if (failure === "before") throw new Error("write failed");
            batches.push([...operations]);
            for (const operation of operations) {
                if (operation.kind === "delete") entries.delete(operation.key);
                else entries.set(operation.key, JSON.stringify(operation.value));
            }
            if (failure === "after") throw new Error("commit outcome unknown");
        },
    };
    const rows = () =>
        [...entries.entries()]
            .filter(([key]) => key.startsWith(ROW_PREFIX))
            .map(([, value]) => JSON.parse(value) as { kind: string; id: string; order: number; payload: EntryDoc })
            .sort((a, b) => a.order - b.order);
    return {
        entries,
        batches,
        rows,
        /** Fail every write, either before it is applied or after it has been committed. */
        failWrites: (failure: "before" | "after" | undefined) => {
            state.failure = failure;
        },
        open: (): ReplicationResultQueue => createReplicationResultQueueStore(backing),
    };
}

function setup(storage: ReturnType<typeof memoryStorage>, options: { waitForDatabaseReset?: boolean } = {}) {
    let ready = false;
    let queue = storage.open();
    const reflected: string[] = [];
    const reflection = { gate: Promise.resolve() };
    const setSnapshot = vi.fn(async () => undefined);
    const replicationResultCount = reactiveSource(0);
    const localDatabase = {
        localDatabase: {},
        onNewLeaf: vi.fn(),
        getRaw: vi.fn(async (id: string) => note(id)),
        readDBEntryFromMeta: vi.fn(async (entry: object) => ({ ...entry, data: "x" })),
    };
    const processor = new ReplicateResultProcessor(
        {
            getReplicationResultQueue: () => queue,
            runLocalApplicationActivity: async (task: () => unknown) => await task(),
            services: {
                appLifecycle: { isReady: () => ready, isSuspended: () => false },
                database: {
                    isDatabaseReady: () => true,
                    localDatabase,
                    localDatabaseDirect: localDatabase,
                    onLocalDatabaseError: vi.fn(),
                },
                keyValueDB: { kvDB: { set: setSnapshot, get: vi.fn(async () => undefined) } },
                path: { getPath: (entry: { path: string }) => entry.path },
                replication: {
                    databaseQueueCount: reactiveSource(0),
                    storageApplyingCount: reactiveSource(0),
                    replicationResultCount,
                    reflectionRecovery: { canRetainFailedReflection: () => false, canRetryResource: () => false },
                    processVirtualDocument: vi.fn(async () => false),
                    processOptionalSynchroniseResult: vi.fn(async () => false),
                    processSynchroniseResult: vi.fn(async (entry: { _id: string }): Promise<FileReflectionResult> => {
                        await reflection.gate;
                        reflected.push(entry._id);
                        return { status: "completed" };
                    }),
                },
                replicator: { onCloseActiveReplication: vi.fn() },
                setting: {
                    currentSettings: () => ({
                        maxMTimeForReflectEvents: 0,
                        suspendParseReplicationResult: false,
                        pathNormalizationVersion: 0,
                    }),
                },
                vault: {
                    isTargetFile: vi.fn(async () => true),
                    isFileSizeTooLarge: vi.fn(() => false),
                    isValidPath: vi.fn(() => true),
                },
            },
        } as never,
        options.waitForDatabaseReset
    );
    return {
        processor,
        reflected,
        reflection,
        setSnapshot,
        replicationResultCount,
        save: () => (processor as unknown as { _takeSnapshot(): Promise<void> })._takeSnapshot(),
        becomeReady: () => {
            ready = true;
            processor.continueHeldDocuments();
        },
        reopenStorage: () => {
            queue = storage.open();
        },
    };
}

const written = (batch: ReplicationResultQueueWrite[]) =>
    batch.map((operation) =>
        operation.kind === "upsert" ? `${operation.value.kind} ${operation.value.id}` : "delete"
    );

describe("ReplicateResultProcessor with a row store", () => {
    it("writes only the rows which changed as items are queued, processed, and completed", async () => {
        const storage = memoryStorage();
        const { processor, save, becomeReady, reflection, reflected, replicationResultCount, setSnapshot } =
            setup(storage);
        const release = promiseWithResolvers<void>();
        reflection.gate = release.promise;

        processor.enqueueAll([note("a"), note("b"), note("c")]);
        await save();
        expect(storage.batches).toHaveLength(1);
        expect(storage.rows().map((row) => [row.kind, row.payload._id])).toEqual([
            ["queued", "a"],
            ["queued", "b"],
            ["queued", "c"],
        ]);
        const ids = storage.rows().map((row) => row.id);

        processor.enqueueAll([note("d")]);
        await save();
        expect(storage.batches).toHaveLength(2);
        expect(storage.batches[1]).toHaveLength(1);
        expect(storage.batches[1][0]).toMatchObject({ kind: "upsert", value: { kind: "queued", payload: note("d") } });

        becomeReady();
        await vi.waitFor(() => expect(storage.rows().every((row) => row.kind === "processing")).toBe(true));
        // Each item moved by rewriting its own row, which kept its ID and order.
        expect(
            storage
                .rows()
                .slice(0, 3)
                .map((row) => row.id)
        ).toEqual(ids);
        const upserts = storage.batches.flat().filter((operation) => operation.kind === "upsert");
        expect(upserts).toHaveLength(8);

        release.resolve();
        await vi.waitFor(() => expect(replicationResultCount.value).toBe(0));
        await save();
        expect(reflected.sort()).toEqual(["a", "b", "c", "d"]);
        expect(storage.entries.size).toBe(0);
        const operations = storage.batches.flat();
        expect(operations.filter((operation) => operation.kind === "upsert")).toHaveLength(8);
        expect(operations.filter((operation) => operation.kind === "delete")).toHaveLength(4);
        expect(setSnapshot).not.toHaveBeenCalled();
    });

    it("replays processing rows before queued rows, ahead of arrivals, keeping their IDs", async () => {
        const storage = memoryStorage();
        const seed = storage.open();
        await seed.load();
        await seed.commit([
            { kind: "upsert", row: { kind: "queued", id: "second", order: 5, payload: note("queued") } },
            { kind: "upsert", row: { kind: "processing", id: "first", order: 4, payload: note("in-flight") } },
        ]);
        storage.batches.length = 0;
        const { processor, save } = setup(storage);

        processor.enqueueAll([note("arrived")]);
        await processor.restoreFromSnapshotOnce();
        await save();

        expect(storage.rows().map((row) => [row.kind, row.id, row.payload._id])).toEqual([
            ["queued", "first", "in-flight"],
            ["queued", "second", "queued"],
            ["queued", expect.any(String), "arrived"],
        ]);
        // The queued row kept its place, so only the interrupted item and the arrival were written.
        expect(storage.batches.flat().map((operation) => operation.key)).toEqual(
            expect.arrayContaining([`${ROW_PREFIX}first`])
        );
        expect(storage.batches.flat().some((operation) => operation.key === `${ROW_PREFIX}second`)).toBe(false);
    });

    it("migrates a legacy snapshot to rows, and deletes the rows of duplicates which replay drops", async () => {
        const storage = memoryStorage({
            [LEGACY_KEY]: {
                queued: [note("b"), note("a"), { _id: "h:chunk", _rev: "1-x", type: "leaf", data: "" }],
                processing: [note("a")],
            },
        });
        const { processor, save } = setup(storage);

        await processor.restoreFromSnapshotOnce();
        await save();

        expect(storage.entries.has(LEGACY_KEY)).toBe(false);
        expect(storage.rows().map((row) => [row.kind, row.id, row.payload._id])).toEqual([
            ["queued", "legacy:processing:0", "a"],
            ["queued", "legacy:queued:0", "b"],
        ]);
    });

    it("saves the changes replay made even when nothing is left to run", async () => {
        const storage = memoryStorage({
            [LEGACY_KEY]: { queued: [{ _id: "h:chunk", _rev: "1-x", type: "leaf", data: "" }], processing: [] },
        });
        const { processor } = setup(storage);

        await processor.restoreFromSnapshotOnce();

        await vi.waitFor(() => expect(storage.entries.size).toBe(0));
    });

    it("writes a row again after a failed write, and deletes one whose write had an unknown outcome", async () => {
        const storage = memoryStorage();
        const { processor, save, becomeReady, replicationResultCount } = setup(storage);

        storage.failWrites("before");
        processor.enqueueAll([note("a")]);
        await expect(save()).rejects.toThrow("write failed");
        expect(storage.rows()).toEqual([]);
        storage.failWrites(undefined);
        await save();
        expect(storage.rows().map((row) => row.payload._id)).toEqual(["a"]);

        // Rows are committed although their writes report a failure, and the items complete before the next save.
        storage.failWrites("after");
        processor.enqueueAll([note("b")]);
        await expect(save()).rejects.toThrow("commit outcome unknown");
        expect(storage.rows().map((row) => row.payload._id)).toEqual(["a", "b"]);
        becomeReady();
        await vi.waitFor(() => expect(replicationResultCount.value).toBe(0));
        storage.failWrites(undefined);
        await save();

        expect(storage.entries.size).toBe(0);
    });

    it("keeps the stored queue until a startup database reset succeeds, then discards it without replay", async () => {
        const storage = memoryStorage({ [LEGACY_KEY]: { queued: [note("old")], processing: [] } });
        const { processor, save, becomeReady, reflected } = setup(storage, { waitForDatabaseReset: true });
        becomeReady();

        processor.enqueueAll([note("held")]);
        await processor.restoreFromSnapshotOnce();
        await save();
        await processor.pauseForDatabaseRecovery();
        processor.resumeAfterDatabaseRecovery();
        expect(storage.batches).toEqual([]);
        expect(storage.entries.has(LEGACY_KEY)).toBe(true);

        await processor.completeStartupDatabaseReset();
        expect(storage.entries.size).toBe(0);

        processor.enqueueAll([note("new")]);
        await vi.waitFor(() => expect(reflected).toEqual(["new"]));
    });

    it("leaves the stored queue in place when discarding it fails, and discards it on the next reset", async () => {
        const storage = memoryStorage({ [LEGACY_KEY]: { queued: [note("old")], processing: [] } });
        const { processor } = setup(storage, { waitForDatabaseReset: true });

        storage.failWrites("before");
        await expect(processor.completeStartupDatabaseReset()).rejects.toThrow("write failed");
        expect(storage.entries.has(LEGACY_KEY)).toBe(true);
        expect(processor.isSuspended).toBe(true);
        storage.failWrites(undefined);

        await processor.completeStartupDatabaseReset();
        expect(storage.entries.size).toBe(0);
    });

    it("reconciles with the stored rows when the host reopens its storage", async () => {
        const storage = memoryStorage();
        const { processor, save, reopenStorage } = setup(storage);
        processor.enqueueAll([note("a"), note("b")]);
        await save();
        storage.batches.length = 0;

        reopenStorage();
        processor.enqueueAll([note("c")]);
        await save();

        expect(storage.batches.map(written)).toEqual([[expect.stringMatching(/^queued /)]]);
        expect(storage.rows().map((row) => row.payload._id)).toEqual(["a", "b", "c"]);
    });

    it("gives a second occurrence of the same document revision a row of its own", async () => {
        const storage = memoryStorage();
        const { processor, save, becomeReady, reflection, replicationResultCount } = setup(storage);
        const release = promiseWithResolvers<void>();
        reflection.gate = release.promise;
        const document = note("a");

        processor.enqueueAll([document]);
        becomeReady();
        await vi.waitFor(() => expect(storage.rows().map((row) => row.kind)).toEqual(["processing"]));
        processor.enqueueAll([document]);
        await vi.waitFor(() => expect(storage.rows().map((row) => row.kind)).toEqual(["processing", "processing"]));

        expect(new Set(storage.rows().map((row) => row.id)).size).toBe(2);

        release.resolve();
        await vi.waitFor(() => expect(replicationResultCount.value).toBe(0));
        await save();
        expect(storage.entries.size).toBe(0);
    });
});
