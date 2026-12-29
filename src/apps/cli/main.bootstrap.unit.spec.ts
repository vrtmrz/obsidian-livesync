import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFile, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as chokidar from "chokidar";
import { path } from "@vrtmrz/livesync-commonlib/node";
import { parseFilePath } from "@vrtmrz/livesync-commonlib/storage";
import * as offlineScanner from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import { ReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/base/ReplicatorService";
import { ControlService } from "@vrtmrz/livesync-commonlib/compat/services/base/ControlService";
import {
    AutoAccepting,
    REMOTE_COUCHDB,
    REMOTE_P2P,
    SETTING_KEY_JOINED_DEVICE_NAME,
    type FilePathWithPrefix,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { ReplicateResultProcessor } from "@/serviceModules/replication/ReplicateResultProcessor";
import { ServiceFileHandler } from "@/serviceModules/FileHandler";
import { ServiceFileAccessCLI } from "./serviceModules/ServiceFileAccessImpl";
import { StorageEventManagerCLI } from "./managers/StorageEventManagerCLI";
import type { NodeFile, NodeFolder } from "./adapters/NodeTypes";
import { runCommand } from "./commands/runCommand";
import { createDefaultCliSettings } from "./cliSettingsDefaults";
import { main, type CliCommandRunner } from "./main";
import { cloneSettings } from "./settingsPersistence";
import { isReconstructionCommand } from "./runtimeState";
import type { CLICommand } from "./commands/types";

vi.mock("@vrtmrz/livesync-commonlib/node", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@vrtmrz/livesync-commonlib/node")>();
    return { ...actual, path: { ...actual.path } };
});

vi.mock("chokidar", { spy: true });
vi.mock("@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner", { spy: true });

type StorageEventDeliveryObserver = {
    watchVaultCreate(file: NodeFile | NodeFolder): void;
};

function createStandardIoMock() {
    return {
        readStdin: vi.fn(async () => ""),
        prompt: vi.fn(async () => ""),
        writeStdout: vi.fn(),
        writeStderr: vi.fn(),
    };
}

describe("CLI database preparation", () => {
    const originalArgv = process.argv.slice();
    const originalExitCode = process.exitCode;
    let directory: string;
    let vaultPath: string;
    let settingsPath: string;
    let signalHandlers: Map<"SIGINT" | "SIGTERM", Set<NodeJS.SignalsListener>>;
    let standardIo: ReturnType<typeof createStandardIoMock>;

    beforeEach(async () => {
        vi.mocked(chokidar.watch).mockClear();
        vi.mocked(offlineScanner.useOfflineScanner).mockClear();
        directory = await mkdtemp(join(tmpdir(), "livesync-cli-bootstrap-"));
        vaultPath = join(directory, "vault");
        settingsPath = join(directory, "settings.json");
        await mkdir(join(vaultPath, "notes"), { recursive: true });
        await writeFile(join(vaultPath, "notes/local.md"), "local content");
        await writeFile(settingsPath, JSON.stringify({ ...createDefaultCliSettings(), isConfigured: true }));
        standardIo = createStandardIoMock();
        signalHandlers = new Map(
            (["SIGINT", "SIGTERM"] as const).map((signal) => [signal, new Set(process.listeners(signal))])
        );
        process.exitCode = undefined;
        vi.spyOn(process, "exit").mockImplementation((code) => {
            throw new Error(`__EXIT__:${code ?? 0}`);
        });
    });

    afterEach(async () => {
        for (const [signal, originalHandlers] of signalHandlers) {
            for (const handler of process.listeners(signal)) {
                if (!originalHandlers.has(handler)) process.removeListener(signal, handler);
            }
        }
        process.argv = originalArgv.slice();
        process.exitCode = originalExitCode;
        vi.restoreAllMocks();
        await rm(directory, { recursive: true, force: true });
    });

    async function start(
        command: CLICommand,
        runner: CliCommandRunner,
        exitCode = 1,
        force = false,
        writeSettings = false,
        extraArgs: readonly string[] = []
    ) {
        process.exitCode = undefined;
        process.argv = [
            "node",
            "livesync-cli",
            directory,
            ...(force ? ["--force"] : []),
            ...(writeSettings ? ["--write-settings"] : []),
            "--vault",
            vaultPath,
            "--settings",
            settingsPath,
            ...extraArgs,
            command,
        ];
        // Daemon probes return false so the real core unloads without keeping a daemon alive.
        await expect(main(standardIo, runner)).rejects.toThrow(`__EXIT__:${exitCode}`);
    }

    it.each(["fetch", "fetch-fast", "rebuild"] as const)("skips snapshot replay before %s", async (command) => {
        const restore = vi.spyOn(ReplicateResultProcessor.prototype, "restoreFromSnapshot");
        const runner = vi.fn<CliCommandRunner>(async () => false);

        await start(command, runner, 1, true);

        expect(runner).toHaveBeenCalledOnce();
        expect(restore).not.toHaveBeenCalled();
    });

    it.each(["fetch", "fetch-fast", "rebuild"] as const)(
        "invalidates old reflection work after the %s database reset",
        async (command) => {
            const snapshotKey = "replicationResultProcessorSnapshot";
            const oldSnapshot = { queued: [{ _id: "old", _rev: "1-old" }], processing: [] };
            let retainedBeforeReset: unknown;
            let retainedWhileResetting: unknown;
            let retainedAfterReset: unknown;
            let rowsAfterReset: unknown;
            let reset: boolean | undefined;
            const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                const { kvDB } = core.services.keyValueDB;
                await kvDB.set(snapshotKey, oldSnapshot);
                await kvDB.set("file-reflection-provenance-v1-old", "provenance");
                retainedBeforeReset = await kvDB.get(snapshotKey);
                // The queue belongs to the old database until its replacement has succeeded.
                core.services.databaseEvents.onResetDatabase.addHandler(async () => {
                    retainedWhileResetting = [
                        await kvDB.get(snapshotKey),
                        await kvDB.get("file-reflection-provenance-v1-old"),
                    ];
                    return true;
                });
                reset = await core.services.database.resetDatabase();
                retainedAfterReset = await kvDB.get(snapshotKey);
                rowsAfterReset = await kvDB.keys();
                return false;
            });

            await start(command, runner, 1, true);

            expect(runner).toHaveBeenCalledOnce();
            expect(reset).toBe(true);
            expect(retainedBeforeReset).toEqual(oldSnapshot);
            expect(retainedWhileResetting).toEqual([oldSnapshot, undefined]);
            expect(retainedAfterReset).toBeUndefined();
            expect(rowsAfterReset).toEqual([]);
            expect(await readFile(join(vaultPath, "notes/local.md"), "utf8")).toBe("local content");
        }
    );

    it("resets a database whose key-value database has not been written yet", async () => {
        let reset: boolean | undefined;
        let stored: unknown;
        await start(
            "fetch",
            async (_options, { core }) => {
                reset = await core.services.database.resetDatabase();
                await core.services.keyValueDB.kvDB.set("after-reset", "stored");
                stored = await core.services.keyValueDB.kvDB.get("after-reset");
                return false;
            },
            1,
            true
        );

        expect(reset).toBe(true);
        expect(stored).toBe("stored");
    });

    it("keeps the old result queue when the database replacement fails after its reset started", async () => {
        const snapshotKey = "replicationResultProcessorSnapshot";
        const oldSnapshot = { queued: [{ _id: "old", _rev: "1-old" }], processing: [] };
        let reset: boolean | undefined;
        let retainedAfterFailure: unknown;
        await start(
            "fetch",
            async (_options, { core }) => {
                const { kvDB } = core.services.keyValueDB;
                await kvDB.set(snapshotKey, oldSnapshot);
                core.services.databaseEvents.onResetDatabase.addHandler(async () => false);
                reset = await core.services.database.resetDatabase().catch(() => false);
                retainedAfterFailure = await kvDB.get(snapshotKey);
                return false;
            },
            1,
            true
        );

        expect(reset).toBe(false);
        expect(retainedAfterFailure).toEqual(oldSnapshot);
    });

    it("keeps another Vault scope's unconverted key-value file until the database replacement succeeds", async () => {
        const oldSnapshot = { queued: [{ _id: "old", _rev: "1-old" }], processing: [] };
        const otherScopeFiles = async (failReset: boolean) => {
            let otherScope = "";
            await start(
                "fetch",
                async (_options, { core }) => {
                    const scopes = join(directory, ".livesync", "runtime", "scopes");
                    const [database] = await readdir(scopes);
                    otherScope = join(scopes, database, "other-scope");
                    await mkdir(otherScope, { recursive: true });
                    await writeFile(
                        join(otherScope, "keyvalue-db.json"),
                        JSON.stringify({ replicationResultProcessorSnapshot: oldSnapshot })
                    );
                    await writeFile(join(otherScope, "other-state.json"), "{}");
                    if (failReset) core.services.databaseEvents.onResetDatabase.addHandler(async () => false);
                    await core.services.database.resetDatabase().catch(() => false);
                    return false;
                },
                1,
                true
            );
            return await readdir(otherScope);
        };

        expect(await otherScopeFiles(true)).toEqual(["keyvalue-db.json"]);
        expect(await otherScopeFiles(false)).toEqual([]);
    });

    it("neither replays nor rewrites the stored result queue for a read command after an interrupted fetch", async () => {
        const snapshotKey = "replicationResultProcessorSnapshot";
        const oldSnapshot = { queued: [{ _id: "old", _rev: "1-old" }], processing: [] };
        await start(
            "fetch",
            async (_options, { core }) => {
                await core.services.keyValueDB.kvDB.set(snapshotKey, oldSnapshot);
                return false;
            },
            1,
            true
        );
        const restore = vi.spyOn(ReplicateResultProcessor.prototype, "restoreFromSnapshot");
        let retained: unknown;

        await start("ls", async (_options, { core }) => {
            retained = await core.services.keyValueDB.kvDB.get(snapshotKey);
            return false;
        });

        expect(restore).not.toHaveBeenCalled();
        expect(retained).toEqual(oldSnapshot);
    });

    it.each([
        { handleFilenameCaseSensitive: true, pathNormalizationVersion: 0 as const },
        { handleFilenameCaseSensitive: true, pathNormalizationVersion: 1 as const },
        { handleFilenameCaseSensitive: false, pathNormalizationVersion: 0 as const },
        { handleFilenameCaseSensitive: false, pathNormalizationVersion: 1 as const },
    ])(
        "writes Vault files with case sensitivity $handleFilenameCaseSensitive and path identity $pathNormalizationVersion",
        async (settings) => {
            await writeFile(
                settingsPath,
                JSON.stringify({ ...createDefaultCliSettings(), ...settings, isConfigured: true })
            );
            const writes: boolean[] = [];
            let failure: unknown;
            const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                try {
                    writes.push(
                        await core.serviceModules.storageAccess.writeFileAuto("notes/Remote.md", "remote content")
                    );
                    writes.push(
                        await core.serviceModules.storageAccess.writeFileAuto("notes/Remote.md", "updated content")
                    );
                } catch (error) {
                    failure = error;
                }
                return false;
            });

            await start("ls", runner);

            expect(runner).toHaveBeenCalledOnce();
            expect(failure).toBeUndefined();
            expect(writes).toEqual([true, true]);
            expect(await readFile(join(vaultPath, "notes/Remote.md"), "utf8")).toBe("updated content");
            expect(await readFile(join(vaultPath, "notes/local.md"), "utf8")).toBe("local content");
        }
    );

    it.each([
        { separator: "/", platform: "POSIX" },
        { separator: "\\", platform: "Windows" },
    ])("excludes internal Vault paths with the $platform host separator", async ({ separator }) => {
        const targets = [
            "headless-vault-livesync-v2/LOCK",
            ".livesync/settings.json",
            "notes/.private/secret.md",
            "notes/local.md",
        ];
        const observed: boolean[] = [];
        const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
            const originalSeparator = path.sep;
            try {
                Object.defineProperty(path, "sep", { value: separator });
                for (const target of targets) {
                    observed.push(await core.services.vault.isTargetFile(target as FilePathWithPrefix));
                }
            } finally {
                Object.defineProperty(path, "sep", { value: originalSeparator });
            }
            return false;
        });

        await start("ls", runner);

        expect(runner).toHaveBeenCalledOnce();
        expect(observed).toEqual([false, false, false, true]);
    });

    it("loads legacy device values and persists configuration through the service-owned store", async () => {
        const localStoragePath = join(directory, ".livesync", "runtime", "local-storage.json");
        await mkdir(join(directory, ".livesync", "runtime"), { recursive: true });
        await writeFile(localStoragePath, JSON.stringify({ ["__proto__"]: "legacy value" }));
        let legacyValue: string | null | undefined;
        const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
            legacyValue = await core.services.setting.deviceValues.getValue("__proto__");
            expect(core.services.config).toBe(core.services.setting.config);
            await core.services.config.setValue("bootstrap-probe", "config value");
            return false;
        });

        await start("ls", runner);

        expect(legacyValue).toBe("legacy value");
        const stored = JSON.parse(await readFile(localStoragePath, "utf-8")) as Record<string, string>;
        expect(Object.prototype.hasOwnProperty.call(stored, "__proto__")).toBe(true);
        expect(stored["__proto__"]).toBe("legacy value");
        expect(Object.values(stored)).toContain("config value");
    });

    it("shares the device name between Vault paths which use the same database", async () => {
        const probeKey = "vault-scoped-probe";
        await start("ls", async (_options, { core }) => {
            await core.services.config.setValue(SETTING_KEY_JOINED_DEVICE_NAME, "Home server");
            await core.services.config.setValue(probeKey, "first Vault");
            return false;
        });

        const values: Record<string, string | null> = {};
        const read =
            (label: string): CliCommandRunner =>
            async (_options, { core }) => {
                values[label] = await core.services.config.getValue(SETTING_KEY_JOINED_DEVICE_NAME);
                values[`${label} probe`] = await core.services.config.getValue(probeKey);
                return false;
            };
        // The last --vault option wins, so this selects another Vault path for the same database.
        await start("ls", read("other Vault"), 1, false, false, ["--vault", directory]);
        await writeFile(
            settingsPath,
            JSON.stringify({
                ...createDefaultCliSettings(),
                isConfigured: true,
                additionalSuffixOfDatabaseName: "other-database",
            })
        );
        await start("ls", read("other database"));

        expect(values).toEqual({
            "other Vault": "Home server",
            "other Vault probe": null,
            "other database": null,
            "other database probe": null,
        });
    });

    it.each([REMOTE_P2P, REMOTE_COUCHDB])(
        "restores configured P2P automation before the host connects (%s)",
        async (remoteType) => {
            const p2pSettings = {
                P2P_Enabled: true,
                P2P_AutoAccepting: AutoAccepting.ALL,
                P2P_AutoStart: true,
                P2P_AutoBroadcast: true,
                P2P_AutoSyncPeers: "Desktop,android",
                P2P_AutoWatchPeers: "Desktop,android",
            };
            await writeFile(
                settingsPath,
                JSON.stringify({
                    ...createDefaultCliSettings(),
                    isConfigured: true,
                    remoteType,
                    liveSync: true,
                    periodicReplication: true,
                    syncOnSave: true,
                    ...p2pSettings,
                })
            );
            const savedSettings = await readFile(settingsPath, "utf-8");
            let settingsBeforeHost: ObsidianLiveSyncSettings | undefined;
            let settingsAtConnect: ObsidianLiveSyncSettings | undefined;
            const connect = vi.fn();
            const runner = vi.fn<CliCommandRunner>(async (options, context) => {
                settingsBeforeHost = cloneSettings(context.core.services.setting.currentSettings());
                connect.mockImplementation(async () => {
                    settingsAtConnect = cloneSettings(context.core.services.setting.currentSettings());
                    throw new Error("Host connection probe complete");
                });
                return runCommand(options, {
                    ...context,
                    p2pReplicator: {
                        ...context.p2pReplicator!,
                        transportLifecycle: { isConnected: false, connect, disconnect: vi.fn() },
                    },
                });
            });

            await start("p2p-host", runner);

            expect(settingsBeforeHost).toMatchObject({
                P2P_AutoBroadcast: false,
                P2P_AutoSyncPeers: "",
                P2P_AutoWatchPeers: "",
            });
            expect(connect).toHaveBeenCalledOnce();
            expect(settingsAtConnect).toMatchObject(p2pSettings);
            expect(settingsAtConnect).toMatchObject({ liveSync: false, periodicReplication: false, syncOnSave: false });
            expect(await readFile(settingsPath, "utf-8")).toBe(savedSettings);
        }
    );

    it.each(["ls", "put", "remote-set", "p2p-peers", "p2p-sync"] as const)(
        "keeps automatic P2P work suspended for %s",
        async (command) => {
            await writeFile(
                settingsPath,
                JSON.stringify({
                    ...createDefaultCliSettings(),
                    isConfigured: true,
                    remoteType: REMOTE_P2P,
                    P2P_Enabled: true,
                    P2P_AutoAccepting: AutoAccepting.ALL,
                    P2P_AutoStart: true,
                    P2P_AutoBroadcast: true,
                    P2P_AutoSyncPeers: "Desktop",
                    P2P_AutoWatchPeers: "Desktop",
                })
            );
            const savedSettings = await readFile(settingsPath, "utf-8");
            let settingsAtCommand: ObsidianLiveSyncSettings | undefined;
            const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                settingsAtCommand = cloneSettings(core.services.setting.currentSettings());
                return false;
            });

            await start(command, runner);

            expect(runner).toHaveBeenCalledOnce();
            expect(settingsAtCommand).toMatchObject({
                P2P_Enabled: true,
                P2P_AutoAccepting: AutoAccepting.NONE,
                P2P_AutoStart: false,
                P2P_AutoBroadcast: false,
                P2P_AutoSyncPeers: "",
                P2P_AutoWatchPeers: "",
            });
            expect(await readFile(settingsPath, "utf-8")).toBe(savedSettings);
        }
    );

    it.each([
        { command: "daemon" as const, suspendFileWatching: false },
        { command: "mirror" as const, suspendFileWatching: false },
        { command: "mirror" as const, suspendFileWatching: true },
    ])(
        "prepares the Vault before $command (watching suspended: $suspendFileWatching)",
        async ({ command, suspendFileWatching }) => {
            await writeFile(
                settingsPath,
                JSON.stringify({ ...createDefaultCliSettings(), isConfigured: true, suspendFileWatching })
            );
            await mkdir(join(vaultPath, ".livesync"));
            await writeFile(join(vaultPath, ".livesync/ignore"), "*.tmp\n");
            await writeFile(join(vaultPath, "notes/ignored.tmp"), "ignored");
            const storedPaths: string[] = [];
            let content: string | undefined;
            const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                for await (const doc of core.services.database.localDatabase.findAllNormalDocs()) {
                    storedPaths.push(doc.path);
                }
                const file = await core.serviceModules.databaseFileAccess.fetch("notes/local.md" as FilePathWithPrefix);
                content = file ? await file.body.text() : undefined;
                return false;
            });

            await start(command, runner);

            expect(runner).toHaveBeenCalledOnce();
            expect(storedPaths).toEqual(["notes/local.md"]);
            expect(content).toBe("local content");
            expect(await readFile(join(vaultPath, "notes/local.md"), "utf-8")).toBe("local content");
        }
    );

    it.each([
        { command: "daemon" as const, ignoreSuspending: false, continueOnFileFailure: true, defers: false },
        { command: "mirror" as const, ignoreSuspending: true, continueOnFileFailure: false, defers: false },
        { command: "fetch-fast" as const, ignoreSuspending: false, continueOnFileFailure: false, defers: true },
        { command: "fetch" as const, ignoreSuspending: false, continueOnFileFailure: false, defers: true },
        { command: "rebuild" as const, ignoreSuspending: false, continueOnFileFailure: false, defers: true },
        { command: "ls" as const, ignoreSuspending: false, continueOnFileFailure: true, defers: false },
    ])(
        "passes the $command startup scan policy through prepareDatabaseForStartup",
        async ({ command, ignoreSuspending, continueOnFileFailure, defers }) => {
            const observed: unknown[][] = [];
            const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                // Observe ahead of the scanner handler so the recorded policy is complete even if the scan refuses.
                core.services.databaseEvents.initialiseDatabase.addHandler(
                    async (showingNotice, reopenDatabase, scanIgnoreSuspending, scanContinue, scanOptions) => {
                        observed.push([showingNotice, reopenDatabase, scanIgnoreSuspending, scanContinue, scanOptions]);
                        return true;
                    },
                    -100
                );
                await core.services.control.prepareDatabaseForStartup();
                expect(core.services.context.command).toBe(command);
                expect(core.services.replication.defersSnapshotRestoration).toBe(defers);
                return false;
            });

            await start(command, runner, 1, isReconstructionCommand(command));

            expect(runner).toHaveBeenCalledOnce();
            // The control service always gives the scan its receiver for the report of a stopped scan.
            const scanOptions = { strictContentCheck: true, onOfflineDeletionLimitExceeded: expect.any(Function) };
            expect(observed).toEqual([[false, false, ignoreSuspending, continueOnFileFailure, scanOptions]]);
        }
    );

    it.each(["daemon", "mirror"] as const)(
        "ignores the offline deletion limit in the %s startup scan policy only for the invocation given the option",
        async (command) => {
            const observeScanOptions = async (extraArgs: readonly string[]) => {
                const observed: unknown[] = [];
                const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                    core.services.databaseEvents.initialiseDatabase.addHandler(
                        async (_showingNotice, _reopenDatabase, _ignoreSuspending, _continue, scanOptions) => {
                            observed.push(scanOptions);
                            return true;
                        },
                        -100
                    );
                    await core.services.control.prepareDatabaseForStartup();
                    return false;
                });
                await start(command, runner, 1, false, false, extraArgs);
                expect(runner).toHaveBeenCalledOnce();
                return observed;
            };

            // The control service always gives the scan its receiver for the report of a stopped scan.
            const onOfflineDeletionLimitExceeded = expect.any(Function);
            expect(await observeScanOptions(["--ignore-offline-deletion-limit"])).toEqual([
                { strictContentCheck: true, ignoreOfflineDeletionLimit: true, onOfflineDeletionLimitExceeded },
            ]);
            const [later] = await observeScanOptions([]);
            expect(later).toEqual({ strictContentCheck: true, onOfflineDeletionLimitExceeded });
            expect(later).not.toHaveProperty("ignoreOfflineDeletionLimit");
        }
    );

    it.each([false, true])(
        "uses the same database-directory exclusions for scans and delivery (include: %s)",
        async (includeDbLikeDirs) => {
            const databaseEntry = parseFilePath("notes/archive-livesync-v2/state");
            await mkdir(join(vaultPath, "notes/archive-livesync-v2"));
            await writeFile(join(vaultPath, databaseEntry), "database-directory fixture");
            const storedPaths: string[] = [];
            const deliveredPaths: string[] = [];
            let inventoryPaths: readonly string[] = [];
            let isTarget: boolean | undefined;
            let nativeIgnored: boolean | undefined;
            // Observe accepted source delivery before the protected callback can queue writes.
            const delivery = StorageEventManagerCLI.prototype as unknown as StorageEventDeliveryObserver;
            vi.spyOn(delivery, "watchVaultCreate").mockImplementation((file) => {
                deliveredPaths.push(file.path);
            });
            const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                isTarget = await core.services.vault.isTargetFile(databaseEntry);
                const watch = vi.mocked(chokidar.watch);
                const ignored = watch.mock.calls[watch.mock.calls.length - 1]?.[1]?.ignored;
                const result = watch.mock.results[watch.mock.results.length - 1];
                if (typeof ignored !== "function" || result?.type !== "return") {
                    throw new Error("Expected the shared CLI source's native watcher");
                }
                nativeIgnored = ignored(join(vaultPath, databaseEntry));
                result.value.emit("add", join(vaultPath, "notes/local.md"));
                result.value.emit("add", join(vaultPath, databaseEntry));
                inventoryPaths = await core.serviceModules.storageAccess.getFileNames({ fresh: true });
                for await (const doc of core.services.database.localDatabase.findAllNormalDocs()) {
                    storedPaths.push(doc.path);
                }
                return false;
            });

            await start("daemon", runner, 1, false, false, includeDbLikeDirs ? ["--include-db-like-dirs"] : []);

            expect(runner).toHaveBeenCalledOnce();
            expect(nativeIgnored).toBe(false);
            expect(inventoryPaths).toContain(databaseEntry);
            expect(deliveredPaths).toContain("notes/local.md");
            expect(deliveredPaths.includes(databaseEntry)).toBe(includeDbLikeDirs);
            expect(isTarget).toBe(includeDbLikeDirs);
            expect(storedPaths.sort()).toEqual(
                includeDbLikeDirs ? [databaseEntry, "notes/local.md"] : ["notes/local.md"]
            );
        }
    );

    it("keeps actual, old, and derived database files excluded with the compatibility option", async () => {
        const databaseRoot = join(vaultPath, "state");
        // Retained entries simulate older suffixes; the opt-in must protect them
        // alongside the active DB and the real view index created below.
        for (const entry of ["previous-livesync-v2", "previous-livesync-v2-mrview-index"]) {
            await mkdir(join(databaseRoot, entry), { recursive: true });
            await writeFile(join(databaseRoot, entry, "CURRENT"), "retained database fixture");
        }
        const protectedEntries: { path: string; isTarget: boolean; nativeIgnored: boolean }[] = [];
        const storedPaths: string[] = [];
        const deliveredPaths: string[] = [];
        let inventoryPaths: readonly string[] = [];
        let hasDerivedDatabase = false;
        // Record real source delivery without passing synthetic events into database writes.
        const delivery = StorageEventManagerCLI.prototype as unknown as StorageEventDeliveryObserver;
        vi.spyOn(delivery, "watchVaultCreate").mockImplementation((file) => {
            deliveredPaths.push(file.path);
        });
        const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
            const database = core.services.database.localDatabase.localDatabase;
            await database.createIndex({ index: { fields: ["path"], ddoc: "path-protection", name: "by-path" } });
            const entries = (await readdir(databaseRoot)).filter((entry) => entry !== ".livesync");
            hasDerivedDatabase = entries.some(
                (entry) => entry.includes("-mrview-") && entry !== "previous-livesync-v2-mrview-index"
            );
            const watch = vi.mocked(chokidar.watch);
            const ignored = watch.mock.calls[watch.mock.calls.length - 1]?.[1]?.ignored;
            const result = watch.mock.results[watch.mock.results.length - 1];
            if (typeof ignored !== "function" || result?.type !== "return") {
                throw new Error("Expected the shared CLI source's native watcher");
            }
            result.value.emit("add", join(vaultPath, "notes/local.md"));
            for (const entry of entries) {
                const candidate = parseFilePath(`state/${entry}/CURRENT`);
                protectedEntries.push({
                    path: candidate,
                    isTarget: await core.services.vault.isTargetFile(candidate),
                    nativeIgnored: ignored(join(vaultPath, candidate)),
                });
                result.value.emit("add", join(vaultPath, candidate));
            }
            inventoryPaths = await core.serviceModules.storageAccess.getFileNames({ fresh: true });
            for await (const doc of core.services.database.localDatabase.findAllNormalDocs()) {
                storedPaths.push(doc.path);
            }
            return false;
        });
        process.argv = [
            "node",
            "livesync-cli",
            databaseRoot,
            "--vault",
            vaultPath,
            "--settings",
            settingsPath,
            "--include-db-like-dirs",
            "daemon",
        ];

        await expect(main(standardIo, runner)).rejects.toThrow("__EXIT__:1");

        expect(runner).toHaveBeenCalledOnce();
        expect(hasDerivedDatabase).toBe(true);
        expect(protectedEntries).toEqual(
            expect.arrayContaining([
                { path: "state/previous-livesync-v2/CURRENT", isTarget: false, nativeIgnored: false },
                { path: "state/previous-livesync-v2-mrview-index/CURRENT", isTarget: false, nativeIgnored: false },
            ])
        );
        expect(protectedEntries.every((entry) => !entry.isTarget && !entry.nativeIgnored)).toBe(true);
        expect(inventoryPaths).toEqual(expect.arrayContaining(protectedEntries.map((entry) => entry.path)));
        expect(deliveredPaths).toContain("notes/local.md");
        expect(protectedEntries.every((entry) => !deliveredPaths.includes(entry.path))).toBe(true);
        expect(storedPaths).toEqual(["notes/local.md"]);
    });

    it("retains filesystem creation time in database Metadata after an in-place edit", async (context) => {
        const note = join(vaultPath, "notes/local.md");
        const initial = await stat(note);
        await new Promise((resolve) => setTimeout(resolve, 20));
        await appendFile(note, "\nedit");
        const edited = await stat(note);
        if (
            initial.birthtimeMs <= 0 ||
            edited.birthtimeMs !== initial.birthtimeMs ||
            Math.floor(edited.ctimeMs) <= Math.floor(initial.birthtimeMs)
        ) {
            context.skip();
        }

        const observed: { before?: number; after?: number; content?: string; stored?: boolean } = {};
        const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
            const filePath = "notes/local.md" as FilePathWithPrefix;
            const before = await core.serviceModules.databaseFileAccess.fetch(filePath);
            if (before) observed.before = before.stat.ctime;
            await appendFile(note, "\nsecond edit");
            observed.stored = await core.serviceModules.fileHandler.storeFileToDB(filePath, true);
            const after = await core.serviceModules.databaseFileAccess.fetch(filePath);
            if (after) {
                observed.after = after.stat.ctime;
                observed.content = await after.body.text();
            }
            return false;
        });

        await start("daemon", runner);
        expect(runner).toHaveBeenCalledOnce();
        expect(observed).toEqual({
            before: Math.floor(initial.birthtimeMs),
            after: Math.floor(initial.birthtimeMs),
            content: "local content\nedit\nsecond edit",
            stored: true,
        });
    });

    it("runs the mirror scan once and exits without starting file watching", async () => {
        const enumerate = vi.spyOn(ServiceFileAccessCLI.prototype, "getFiles");
        const watch = vi.mocked(chokidar.watch);
        const runner = vi.fn<CliCommandRunner>(runCommand);

        await start("mirror", runner, 0);

        expect(runner).toHaveBeenCalledOnce();
        expect(enumerate).toHaveBeenCalledOnce();
        expect(watch).not.toHaveBeenCalled();
    });

    it("records many offline deletions only in the mirror run which is given the option", async () => {
        const notes = Array.from({ length: 30 }, (_, index) => `notes/note-${String(index + 1).padStart(2, "0")}.md`);
        const stored = ["notes/local.md", ...notes];
        const missing = notes.slice(0, 17);
        const kept = stored.filter((path) => !missing.includes(path));
        for (const note of notes) await writeFile(join(vaultPath, note), `content of ${note}`);
        const mirror = vi.fn<CliCommandRunner>(runCommand);
        // Read the local database through a command which scans nothing.
        const readEntries = async () => {
            const live: string[] = [];
            const deleted: string[] = [];
            await start("ls", async (_options, { core }) => {
                for await (const doc of core.services.database.localDatabase.findAllNormalDocs()) {
                    (doc._deleted || doc.deleted ? deleted : live).push(doc.path);
                }
                return false;
            });
            return { live: live.sort(), deleted: deleted.sort() };
        };

        // The first run stores every note, and remembers that it saw each of them in the Vault.
        await start("mirror", mirror, 0);
        expect(mirror).toHaveBeenCalledOnce();
        expect(await readEntries()).toEqual({ live: stored, deleted: [] });

        // Seventeen notes go missing while the CLI is not running, which is more than the limit of ten. The run stops
        // before its command, names every path, says which option allows the deletions, and records nothing. It
        // asks nothing, because nobody could answer.
        for (const note of missing) await rm(join(vaultPath, note));
        standardIo.writeStderr.mockClear();
        const headless = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await start("mirror", mirror, 1, false, false, ["--verbose"]);
        expect(mirror).toHaveBeenCalledOnce();
        const log = standardIo.writeStderr.mock.calls.flat().join("");
        expect(log).toContain("The scan stopped before reconciling any file. 17 files");
        expect(missing.filter((note) => log.includes(`Offline deletion not recorded: ${note}\n`))).toEqual(missing);
        expect(log).toContain(
            "The CLI cannot ask whether these 17 deletions are intended; at most 10 are recorded without confirmation."
        );
        expect(log).toContain("run this command once with --ignore-offline-deletion-limit");
        expect(headless).not.toHaveBeenCalled();
        expect(await readEntries()).toEqual({ live: stored, deleted: [] });

        // The option lets one run record exactly those deletions.
        await start("mirror", mirror, 0, false, false, ["--ignore-offline-deletion-limit"]);
        expect(mirror).toHaveBeenCalledTimes(2);
        expect(await readEntries()).toEqual({ live: kept, deleted: missing });

        // The option is not kept. A later run completes as usual, and stops again once eleven more notes are missing.
        await start("mirror", mirror, 0);
        expect(mirror).toHaveBeenCalledTimes(3);
        for (const note of notes.slice(17, 28)) await rm(join(vaultPath, note));
        await start("mirror", mirror, 1);
        expect(mirror).toHaveBeenCalledTimes(3);
        expect(await readEntries()).toEqual({ live: kept, deleted: missing });
    });

    it.each(["fetch", "fetch-fast"] as const)("persists the initial %s path identity", async (command) => {
        await writeFile(
            settingsPath,
            JSON.stringify({
                ...createDefaultCliSettings(),
                isConfigured: false,
                couchDB_URI: "https://example.test",
                couchDB_DBNAME: "vault",
                couchDB_USER: "user",
                couchDB_PASSWORD: "pass",
            })
        );
        const dispose = vi.fn(async () => undefined);
        const inspect = vi.spyOn(ReplicatorService.prototype, "createRemoteResource").mockResolvedValue({
            check: vi.fn(),
            getStatus: vi.fn(),
            inspectPathIdentity: vi.fn(async () => ({ status: "configured", pathNormalizationVersion: 0 }) as const),
            dispose,
        });
        await start(
            command,
            async (_options, { core }) => {
                expect(core.services.setting.currentSettings().pathNormalizationVersion).toBe(0);
                return true;
            },
            0,
            true
        );
        const persisted = JSON.parse(await readFile(settingsPath, "utf-8"));
        expect(persisted.pathNormalizationVersion).toBe(0);
        expect(dispose).toHaveBeenCalledOnce();
        expect(inspect).toHaveBeenCalledOnce();
        await start("ls", async (_options, { core }) => {
            expect(core.services.setting.currentSettings().pathNormalizationVersion).toBe(0);
            return false;
        });
        expect(inspect).toHaveBeenCalledOnce();
    });

    it.each(["rebuild", "fetch", "fetch-fast"] as const)("does not import Vault files before %s", async (command) => {
        const storedPaths: string[] = [];
        const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
            for await (const doc of core.services.database.localDatabase.findAllNormalDocs()) {
                storedPaths.push(doc.path);
            }
            return false;
        });

        await start(command, runner, 1, true);

        expect(runner).toHaveBeenCalledOnce();
        expect(storedPaths).toEqual([]);
        expect(await readFile(join(vaultPath, "notes/local.md"), "utf-8")).toBe("local content");
        expect(vi.mocked(chokidar.watch)).not.toHaveBeenCalled();
    });

    it("registers the Rebuild scanner after readiness and makes its Vault scan available", async () => {
        const enumerate = vi.spyOn(ServiceFileAccessCLI.prototype, "getFiles");
        const useScanner = vi.mocked(offlineScanner.useOfflineScanner);

        let scansBeforeCommand = -1;
        let scannerRegistrationsBeforeCommand = -1;
        let storedPaths: string[] = [];
        const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
            scansBeforeCommand = enumerate.mock.calls.length;
            scannerRegistrationsBeforeCommand = useScanner.mock.calls.length;
            await core.services.vault.scanVault(true, true);
            for await (const doc of core.services.database.localDatabase.findAllNormalDocs()) {
                storedPaths.push(doc.path);
            }
            return false;
        });

        await start("rebuild", runner, 1, true);

        expect(useScanner).toHaveBeenCalledOnce();
        expect(scannerRegistrationsBeforeCommand).toBe(1);
        expect(scansBeforeCommand).toBe(0);
        expect(enumerate).toHaveBeenCalledOnce();
        expect(storedPaths).toEqual(["notes/local.md"]);
    });

    it.each([
        { command: "daemon" as const, commandRuns: true },
        { command: "mirror" as const, commandRuns: false },
    ])("handles an individual file failure during $command preparation", async ({ command, commandRuns }) => {
        const store = vi
            .spyOn(ServiceFileHandler.prototype, "storeFileToDB")
            .mockRejectedValue(new Error("file failed"));
        const unload = vi.spyOn(ControlService.prototype, "onUnload");
        const runner = vi.fn<CliCommandRunner>(async () => false);

        await start(command, runner);

        expect(store).toHaveBeenCalledOnce();
        expect(runner).toHaveBeenCalledTimes(commandRuns ? 1 : 0);
        expect(unload).toHaveBeenCalledOnce();
        expect(await readFile(join(vaultPath, "notes/local.md"), "utf-8")).toBe("local content");
    });

    it.each(["fetch", "fetch-fast", "rebuild"] as const)(
        "persists the selected database after %s without other command settings",
        async (command) => {
            const before = JSON.parse(await readFile(settingsPath, "utf-8"));
            const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
                await core.services.setting.applyPartial({
                    additionalSuffixOfDatabaseName: "headless-app",
                    customChunkSize: before.customChunkSize + 10,
                });
                return true;
            });

            await start(command, runner, 0, true);

            const after = JSON.parse(await readFile(settingsPath, "utf-8"));
            expect(after.additionalSuffixOfDatabaseName).toBe("headless-app");
            expect(after.customChunkSize).toBe(before.customChunkSize);
        }
    );

    it.each(["download", "scan", "finalisation"] as const)(
        "keeps fetch-fast incomplete on %s failure and never applies deletions before successful transfer",
        async (failure) => {
            const before = await readFile(settingsPath, "utf8");
            const scan = vi.mocked(offlineScanner.synchroniseAllFilesBetweenDBandStorage);
            scan.mockClear();
            if (failure !== "download") {
                scan.mockResolvedValueOnce(
                    failure === "scan" ? offlineScanner.VaultScanResults.COMPLETED_WITH_FILE_FAILURES : true
                );
            }
            const download = vi.fn(async (_autoResume: boolean) => {
                if (failure === "download") throw new Error("transfer failed");
            });
            const finish = vi.fn(async () => false);
            const runner: CliCommandRunner = async (options, context) => {
                const { rebuilder } = context.core.serviceModules;
                vi.spyOn(rebuilder, "$fetchLocalDBFast").mockImplementation(download);
                vi.spyOn(rebuilder, "finishRebuild").mockImplementation(finish);
                return runCommand(options, context);
            };
            await start("fetch-fast", runner, 1, true, true, ["--delete-remote-deleted"]);
            expect(download).toHaveBeenCalledExactlyOnceWith(false);
            expect(scan).toHaveBeenCalledTimes(failure === "download" ? 0 : 1);
            expect(finish).toHaveBeenCalledTimes(failure === "finalisation" ? 1 : 0);
            expect(await readFile(settingsPath, "utf8")).toBe(before);
            const marker = await readFile(join(directory, ".livesync", "reconstruction.json"), "utf8");
            expect(JSON.parse(marker)).toMatchObject({ command: "fetch-fast", phase: "running" });
        }
    );

    it.each(["suffix", "vault"] as const)("isolates persistent state by selected %s", async (selection) => {
        await start("ls", async (_options, { core }) => {
            await core.services.keyValueDB.kvDB.set("scope-probe", "original");
            await core.services.config.setValue("scope-probe", "original");
            return false;
        });
        if (selection === "suffix") {
            const settings = JSON.parse(await readFile(settingsPath, "utf-8"));
            settings.additionalSuffixOfDatabaseName = "other";
            await writeFile(settingsPath, JSON.stringify(settings));
        } else {
            vaultPath = join(directory, "other-vault");
            await mkdir(vaultPath);
        }
        const observed: unknown[] = [];
        await start("ls", async (_options, { core }) => {
            observed.push(await core.services.keyValueDB.kvDB.get("scope-probe"));
            observed.push(await core.services.config.getValue("scope-probe"));
            return false;
        });
        expect(observed).toEqual([undefined, null]);
    });

    it.each(["sync", "daemon", "mirror", "put"] as const)(
        "blocks %s after failed reconstruction before command preparation",
        async (command) => {
            await start("fetch", async () => false, 1, true);
            const runner = vi.fn<CliCommandRunner>(async () => false);
            const ready = vi.spyOn(ControlService.prototype, "onReady");

            await start(command, runner);

            expect(runner).not.toHaveBeenCalled();
            expect(ready).not.toHaveBeenCalled();
        }
    );

    it("retains legacy queued work and blocks a scanner until explicit reconstruction succeeds", async () => {
        const legacy = join(directory, ".livesync/runtime/keyvalue-db.json");
        const legacyContents = JSON.stringify({
            "queued-files": ["notes/unique.md"],
            fileStatusMap: { "notes/local.md": 1 },
        });
        await mkdir(join(directory, ".livesync/runtime"), { recursive: true });
        await writeFile(legacy, legacyContents);
        const runner = vi.fn<CliCommandRunner>(async () => false);
        const scan = vi.spyOn(ServiceFileAccessCLI.prototype, "getFiles");

        await start("mirror", runner);
        expect(runner).not.toHaveBeenCalled();
        expect(scan).not.toHaveBeenCalled();
        expect(await readFile(legacy, "utf-8")).toBe(legacyContents);

        await start("fetch", async () => true, 0, true);
        const later = vi.fn<CliCommandRunner>(async () => false);
        await start("sync", later);
        expect(later).toHaveBeenCalledOnce();
        expect(await readFile(legacy, "utf-8")).toBe(legacyContents);
    });

    it("permits normal commands after reconstruction while preserving malformed legacy JSON", async () => {
        const legacy = join(directory, ".livesync/runtime/keyvalue-db.json");
        await mkdir(join(directory, ".livesync/runtime"), { recursive: true });
        await writeFile(legacy, '{"unfinished":');
        await start("fetch", async () => true, 0, true);
        const runner = vi.fn<CliCommandRunner>(async () => false);
        await start("sync", runner);
        expect(runner).toHaveBeenCalledOnce();
        expect(await readFile(legacy, "utf-8")).toBe('{"unfinished":');
    });

    it.each([
        ["kv", '{"unfinished":', "cannot be parsed"],
        ["snapshot", "[", "cannot be parsed"],
        ["kv", '{"queued-files":["unique.md"]}', "owner is unknown"],
        ["snapshot", '[{"path":"unique.md"}]', "owner is unknown"],
    ])("diagnoses unowned %s (%s) before readiness and ignores it after recovery", async (kind, contents, reason) => {
        const legacy =
            kind === "kv"
                ? join(directory, ".livesync/runtime/keyvalue-db.json")
                : join(vaultPath, ".livesync-snapshot.json");
        await mkdir(join(directory, ".livesync/runtime"), { recursive: true });
        await writeFile(legacy, contents);
        const messages = () => standardIo.writeStderr.mock.calls.flat().join("");
        const reader = vi.fn<CliCommandRunner>(async () => false);
        await start("ls", reader);
        expect(reader).toHaveBeenCalledOnce();
        expect(messages()).toContain(reason);
        expect(messages()).toContain(legacy);
        expect(messages()).toContain("inspection may continue");
        expect(messages().split("[Legacy state]")).toHaveLength(2);
        expect(standardIo.writeStdout.mock.calls.flat().join("")).not.toContain("[Legacy state]");

        standardIo.writeStderr.mockClear();
        const writer = vi.fn<CliCommandRunner>(async () => false);
        const ready = vi.spyOn(ControlService.prototype, "onReady");
        await start("mirror", writer);
        expect(writer).not.toHaveBeenCalled();
        expect(ready).not.toHaveBeenCalled();
        expect(messages()).toContain("stopped before scanning");
        expect(messages()).toContain(reason);
        expect(messages().split("[Legacy state]")).toHaveLength(2);
        ready.mockRestore();

        await start("fetch", async () => true, 0, true);
        standardIo.writeStderr.mockClear();
        const later = vi.fn<CliCommandRunner>(async () => false);
        await start("sync", later);
        expect(later).toHaveBeenCalledOnce();
        expect(messages()).not.toContain("[Legacy state]");
        expect(await readFile(legacy, "utf-8")).toBe(contents);
    });

    it("blocks read commands which request settings writes while reconstruction is interrupted", async () => {
        await start("fetch", async () => false, 1, true);
        const runner = vi.fn<CliCommandRunner>(async () => false);
        const load = vi.spyOn(ControlService.prototype, "onLoad");

        await start("ls", runner, 1, false, true);

        expect(runner).not.toHaveBeenCalled();
        expect(load).not.toHaveBeenCalled();
    });

    it("invalidates every Vault scope for the reset database and retains other database state", async () => {
        const originalVault = vaultPath;
        const otherVault = join(directory, "other-vault");
        await mkdir(otherVault);
        const select = async (suffix: string, selectedVault: string) => {
            vaultPath = selectedVault;
            const settings = JSON.parse(await readFile(settingsPath, "utf-8"));
            settings.additionalSuffixOfDatabaseName = suffix;
            await writeFile(settingsPath, JSON.stringify(settings));
        };
        for (const [suffix, selectedVault] of [
            ["", originalVault],
            ["", otherVault],
            ["other", originalVault],
        ]) {
            await select(suffix, selectedVault);
            await start("ls", async (_options, { core }) => {
                await core.services.keyValueDB.kvDB.set("scope-probe", "stored");
                return false;
            });
        }
        await select("", originalVault);
        let reset: boolean | undefined;
        await start("ls", async (_options, { core }) => {
            reset = await core.services.database.resetDatabase();
            return false;
        });
        expect(reset).toBe(true);

        const observed: unknown[] = [];
        for (const [suffix, selectedVault] of [
            ["", originalVault],
            ["", otherVault],
            ["other", originalVault],
        ]) {
            await select(suffix, selectedVault);
            await start("ls", async (_options, { core }) => {
                observed.push(await core.services.keyValueDB.kvDB.get("scope-probe"));
                return false;
            });
        }
        expect(observed).toEqual([undefined, undefined, "stored"]);
    });

    it("does not import vault files for standalone database commands", async () => {
        const storedPaths: string[] = [];
        const runner = vi.fn<CliCommandRunner>(async (_options, { core }) => {
            for await (const doc of core.services.database.localDatabase.findAllNormalDocs()) {
                storedPaths.push(doc.path);
            }
            return false;
        });

        await start("ls", runner);

        expect(runner).toHaveBeenCalledOnce();
        expect(storedPaths).toEqual([]);
    });

    it.each(["daemon", "p2p-host"] as const)(
        "unloads without starting %s when database preparation fails",
        async (command) => {
            vi.spyOn(ControlService.prototype, "onReady").mockResolvedValue(false);
            const unload = vi.spyOn(ControlService.prototype, "onUnload");
            const runner = vi.fn<CliCommandRunner>(async () => false);
            const settingsBefore = await readFile(settingsPath, "utf-8");

            await start(command, runner);

            expect(runner).not.toHaveBeenCalled();
            expect(unload).toHaveBeenCalledOnce();
            expect(unload.mock.invocationCallOrder[0]).toBeLessThan(
                vi.mocked(process.exit).mock.invocationCallOrder[0]
            );
            expect(process.exit).toHaveBeenCalledWith(1);
            expect(await readFile(settingsPath, "utf-8")).toBe(settingsBefore);
        }
    );

    it("stops the daemon when the startup scanner refuses a suspended Vault scan", async () => {
        await writeFile(
            settingsPath,
            JSON.stringify({ ...createDefaultCliSettings(), isConfigured: true, suspendFileWatching: true })
        );
        const unload = vi.spyOn(ControlService.prototype, "onUnload");
        const runner = vi.fn<CliCommandRunner>(async () => false);

        await start("daemon", runner);

        expect(runner).not.toHaveBeenCalled();
        expect(unload).toHaveBeenCalledOnce();
        expect(process.exit).toHaveBeenCalledWith(1);
    });

    it("unloads when database preparation throws", async () => {
        const ready = vi.spyOn(ControlService.prototype, "onReady").mockRejectedValue(new Error("scan failed"));
        const unload = vi.spyOn(ControlService.prototype, "onUnload");
        const runner = vi.fn<CliCommandRunner>(async () => false);

        try {
            await start("daemon", runner);

            expect(runner).not.toHaveBeenCalled();
            expect(unload).toHaveBeenCalledOnce();
            expect(standardIo.writeStderr.mock.calls.flat().join("")).toContain("scan failed");
        } finally {
            const control = ready.mock.contexts[0];
            if (unload.mock.calls.length === 0 && control instanceof ControlService) await control.onUnload();
        }
    });
});
