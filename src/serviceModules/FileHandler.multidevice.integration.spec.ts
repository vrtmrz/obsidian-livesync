import { afterEach, describe, expect, it, vi } from "vitest";
import PouchDB from "pouchdb-core";
import MemoryAdapter from "pouchdb-adapter-memory";
import HttpAdapter from "pouchdb-adapter-http";
import replication from "pouchdb-replication";
import type {
    EntryDoc,
    FilePath,
    FilePathWithPrefix,
    UXFileInfo,
    UXFileInfoStub,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    AUTO_MERGED,
    DEFAULT_SETTINGS,
    LEAVE_TO_SUBSEQUENT,
    MISSING_OR_ERROR,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { compareMTime, createTextBlob, readContent } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { getStoragePathComparisonKey } from "@vrtmrz/livesync-commonlib/storage";
import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import { LiveSyncLocalDB, type LiveSyncLocalDBEnv } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import {
    ServiceDatabaseFileAccessBase,
    type ServiceDatabaseFileAccessDependencies,
} from "@vrtmrz/livesync-commonlib/compat/serviceModules/ServiceDatabaseFileAccessBase";
import type { ServiceFileHandlerDependencies } from "@vrtmrz/livesync-commonlib/compat/serviceModules/ServiceFileHandlerBase";
import type { FileReflectionProvenanceRecord } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileReflectionProvenance";
import { ServiceFileHandler } from "./FileHandler";
import {
    createConflictResolutionOperations,
    type ConflictResolutionOperationsDependencies,
} from "@/serviceFeatures/conflictResolution/operations";
import {
    createInteractiveConflictResolutionOperations,
    type InteractiveConflictResolutionOperationsDependencies,
} from "@/serviceFeatures/interactiveConflictResolution/operations";
import { runCommand } from "@/apps/cli/commands/runCommand";
import type { CLICommandContext } from "@/apps/cli/commands/types";

PouchDB.plugin(MemoryAdapter).plugin(HttpAdapter).plugin(replication);
const path = "multi-device.txt" as FilePathWithPrefix;
const old = "Original content\n";
const oldTime = 1_000_000;
const caseRenameFromPath = "Tasks/example note.md" as FilePathWithPrefix;
const caseRenameToPath = "Tasks/Example note.md" as FilePathWithPrefix;
const caseRenameOriginal = '---\ntitle: "[[example note]]"\n---\n';
const caseRenameUpdated = '---\ntitle: "[[Example note]]"\n---\n';
class TestHandler extends ServiceFileHandler {}

function makeFile(body: string, mtime = oldTime, filePath: UXFileInfo["path"] = path): UXFileInfo {
    return {
        name: filePath,
        path: filePath,
        stat: { type: "file", ctime: oldTime, mtime, size: new Blob([body]).size },
        body: createTextBlob(body),
    };
}

async function makeDevice(
    name: string,
    {
        handleFilenameCaseSensitive = true,
        pathNormalizationVersion = 0,
        initialFile = makeFile(old),
    }: {
        handleFilenameCaseSensitive?: boolean;
        pathNormalizationVersion?: 0 | 1;
        initialFile?: UXFileInfo | null;
    } = {}
) {
    const db = new PouchDB<EntryDoc>(name, { adapter: "memory" });
    const reflection = new Map<FilePathWithPrefix, FileReflectionProvenanceRecord>();
    const storage = new Map<string, UXFileInfo>();
    const fileKey = (value: string) =>
        getStoragePathComparisonKey(value as FilePath, { handleFilenameCaseSensitive, pathNormalizationVersion });
    const setStorage = (file: UXFileInfo) => storage.set(fileKey(file.path), file);
    if (initialFile) {
        setStorage(initialFile);
    }
    const settings = {
        ...DEFAULT_SETTINGS,
        handleFilenameCaseSensitive,
        pathNormalizationVersion,
        useOnlyLocalChunk: true,
        writeDocumentsIfConflicted: false,
    };
    const setting = { currentSettings: () => settings };
    const pathService = {
        path2id: (value: string) => Promise.resolve(fileKey(value)),
        id2path: (id: string, entry?: { path?: string }) => entry?.path ?? id,
        getPath: (entry: { path: FilePathWithPrefix }) => entry.path,
        compareFileFreshness: (file: UXFileInfo, entry: { mtime: number }) =>
            compareMTime(file.stat.mtime, entry.mtime),
        markChangesAreSame: vi.fn(),
    };
    const events = createLiveSyncEventHub();
    const API = { addLog: vi.fn() };
    const localDatabase = new LiveSyncLocalDB(name, {
        services: {
            API,
            setting,
            path: pathService,
            context: { events },
            database: { createPouchDBInstance: () => db },
            databaseEvents: {
                onDatabaseInitialisation: () => Promise.resolve(true),
                onDatabaseHasReady: () => Promise.resolve(true),
                onCloseDatabase: () => Promise.resolve(true),
                onUnloadDatabase: () => Promise.resolve(true),
            },
            replicator: { onCloseActiveReplication: () => Promise.resolve(true) },
        },
    } as unknown as LiveSyncLocalDBEnv);
    await expect(localDatabase.initializeDatabase()).resolves.toBe(true);
    const getStub = (value: string): Promise<UXFileInfoStub | null> => {
        const file = storage.get(fileKey(value));
        return Promise.resolve(file ? { name: file.name, path: file.path, stat: file.stat } : null);
    };
    const storageAccess = {
        getStub,
        getFileStub: getStub,
        readStubContent: (file: UXFileInfoStub) => Promise.resolve(storage.get(fileKey(file.path)) ?? null),
        ensureDir: () => Promise.resolve(true),
        writeFileAuto: vi.fn((filePath: FilePathWithPrefix, body: string, times: { mtime: number }) => {
            const existing = storage.get(fileKey(filePath));
            setStorage(makeFile(body, times.mtime, existing?.path ?? filePath));
            return Promise.resolve(true);
        }),
        renameFile: async (file: UXFileInfoStub, newPath: FilePathWithPrefix) => {
            const current = storage.get(fileKey(file.path));
            if (!current) {
                return false;
            }
            storage.delete(fileKey(file.path));
            setStorage({ ...current, name: newPath, path: newPath });
            return await getStub(newPath);
        },
        deleteVaultItem: (value: string) => Promise.resolve(storage.delete(fileKey(value))),
        stat: (value: string) => Promise.resolve(storage.get(fileKey(value))?.stat ?? null),
        touched: () => Promise.resolve(),
        triggerFileEvent: vi.fn(),
    };
    const conflict = { reportConflictStatus: vi.fn(), queueCheckFor: vi.fn(), queueCheckForIfOpen: vi.fn() };
    const services = {
        API,
        path: pathService,
        setting,
        events,
        database: { localDatabase },
        vault: { isTargetFile: () => Promise.resolve(true), isFileSizeTooLarge: () => false },
        storageAccess,
        conflict,
        fileReflectionProvenance: {
            get: (value: FilePathWithPrefix) => Promise.resolve(reflection.get(value)),
            set: (value: FilePathWithPrefix, record: FileReflectionProvenanceRecord) => {
                reflection.set(value, record);
                return Promise.resolve();
            },
            delete: (value: FilePathWithPrefix) => {
                reflection.delete(value);
                return Promise.resolve();
            },
        },
        fileProcessing: { processFileEvent: { addHandler: vi.fn() } },
        replication: { processSynchroniseResult: { addHandler: vi.fn() } },
    } as unknown as ServiceFileHandlerDependencies & ServiceDatabaseFileAccessDependencies;
    const access = new ServiceDatabaseFileAccessBase(services);
    (services as ServiceFileHandlerDependencies).databaseFileAccess = access;
    const handler = new TestHandler(services);
    return {
        db,
        localDatabase,
        access,
        handler,
        conflict,
        reflection,
        storageAccess,
        settings,
        services,
        getStorage: (filePath = path) => {
            const file = storage.get(fileKey(filePath));
            if (!file) {
                throw new Error(`Missing storage file: ${filePath}`);
            }
            return file;
        },
        setStorage,
    };
}

type Device = Awaited<ReturnType<typeof makeDevice>>;

function unexpectedMergeServiceCall(): never {
    throw new Error("Unexpected host service call in the merge-save test");
}

function makeMergeSaveDependencies(device: Device) {
    return {
        events: device.services.events,
        path: device.services.path,
        databaseFileAccess: device.access,
        localDatabase: () => device.localDatabase,
        vault: { getActiveFilePath: () => undefined },
        appLifecycle: { isSuspended: () => false },
        replication: { replicateUnattendedByEvent: unexpectedMergeServiceCall },
        conflict: {
            reportConflictStatus: device.conflict.reportConflictStatus,
            scanConflictStatus: unexpectedMergeServiceCall,
            queueCheckFor: device.conflict.queueCheckFor,
            ensureAllProcessed: unexpectedMergeServiceCall,
            resolveByUserInteraction: unexpectedMergeServiceCall,
            resolveByDeletingRevision:
                vi.fn<ConflictResolutionOperationsDependencies["conflict"]["resolveByDeletingRevision"]>(),
        },
        log: vi.fn<InteractiveConflictResolutionOperationsDependencies["log"]>(),
    };
}

function requiredEnvironment(name: "hostname" | "username" | "password"): string {
    const value = process.env[name];
    if (!value) throw new Error(`Missing integration-test environment variable: ${name}`);
    return value;
}

/** Read every non-deleted leaf, including branches which are not the winner. */
async function leaves(db: PouchDB.Database<EntryDoc>, id: string = path) {
    const docs = await db.get(id, { open_revs: "all", revs: true });
    return docs
        .flatMap((result) => ("ok" in result && !result.ok._deleted ? [result.ok] : []))
        .sort((left, right) => left._rev.localeCompare(right._rev));
}

async function revisionContent(device: Device, rev: string, filePath = path) {
    const entry = await device.access.fetchEntry(filePath, rev, true);
    if (!entry) throw new Error(`Missing content for ${rev}`);
    return readContent(entry);
}

/** Exercise the real CLI dispatcher and conflict operations with the fixture's real DB services. */
async function resolveFromCLI(device: Device, keep: string) {
    const operations = createConflictResolutionOperations({
        events: device.services.events,
        conflict: device.conflict,
        path: device.services.path,
        databaseFileAccess: device.access,
        fileHandler: device.handler,
        log: vi.fn(),
    } as unknown as ConflictResolutionOperationsDependencies);
    const context = {
        databasePath: "/fixture",
        vaultPath: "/fixture",
        core: {
            services: {
                context: { standardIo: { writeStdout: vi.fn(), writeStderr: vi.fn() } },
                control: { activated: Promise.resolve() },
                database: device.services.database,
                conflict: { resolveByDeletingRevision: operations.resolveByDeletingRevision },
            },
            serviceModules: { databaseFileAccess: device.access, fileHandler: device.handler },
        },
    } as unknown as CLICommandContext;
    await expect(runCommand({ command: "resolve", commandArgs: [path, keep] }, context)).resolves.toBe(true);
}

describe("file provenance across multiple devices and real CouchDB", () => {
    const databases: PouchDB.Database<EntryDoc>[] = [];
    const owners: LiveSyncLocalDB[] = [];
    afterEach(async () => {
        for (const owner of owners.splice(0)) {
            owner.offRemoteChunkFetchedHandler?.();
            await owner.managers.teardownManagers();
        }
        const results = await Promise.allSettled(databases.splice(0).map((db) => db.destroy()));
        for (const result of results) if (result.status === "rejected") throw result.reason;
    });

    async function makeRemote(name: string) {
        const remote = new PouchDB<EntryDoc>(`${requiredEnvironment("hostname").replace(/\/+$/u, "")}/${name}`, {
            adapter: "http",
            auth: { username: requiredEnvironment("username"), password: requiredEnvironment("password") },
        });
        databases.push(remote);
        await remote.info();
        return remote;
    }

    async function registerDevice(...args: Parameters<typeof makeDevice>) {
        const device = await makeDevice(...args);
        owners.push(device.localDatabase);
        databases.push(device.db);
        return device;
    }

    it.each([
        { method: "Sensible merge", filter: "excluded" },
        { method: "Concat both", filter: "excluded" },
        { method: "Sensible merge", filter: "included" },
        { method: "Concat both", filter: "included" },
    ])("merge save with $method when the recorded filename is $filter", async ({ method, filter }) => {
        const filtered = filter === "excluded";
        const queryPath = "Cafe\u0301.md" as FilePathWithPrefix;
        const recordedPath = "Café.md" as FilePathWithPrefix;
        const device = await registerDevice(`merge-save-${crypto.randomUUID()}`, {
            initialFile: null,
            pathNormalizationVersion: 1,
        });
        const revisionContents = ["Title\nEdited left\nRight slot\n", "Title\nLeft slot\nEdited right\n"];
        const root = await device.access.storeWithBaseRevision(
            makeFile("Title\nLeft slot\nRight slot\n", oldTime, recordedPath),
            undefined
        );
        if (root === false) throw new Error("Could not store the merge base");
        const id = await device.services.path.path2id(queryPath);
        expect(await device.services.path.path2id(recordedPath)).toBe(id);
        for (const [i, content] of revisionContents.entries()) {
            expect(
                await device.access.storeWithBaseRevision(makeFile(content, oldTime + i + 1, recordedPath), root)
            ).toEqual(expect.any(String));
        }
        const revisions = (await leaves(device.db, id)).map(({ _rev }) => _rev);
        expect(revisions).toHaveLength(2);
        const winner = await device.db.get(id);

        if (filtered) {
            device.settings.syncIgnoreRegEx = "^Café[.]md$" as typeof device.settings.syncIgnoreRegEx;
        }
        vi.spyOn(device.services.vault, "isTargetFile").mockImplementation((file) =>
            Promise.resolve(device.localDatabase.isTargetFile(typeof file === "string" ? file : file.path))
        );
        expect(await device.services.vault.isTargetFile(queryPath)).toBe(true);
        expect(await device.services.vault.isTargetFile(recordedPath)).toBe(!filtered);

        const dependencies = makeMergeSaveDependencies(device);
        const { conflict, log } = dependencies;
        const operations = createConflictResolutionOperations({
            ...dependencies,
            fileHandler: device.handler,
            storageAccess: { getFileNames: unexpectedMergeServiceCall },
            currentSettings: () => ({ ...device.settings, disableMarkdownAutoMerge: method === "Concat both" }),
        });
        conflict.resolveByDeletingRevision.mockImplementation(operations.resolveByDeletingRevision);

        const result = await operations.checkConflictAndPerformAutoMerge(queryPath);
        let mergedContent = "Title\nEdited left\nEdited right\n";
        if (method === "Sensible merge") {
            expect(result).toBe(filtered ? MISSING_OR_ERROR : AUTO_MERGED);
        } else {
            if (typeof result !== "object") {
                throw new Error("Could not prepare a conflict comparison");
            }
            const interactive = createInteractiveConflictResolutionOperations({
                database: { isDatabaseReady: () => true },
                ...dependencies,
                signal: new AbortController().signal,
                confirm: { askSelectString: unexpectedMergeServiceCall, askInPopup: unexpectedMergeServiceCall },
                currentSettings: () => ({ ...device.settings, syncAfterMerge: false }),
                createDialogue: () => ({ open: vi.fn(), waitForResult: () => Promise.resolve(LEAVE_TO_SUBSEQUENT) }),
            });
            await interactive.resolveByUserInteraction(queryPath, result);
            mergedContent = result.diff.map(([, fragment]) => fragment).join("");
        }

        const currentLeaves = await leaves(device.db, id);
        if (!filtered) {
            expect(currentLeaves).toHaveLength(1);
            const current = await device.db.get(id, { revs: true });
            expect(current).toHaveProperty("path", recordedPath);
            expect(current._revisions?.ids[1]).toBe(winner._rev.split("-")[1]);
            expect(revisionContents).not.toContain(mergedContent);
            expect(await revisionContent(device, current._rev, queryPath)).toBe(mergedContent);
            expect(conflict.resolveByDeletingRevision).toHaveBeenCalledExactlyOnceWith(
                queryPath,
                revisions.find((revision) => revision !== winner._rev),
                method === "Sensible merge" ? "Sensible" : "UI Concatenated"
            );
            return;
        }
        expect.soft(currentLeaves.map(({ _rev }) => _rev)).toEqual(revisions);
        expect.soft(conflict.resolveByDeletingRevision).not.toHaveBeenCalled();
        const messages = log.mock.calls.map(([message]) => message);
        expect.soft(messages).toContainEqual(
            `Could not save the ${method === "Sensible merge" ? "merged" : "combined"} text for '${recordedPath}'.`
        );
        expect
            .soft(messages)
            .not.toContainEqual(expect.stringMatching(/The text was combined|has been merged automatically/));
        const currentContents = await Promise.all(revisions.map((rev) => revisionContent(device, rev, queryPath)));
        expect(currentContents.sort()).toEqual(revisionContents.sort());
    });

    /** Replication deliberately precedes file reflection, modelling a delayed storage event. */
    async function conflictedDevices(count: number) {
        const name = `livesync-provenance-${crypto.randomUUID()}`;
        const remote = await makeRemote(name);
        const devices: Device[] = [];
        for (let i = 0; i < count; i++) {
            devices.push(await registerDevice(`${name}-${i}`));
        }
        const root = await devices[0].access.storeWithBaseRevision(makeFile(old), undefined, true);
        if (!root) throw new Error("Could not create the shared original revision");
        await devices[0].db.replicate.to(remote);
        const revisions: string[] = [];
        for (const [index, device] of devices.entries()) {
            await device.db.replicate.from(remote);
            device.reflection.set(path, { revision: root });
            // All devices edit while disconnected. Equal mtimes rule out timestamp-based detection.
            device.setStorage(makeFile(`Edited on device ${index}\n`));
            await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
            revisions.push((await device.db.get(path))._rev);
        }
        // Reverse upload order so the fixture does not rely on the first writer winning.
        for (const device of [...devices].reverse()) await device.db.replicate.to(remote);
        for (const device of devices) {
            await device.db.replicate.from(remote);
            expect((await leaves(device.db)).map((doc) => doc._rev)).toEqual([...revisions].sort());
            expect(await Promise.all(revisions.map((rev) => revisionContent(device, rev)))).toEqual(
                devices.map((_, index) => `Edited on device ${index}\n`)
            );
        }
        expect(await leaves(remote)).toHaveLength(count);
        return { devices, remote, root, revisions };
    }

    async function caseRenameDevices() {
        const name = `livesync-case-rename-${crypto.randomUUID()}`;
        const remote = await makeRemote(name);
        const source = await registerDevice(`${name}-source`, {
            handleFilenameCaseSensitive: false,
            initialFile: makeFile(caseRenameOriginal, oldTime, caseRenameFromPath),
        });
        const receiver = await registerDevice(`${name}-receiver`, {
            handleFilenameCaseSensitive: false,
            initialFile: null,
        });
        const id = await source.services.path.path2id(caseRenameFromPath);
        await expect(source.handler.storeFileToDB(caseRenameFromPath)).resolves.toBe(true);
        const base = (await source.db.get(id))._rev;
        await source.db.replicate.to(remote);
        await receiver.db.replicate.from(remote);
        await expect(receiver.handler.dbToStorage(caseRenameFromPath, null)).resolves.toBe(true);
        expect(receiver.reflection.get(caseRenameFromPath)?.revision).toBe(base);
        expect(receiver.getStorage(caseRenameFromPath).path).toBe(caseRenameFromPath);
        expect(await receiver.getStorage(caseRenameFromPath).body.text()).toBe(caseRenameOriginal);
        return { source, receiver, remote, id, base };
    }

    async function receiveCaseRename({ source, receiver, remote, id, base }: Awaited<ReturnType<typeof caseRenameDevices>>) {
        const updatedFile = makeFile(caseRenameUpdated, oldTime + 10_000, caseRenameToPath);
        source.setStorage(updatedFile);
        await expect(source.handler.renameFileInDB(updatedFile, caseRenameFromPath)).resolves.toBe(true);
        await source.db.replicate.to(remote);
        const incoming = await remote.get(id, { revs: true });
        expect(incoming).toMatchObject({ path: caseRenameToPath });
        expect(incoming._revisions?.ids[1]).toBe(base.split("-")[1]);
        await receiver.db.replicate.from(remote);
        await expect(receiver.handler.dbToStorage(caseRenameToPath, null)).resolves.toBe(true);
        return incoming._rev;
    }

    it("reflects a case-only rename with updated content without creating a conflict", async () => {
        const fixture = await caseRenameDevices();
        const { receiver, remote, id } = fixture;
        const incoming = await receiveCaseRename(fixture);
        expect((await leaves(receiver.db, id)).map((doc) => doc._rev)).toEqual([incoming]);
        const reflected = receiver.getStorage(caseRenameToPath);
        expect(reflected.path).toBe(caseRenameToPath);
        expect(await reflected.body.text()).toBe(caseRenameUpdated);
        expect(receiver.reflection.get(caseRenameToPath)?.revision).toBe(incoming);
        expect(receiver.reflection.has(caseRenameFromPath)).toBe(false);
        await receiver.db.replicate.to(remote);
        expect((await leaves(remote, id)).map((doc) => doc._rev)).toEqual([incoming]);
    }, 60_000);

    it("preserves a receiver's edit as a child of its displayed revision across a case-only rename", async () => {
        const fixture = await caseRenameDevices();
        const { receiver, id, base } = fixture;
        const edited = `${caseRenameOriginal}\nAn offline edit on the receiver.\n`;
        receiver.setStorage(makeFile(edited, oldTime, caseRenameFromPath));
        const incoming = await receiveCaseRename(fixture);

        const branches = await leaves(receiver.db, id);
        expect(branches).toHaveLength(2);
        expect(branches.map((doc) => doc._rev)).toContain(incoming);
        const preserved = branches.find((doc) => doc._rev !== incoming)!;
        expect(preserved).toHaveProperty("_revisions.ids.1", base.split("-")[1]);
        expect(preserved).toMatchObject({ path: caseRenameToPath });
        expect(await revisionContent(receiver, preserved._rev, caseRenameToPath)).toBe(edited);
        const reflected = receiver.getStorage(caseRenameToPath);
        expect(reflected.path).toBe(caseRenameToPath);
        expect(await reflected.body.text()).toBe(edited);
        expect(receiver.reflection.get(caseRenameToPath)?.revision).toBe(preserved._rev);
        expect(receiver.reflection.has(caseRenameFromPath)).toBe(false);
    }, 60_000);

    async function resolveAndReplicate(f: Awaited<ReturnType<typeof conflictedDevices>>) {
        const winner = (await f.devices[0].db.get(path))._rev;
        const keepIndex = f.revisions.findIndex((rev) => rev !== winner);
        const keep = f.revisions[keepIndex];
        const content = await revisionContent(f.devices[0], keep);
        await resolveFromCLI(f.devices[0], keep);
        expect((await leaves(f.devices[0].db)).map((doc) => doc._rev)).toEqual([keep]);
        expect(await f.devices[0].getStorage().body.text()).toBe(content);
        expect(f.devices[0].reflection.get(path)?.revision).toBe(keep);
        await f.devices[0].db.replicate.to(f.remote);
        for (const device of f.devices) await device.db.replicate.from(f.remote);
        return { keep, content };
    }

    it.each([3, 4])(
        "does not resurrect unchanged files before or after CLI resolution with %i editing devices",
        async (count) => {
            const f = await conflictedDevices(count);
            for (const [index, device] of f.devices.entries()) {
                const before = (await device.db.info()).update_seq;
                await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
                expect((await device.db.info()).update_seq).toBe(before);
                expect(await device.getStorage().body.text()).toBe(`Edited on device ${index}\n`);
                expect(device.conflict.queueCheckFor).toHaveBeenCalled();
            }
            const { keep, content } = await resolveAndReplicate(f);
            for (const device of f.devices) {
                const before = (await device.db.info()).update_seq;
                await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
                expect((await device.db.info()).update_seq).toBe(before);
                expect(await device.getStorage().body.text()).toBe(content);
                expect(device.reflection.get(path)?.revision).toBe(keep);
                await device.db.replicate.to(f.remote);
            }
            for (const device of f.devices) {
                await device.db.replicate.from(f.remote);
                expect((await leaves(device.db)).map((doc) => doc._rev)).toEqual([keep]);
            }
            expect((await leaves(f.remote)).map((doc) => doc._rev)).toEqual([keep]);
        },
        60_000
    );

    it("preserves a real edit made on a losing device after three-way resolution", async () => {
        const f = await conflictedDevices(3);
        const { keep, content } = await resolveAndReplicate(f);
        const index = f.revisions.findIndex((rev, i) => i > 0 && rev !== keep);
        const device = f.devices[index];
        const edit = `${await device.getStorage().body.text()}A further offline edit\n`;
        device.setStorage(makeFile(edit));
        await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
        const editedRevision = device.reflection.get(path)!.revision;
        const edited = await device.db.get(path, { rev: editedRevision, revs: true });
        expect(edited._revisions?.ids[1]).toBe(f.revisions[index].split("-")[1]);
        await device.db.replicate.to(f.remote);
        for (const peer of f.devices) {
            await peer.db.replicate.from(f.remote);
            expect((await leaves(peer.db)).map((doc) => doc._rev)).toEqual([keep, editedRevision].sort());
            expect(await revisionContent(peer, keep)).toBe(content);
            expect(await revisionContent(peer, editedRevision)).toBe(edit);
        }
    }, 60_000);

    it("reflects the selected content after compacting an unchanged losing branch", async () => {
        const f = await conflictedDevices(4);
        const { keep, content } = await resolveAndReplicate(f);
        const index = f.revisions.findIndex((rev, i) => i > 0 && rev !== keep);
        const device = f.devices[index];
        const storage = device.getStorage();
        expect(await storage.body.text()).not.toBe(content);
        const record = device.reflection.get(path);
        expect(record?.revision).toBe(f.revisions[index]);
        expect(record?.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/u);
        expect(record?.contentSize).toBe(device.getStorage().body.size);
        await device.db.compact();
        await expect(device.db.get(path, { rev: f.revisions[index] })).rejects.toMatchObject({ status: 404 });

        const before = (await device.db.info()).update_seq;
        await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
        expect((await device.db.info()).update_seq).toBe(before);
        expect(await device.getStorage().body.text()).toBe(content);
        expect(device.reflection.get(path)?.revision).toBe(keep);
        await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
        expect((await device.db.info()).update_seq).toBe(before);
        await device.db.replicate.to(f.remote);
        for (const peer of f.devices) {
            await peer.db.replicate.from(f.remote);
            expect((await leaves(peer.db)).map((doc) => doc._rev)).toEqual([keep]);
            expect(await revisionContent(peer, keep)).toBe(content);
        }
        expect((await leaves(f.remote)).map((doc) => doc._rev)).toEqual([keep]);
    }, 60_000);

    it.each(["missing record", "compacted legacy base", "compacted hashed base with local edits"] as const)(
        "preserves uncertain storage as one independent conflict with four devices: %s",
        async (reason) => {
            const f = await conflictedDevices(4);
            const { keep, content } = await resolveAndReplicate(f);
            const index = f.revisions.findIndex((rev, i) => i > 0 && rev !== keep);
            const device = f.devices[index];
            if (reason === "missing record") {
                device.reflection.delete(path);
                // Matching an old ancestor must not be mistaken for an unchanged current branch.
                device.setStorage(makeFile(old));
            } else {
                await device.db.compact();
                await expect(device.db.get(path, { rev: f.revisions[index] })).rejects.toMatchObject({ status: 404 });
                if (reason === "compacted legacy base") {
                    // Revision-only records still require protection when their recorded body is unavailable.
                    const { revision, observedStorageMtime } = device.reflection.get(path)!;
                    device.reflection.set(path, { revision, observedStorageMtime });
                } else {
                    expect(device.reflection.get(path)?.contentHash).toMatch(/^sha256:/u);
                    const original = device.getStorage();
                    const edited = (await original.body.text()).replace("Edited", "EDITED");
                    device.setStorage(makeFile(edited, original.stat.mtime));
                    expect(device.getStorage().body.size).toBe(original.body.size);
                }
            }
            const uncertainContent = await device.getStorage().body.text();
            await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
            const independent = device.reflection.get(path)!.revision;
            expect(independent).toMatch(/^1-/u);
            expect(independent).not.toBe(f.root);
            expect((await device.db.get(path, { rev: independent, revs: true }))._revisions?.ids).toHaveLength(1);
            const before = (await device.db.info()).update_seq;
            device.reflection.delete(path);
            await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
            await expect(device.handler.storeFileToDB(path)).resolves.toBe(true);
            expect((await device.db.info()).update_seq).toBe(before);
            await device.db.replicate.to(f.remote);
            for (const peer of f.devices) {
                await peer.db.replicate.from(f.remote);
                expect((await leaves(peer.db)).map((doc) => doc._rev)).toEqual([keep, independent].sort());
                expect(await revisionContent(peer, keep)).toBe(content);
                expect(await revisionContent(peer, independent)).toBe(uncertainContent);
            }
            // The CLI must also accept the independent root as the selected conflict.
            await resolveFromCLI(f.devices[0], independent);
            await f.devices[0].db.replicate.to(f.remote);
            for (const peer of f.devices) {
                await peer.db.replicate.from(f.remote);
                expect((await leaves(peer.db)).map((doc) => doc._rev)).toEqual([independent]);
            }
            expect(await f.devices[0].getStorage().body.text()).toBe(uncertainContent);
        },
        60_000
    );

    it.each(["delete", "rename"] as const)(
        "retains the unseen edit and records %s against the revision displayed on device A",
        async (operation) => {
            const name = `livesync-displayed-deletion-${crypto.randomUUID()}`;
            const remote = await makeRemote(name);
            const deviceA = await registerDevice(`${name}-a`);
            const deviceB = await registerDevice(`${name}-b`, { initialFile: null });
            const id = await deviceA.services.path.path2id(path);
            await expect(deviceA.handler.storeFileToDB(path)).resolves.toBe(true);
            const r1 = (await deviceA.db.get(id))._rev;
            await deviceA.db.replicate.to(remote);
            await deviceB.db.replicate.from(remote);
            await expect(deviceB.handler.dbToStorage(path, null)).resolves.toBe(true);
            expect(await deviceB.getStorage().body.text()).toBe(old);

            const editedB = "Edited on device B\n";
            deviceB.setStorage(makeFile(editedB));
            await expect(deviceB.handler.storeFileToDB(path)).resolves.toBe(true);
            const r2 = (await deviceB.db.get(id))._rev;
            expect(r2).not.toBe(r1);
            await deviceB.db.replicate.to(remote);
            await deviceA.db.replicate.from(remote);
            const displayed = deviceA.getStorage();
            expect(await displayed.body.text()).toBe(old);
            expect(deviceA.reflection.get(path)?.revision).toBe(r1);
            expect((await deviceA.db.get(id))._rev).toBe(r2);

            const targetPath = "multi-device-moved.txt" as FilePathWithPrefix;
            const movedBody = "Moved edited target\n";
            expect(await deviceA.storageAccess.deleteVaultItem(path)).toBe(true);
            let targetRev = "";
            if (operation === "rename") {
                const moved = makeFile(movedBody, oldTime, targetPath);
                deviceA.setStorage(moved);
                await expect(deviceA.handler.renameFileInDB(moved, path)).resolves.toBe(true);
                targetRev = (await deviceA.db.get(await deviceA.services.path.path2id(targetPath)))._rev;
                expect(await revisionContent(deviceA, targetRev, targetPath)).toBe(movedBody);
            } else {
                await expect(deviceA.handler.deleteFileFromDB(displayed)).resolves.toBe(true);
            }

            await deviceA.db.replicate.to(remote);
            await deviceB.db.replicate.from(remote);

            let reference: string[] | undefined;
            for (const db of [deviceA.db, deviceB.db, remote]) {
                const docs = await leaves(db, id);
                expect(docs).toHaveLength(2);
                expect(docs.map((doc) => doc._rev)).toContain(r2);
                expect(docs.find((doc) => doc._rev !== r2)).toMatchObject({ deleted: true });
                for (const doc of docs) {
                    expect(doc).toHaveProperty("_revisions.ids.1", r1.split("-")[1]);
                }
                const sorted = docs.map((doc) => doc._rev).sort();
                if (reference === undefined) reference = sorted;
                else expect(sorted).toEqual(reference);
            }
            expect(await revisionContent(deviceB, r2)).toBe(editedB);
            if (operation === "rename") {
                expect(await revisionContent(deviceB, targetRev, targetPath)).toBe(movedBody);
            }
        },
        60_000
    );
});
