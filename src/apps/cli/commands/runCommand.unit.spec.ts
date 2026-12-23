import { fsPromises as fs, os, path } from "@vrtmrz/livesync-commonlib/node";
import * as processSetting from "@vrtmrz/livesync-commonlib/compat/API/processSetting";
import { ConnectionStringParser } from "@vrtmrz/livesync-commonlib/compat/common/ConnectionString";
import { configURIBase } from "@vrtmrz/livesync-commonlib/compat/common/models/shared.const";
import {
    AUTO_MERGED,
    DEFAULT_SETTINGS,
    MISSING_OR_ERROR,
    REMOTE_COUCHDB,
    REMOTE_MINIO,
    REMOTE_P2P,
    SETTING_KEY_JOINED_DEVICE_NAME,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { runCommand } from "./runCommand";
import type { CLIOptions } from "./types";
import { LiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import {
    CENTRAL_REMOTE_ADMINISTRATION_ACTIONS,
    CENTRAL_REMOTE_ADMINISTRATION_FAILURE_REASONS,
    CENTRAL_REMOTE_ADMINISTRATION_OBSERVATION_KINDS,
    CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES,
    REMOTE_RESOURCE_KINDS,
    CENTRAL_COMPATIBILITY_REJECTION_REASONS,
    REPLICATION_COMPLETED,
    REPLICATION_PROGRESS_PRESENTATIONS,
    USER_INITIATED_REPLICATION_AUTHORITY,
    replicationFailed,
} from "@vrtmrz/livesync-commonlib/replication";

vi.mock("node:fs/promises", { spy: true });

function createStandardIoMock() {
    return {
        readStdin: vi.fn(async () => ""),
        prompt: vi.fn(async () => ""),
        writeStdout: vi.fn((_chunk: string | Uint8Array) => undefined),
        writeStderr: vi.fn((_chunk: string | Uint8Array) => undefined),
    };
}

function createCoreMock() {
    const liveSettings = {
        ...DEFAULT_SETTINGS,
        remoteConfigurations: {},
        activeConfigurationId: "",
        P2P_ActiveRemoteConfigurationId: "",
    } as any;
    return {
        services: {
            API: { getAppID: () => "test-app" },
            context: {
                standardIo: createStandardIoMock(),
            },
            control: {
                activated: Promise.resolve(),
                applySettings: vi.fn(async () => {}),
            },
            setting: {
                applyExternalSettings: vi.fn(async () => {}),
                applyPartial: vi.fn(async () => {}),
                currentSettings: vi.fn(() => liveSettings),
                updateSettings: vi.fn(async (updater: any) => {
                    updater(liveSettings);
                }),
            },
            replication: {
                markResolved: vi.fn(async () => {}),
                markUnlocked: vi.fn(async () => {}),
                markLocked: vi.fn(async () => {}),
                replicateUserInitiated: vi.fn(async () => REPLICATION_COMPLETED),
            },
            replicator: {
                runCentralRemoteAdministration: vi.fn(async ({ action }) => ({
                    status: CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES.VERIFIED,
                    observation: {
                        kind: CENTRAL_REMOTE_ADMINISTRATION_OBSERVATION_KINDS.MILESTONE,
                        locked: action === CENTRAL_REMOTE_ADMINISTRATION_ACTIONS.LOCK,
                        accepted: true,
                        nodeId: "test-node-id",
                    },
                })),
                createRemoteResource: vi.fn(async () => ({
                    check: vi.fn(async () => ({ ok: true as const })),
                    getStatus: vi.fn(async () => ({
                        db_name: "test-db",
                        doc_count: 42,
                    })),
                    dispose: vi.fn(async () => undefined),
                })),
                getActiveReplicator: vi.fn(() => ({
                    nodeid: "test-node-id",
                    initializeDatabaseForReplication: vi.fn(async () => {}),
                    connectRemoteCouchDBWithSetting: vi.fn(async () => ({
                        db: {
                            get: vi.fn(async (id) => {
                                if (id.includes("milestone")) {
                                    return {
                                        locked: false,
                                        accepted_nodes: ["test-node-id"],
                                    };
                                }
                                throw new Error("not found");
                            }),
                        },
                    })),
                    getRemoteStatus: vi.fn(async () => ({
                        db_name: "test-db",
                        doc_count: 42,
                    })),
                })),
            },
        },
        serviceModules: {
            fileHandler: {
                dbToStorage: vi.fn(async () => true),
                storeFileToDB: vi.fn(async () => true),
            },
            storageAccess: {
                readFileAuto: vi.fn(async () => ""),
                writeFileAuto: vi.fn(async () => {}),
            },
            databaseFileAccess: {
                fetch: vi.fn(async () => undefined),
                storeContent: vi.fn(async () => true),
            },
            rebuilder: {
                $rebuildEverything: vi.fn(async () => undefined),
                $fetchLocal: vi.fn(async () => undefined),
                $fetchLocalDBFast: vi.fn(async () => undefined),
                clearFastFetchCheckpoint: vi.fn(async () => undefined),
            },
        },
    } as any;
}

function makeOptions(command: CLIOptions["command"], commandArgs: string[]): CLIOptions {
    return {
        command,
        commandArgs,
        databasePath: "/tmp/vault",
        verbose: false,
        force: false,
        compatRemoteAdminExitZero: false,
    };
}

function makeJournalSkipOptions(journalKey: string): CLIOptions {
    return makeOptions("journal-skip", [journalKey]);
}

function createJournalReplicatorMock(stoppedJournal: unknown) {
    const replicator = Object.create(LiveSyncJournalReplicator.prototype) as any;
    replicator.getStoppedJournal = vi.fn(() => stoppedJournal);
    replicator.skipStoppedJournalAndResume = vi.fn(async () => true);
    replicator.rescanJournal = vi.fn(async () => "completed");
    replicator.resetJournalHistory = vi.fn(async () => "completed");
    return replicator;
}

async function createSetupURI(passphrase: string): Promise<string> {
    const settings = {
        ...DEFAULT_SETTINGS,
        couchDB_URI: "http://127.0.0.1:5984",
        couchDB_DBNAME: "livesync-test-db",
        couchDB_USER: "user",
        couchDB_PASSWORD: "pass",
        isConfigured: true,
    } as any;
    return await processSetting.encodeSettingsToSetupURI(settings, passphrase);
}

function captureStdout(core: ReturnType<typeof createCoreMock>) {
    const spy = core.services.context.standardIo.writeStdout;
    spy.mockClear();
    return {
        spy,
        lines: () =>
            spy.mock.calls
                .map(([chunk]: [string | Uint8Array]) =>
                    typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
                )
                .join("")
                .split("\n")
                .map((entry: string) => entry.trim())
                .filter((entry: string) => entry.length > 0),
    };
}

function parseAddedRemoteIdFromLines(lines: string[]): string {
    // remote-add prints: <id>\t<name>\t<redacted-connstr>
    const last = lines.length > 0 ? lines[lines.length - 1] : "";
    return last.split("\t")[0] || "";
}

type ProtocolFixture = {
    protocol: string;
    connectionString: string;
    assertProjectedFields: (settings: any) => void;
};

const protocolFixtures: ProtocolFixture[] = [
    {
        protocol: "couchdb",
        connectionString: ConnectionStringParser.serialize({
            type: "couchdb",
            settings: {
                couchDB_URI: "https://db.example.com:5984",
                couchDB_USER: "user1",
                couchDB_PASSWORD: "pass1",
                couchDB_DBNAME: "vault1",
                couchDB_CustomHeaders: "",
                useJWT: false,
                jwtAlgorithm: "",
                jwtKey: "",
                jwtKid: "",
                jwtSub: "",
                jwtExpDuration: 5,
                useRequestAPI: false,
            },
        }),
        assertProjectedFields: (settings) => {
            expect(settings.remoteType).toBe(REMOTE_COUCHDB);
            expect(settings.couchDB_URI).toBe("https://db.example.com:5984");
            expect(settings.couchDB_USER).toBe("user1");
            expect(settings.couchDB_PASSWORD).toBe("pass1");
            expect(settings.couchDB_DBNAME).toBe("vault1");
        },
    },
    {
        protocol: "s3",
        connectionString: ConnectionStringParser.serialize({
            type: "s3",
            settings: {
                accessKey: "ak",
                secretKey: "sk",
                endpoint: "https://s3.example.com",
                bucket: "bucket-1",
                region: "ap-northeast-1",
                bucketPrefix: "vault/",
                useCustomRequestHandler: true,
                bucketCustomHeaders: "x-test:1",
                forcePathStyle: false,
            },
        }),
        assertProjectedFields: (settings) => {
            expect(settings.remoteType).toBe(REMOTE_MINIO);
            expect(settings.accessKey).toBe("ak");
            expect(settings.secretKey).toBe("sk");
            expect(settings.endpoint).toBe("https://s3.example.com");
            expect(settings.bucket).toBe("bucket-1");
            expect(settings.region).toBe("ap-northeast-1");
        },
    },
    {
        protocol: "p2p",
        connectionString: ConnectionStringParser.serialize({
            type: "p2p",
            settings: {
                P2P_Enabled: false,
                P2P_roomID: "room-abc",
                P2P_passphrase: "pass-123",
                P2P_relays: "wss://relay.example",
                P2P_AppID: "self-hosted-livesync",
                P2P_AutoStart: true,
                P2P_AutoBroadcast: false,
                P2P_turnServers: "turn:turn.example:3478",
                P2P_turnUsername: "turn-user",
                P2P_turnCredential: "turn-pass",
            },
        }),
        assertProjectedFields: (settings) => {
            expect(settings.remoteType).toBe(REMOTE_P2P);
            expect(settings.P2P_roomID).toBe("room-abc");
            expect(settings.P2P_passphrase).toBe("pass-123");
            expect(settings.P2P_relays).toBe("wss://relay.example");
            expect(settings.P2P_AppID).toBe("self-hosted-livesync");
        },
    },
];

describe("runCommand abnormal cases", () => {
    const context = {
        databasePath: "/tmp/vault",
        settingsPath: "/tmp/vault/.livesync/settings.json",
    } as any;

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("resolve command", () => {
        const kept = "2-kept";
        const other = "2-other";
        const sole = { _rev: kept };
        const conflicted = { ...sole, _conflicts: [other] };
        type Revisions = { _rev: string; _conflicts?: readonly string[]; deleted?: boolean };

        function setup(initial: Revisions, final: Revisions | Error = initial) {
            const core = createCoreMock();
            const fetchEntryMeta = vi.fn().mockResolvedValue({ _id: "plan.md", ...initial });
            const getRaw = vi.fn().mockResolvedValueOnce(initial);
            if (final instanceof Error) getRaw.mockRejectedValue(final);
            else getRaw.mockResolvedValue(final);
            core.serviceModules.databaseFileAccess.fetchEntryMeta = fetchEntryMeta;
            core.serviceModules.databaseFileAccess.getConflictedRevs = vi
                .fn()
                .mockResolvedValue(initial._conflicts ?? []);
            core.services.database = { localDatabase: { getRaw } };
            const remove = vi.fn().mockResolvedValue(AUTO_MERGED);
            core.services.conflict = { resolveByDeletingRevision: remove };
            const resolve = () => runCommand(makeOptions("resolve", ["Plan.md", kept]), { ...context, core });
            return { resolve, remove, getRaw, fetchEntryMeta, stderr: core.services.context.standardIo.writeStderr };
        }

        it.each([
            ["a deletion failed", MISSING_OR_ERROR, conflicted, false],
            ["only Vault reflection failed", MISSING_OR_ERROR, sole, true],
            ["a new conflict arrived", AUTO_MERGED, { ...sole, _conflicts: ["3-new"] }, false],
            ["another revision won", AUTO_MERGED, { _rev: "3-new" }, false],
            ["the result could not be read", AUTO_MERGED, new Error("read failed"), false],
        ] as const)("checks the remaining revisions when %s", async (_reason, result, final, expected) => {
            const { resolve, remove, getRaw } = setup(conflicted, final);
            remove.mockResolvedValue(result);
            await expect(resolve()).resolves.toBe(expected);
            expect(remove.mock.calls).toEqual([["Plan.md", other, "CLI"]]);
            expect(getRaw).toHaveBeenCalledTimes(2);
            expect(getRaw).toHaveBeenLastCalledWith("plan.md", { conflicts: true });
        });

        it("warns about Vault reflection while returning the confirmed database result", async () => {
            const { resolve, remove, stderr } = setup(conflicted, sole);
            remove.mockResolvedValue(MISSING_OR_ERROR);

            await expect(resolve()).resolves.toBe(true);

            expect(stderr).toHaveBeenCalledWith(
                expect.stringContaining("The Vault file may still show an earlier version.")
            );
        });

        it("stops retiring branches after a deletion fails", async () => {
            const { resolve, remove } = setup({ ...sole, _conflicts: [other, "2-third"] });
            remove.mockResolvedValue(MISSING_OR_ERROR);
            await expect(resolve()).resolves.toBe(false);
            expect(remove.mock.calls).toEqual([["Plan.md", other, "CLI"]]);
        });

        it("reports an exception after deletion and keeps the confirmed result", async () => {
            const { resolve, remove, stderr } = setup({ _rev: other, _conflicts: [kept] }, sole);
            remove.mockRejectedValue(new Error("Vault write failed"));
            await expect(resolve()).resolves.toBe(true);
            expect(stderr).toHaveBeenCalledWith(expect.stringContaining("Vault write failed"));
        });

        it.each([
            ["the edit", { _rev: other, _conflicts: [kept], deleted: true }, sole],
            ["the deletion", { ...conflicted, deleted: true }, { ...sole, deleted: true }],
        ] as const)("keeps %s when a logical deletion wins an unresolved conflict", async (_choice, initial, final) => {
            const { resolve, remove, getRaw } = setup(initial, final);
            await expect(resolve()).resolves.toBe(true);
            expect(remove.mock.calls).toEqual([["Plan.md", other, "CLI"]]);
            expect(getRaw).toHaveBeenCalledTimes(2);
        });

        it.each([sole, { ...sole, deleted: true }])(
            "accepts an already resolved revision without writing",
            async (initial) => {
                const { resolve, remove, getRaw } = setup(initial);
                await expect(resolve()).resolves.toBe(true);
                expect(remove).not.toHaveBeenCalled();
                expect(getRaw).toHaveBeenCalledTimes(1);
            }
        );

        it("leaves revisions alone when the selection disappeared after the file lookup", async () => {
            const { resolve, fetchEntryMeta, remove } = setup({ _rev: "3-new", _conflicts: [other] });
            fetchEntryMeta.mockResolvedValue({ _id: "plan.md", ...conflicted });
            await expect(resolve()).resolves.toBe(false);
            expect(remove).not.toHaveBeenCalled();
        });

        it("honours the file filter before reading or changing revisions", async () => {
            const { resolve, fetchEntryMeta, getRaw, remove } = setup(conflicted);
            fetchEntryMeta.mockResolvedValue(false);
            await expect(resolve()).resolves.toBe(false);
            expect(getRaw).not.toHaveBeenCalled();
            expect(remove).not.toHaveBeenCalled();
        });
    });

    describe("info command", () => {
        it.each([true, false])(
            "lists the logical deletion and the edit with their stored paths (deletion wins: %s)",
            async (deletionWins) => {
                const core = createCoreMock();
                const id = "plain:plan.md";
                const winner = {
                    _id: id,
                    _rev: "3-winner",
                    _conflicts: ["2-other"],
                    path: "Plan.md",
                    deleted: deletionWins,
                };
                const other = { _id: id, _rev: "2-other", path: "plan.md", deleted: !deletionWins };
                core.serviceModules.databaseFileAccess.fetchEntryMeta = vi.fn(async () => winner);
                core.services.database = {
                    localDatabase: {
                        getRaw: vi.fn(async (_id: string, options: { rev?: string }) => (options.rev ? other : winner)),
                    },
                };
                const stdout = captureStdout(core);

                await expect(runCommand(makeOptions("info", ["plan.md"]), { ...context, core })).resolves.toBe(true);
                const output = JSON.parse(stdout.lines().join("\n"));
                expect(output.revision).toBe(winner._rev);
                expect(output.conflicts).toBe(other._rev);
                expect(output.conflictCandidates).toEqual(
                    deletionWins
                        ? [
                              { revision: winner._rev, path: "Plan.md", deleted: true },
                              { revision: other._rev, path: "plan.md" },
                          ]
                        : [
                              { revision: winner._rev, path: "Plan.md" },
                              { revision: other._rev, path: "plan.md", deleted: true },
                          ]
                );
            }
        );

        it.each(["stored", "unrecorded", "unavailable"])(
            "reports the exact candidate path when metadata is %s",
            async (metadata) => {
                const core = createCoreMock();
                const id = "plain:CaseFolder/CaseFile.md";
                const lookupPath = "CaseFolder/casefile.md";
                const winnerPath = "CaseFolder/CaseFile.md";
                const winner = {
                    _id: id,
                    _rev: "2-winner",
                    _conflicts: ["1-conflict"],
                    path: winnerPath,
                    size: 12,
                    children: ["chunk-id"],
                    ctime: 1,
                    mtime: 2,
                    _revs_info: [
                        { rev: "2-winner", status: "available" },
                        { rev: "1-ancestor", status: "available" },
                    ],
                };
                const fetchEntryMeta = vi.fn(async () => ({ ...winner, path: lookupPath }));
                const getRaw = vi.fn().mockResolvedValueOnce(winner);
                if (metadata === "unavailable") {
                    getRaw.mockRejectedValueOnce({ status: 404 });
                } else {
                    getRaw.mockResolvedValueOnce({ path: metadata === "stored" ? lookupPath : undefined });
                }
                core.serviceModules.databaseFileAccess.fetchEntryMeta = fetchEntryMeta;
                core.services.database = { localDatabase: { getRaw } };

                const stdout = captureStdout(core);
                await expect(
                    runCommand(makeOptions("info", ["CaseFolder/casefile.md"]), { ...context, core })
                ).resolves.toBe(true);

                const output = JSON.parse(
                    stdout.spy.mock.calls.map(([chunk]: [string | Uint8Array]) => chunk).join("")
                );
                expect(output).toMatchObject({
                    id: "plain:CaseFolder/CaseFile.md",
                    revision: "2-winner",
                    conflicts: "1-conflict",
                    filename: "CaseFile.md",
                    path: "CaseFolder/CaseFile.md",
                    size: 12,
                    revisions: ["1-ancestor"],
                    chunks: 1,
                    children: ["chunk-id"],
                    conflictCandidates: [
                        { revision: "2-winner", path: "CaseFolder/CaseFile.md" },
                        { revision: "1-conflict", path: metadata === "stored" ? lookupPath : null },
                    ],
                });
                expect(fetchEntryMeta).toHaveBeenCalledExactlyOnceWith(lookupPath, undefined, true);
                expect(getRaw.mock.calls).toEqual([
                    [id, { conflicts: true, revs_info: true }],
                    [id, { rev: "1-conflict" }],
                ]);
            }
        );

        it.each([{ deleted: true }, { _deleted: true }, { status: 404 }])(
            "reports a file as absent when only a deletion remains (%j)",
            async (deletion) => {
                const core = createCoreMock();
                const entry = { _id: "plan.md", path: "Plan.md", _rev: "3-deletion", deleted: true };
                const getRaw = vi.fn();
                if ("status" in deletion) {
                    getRaw.mockRejectedValue(deletion);
                } else {
                    getRaw.mockResolvedValue({ ...entry, ...deletion });
                }
                core.serviceModules.databaseFileAccess.fetchEntryMeta = vi.fn(async () => entry);
                core.services.database = { localDatabase: { getRaw } };

                const output = captureStdout(core);
                await expect(runCommand(makeOptions("info", ["Plan.md"]), { ...context, core })).resolves.toBe(false);
                expect(output.spy).not.toHaveBeenCalled();
                expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                    "[Info] File not found: Plan.md\n"
                );
            }
        );

        it("does not report missing metadata when the candidate read fails for another reason", async () => {
            const core = createCoreMock();
            const entry = { _id: "plan.md", path: "Plan.md", _rev: "3-current", _conflicts: ["2-other"] };
            const error = new Error("database read failed");
            const getRaw = vi.fn().mockResolvedValueOnce(entry).mockRejectedValueOnce(error);
            core.serviceModules.databaseFileAccess.fetchEntryMeta = vi.fn(async () => entry);
            core.services.database = { localDatabase: { getRaw } };

            const output = captureStdout(core);
            await expect(runCommand(makeOptions("info", ["Plan.md"]), { ...context, core })).rejects.toMatchObject({
                cause: error,
            });
            expect(output.spy).not.toHaveBeenCalled();
        });
    });

    it.each(["rebuild", "fetch", "fetch-fast"] as const)("checks --force before %s activation", async (command) => {
        const core = createCoreMock();
        const activated = vi.fn(() => Promise.resolve());
        Object.defineProperty(core.services.control, "activated", { get: activated });

        await expect(runCommand(makeOptions(command, []), { ...context, core })).resolves.toBe(false);

        expect(activated).not.toHaveBeenCalled();
        expect(core.serviceModules.rebuilder.$rebuildEverything).not.toHaveBeenCalled();
        expect(core.serviceModules.rebuilder.$fetchLocal).not.toHaveBeenCalled();
        expect(core.serviceModules.rebuilder.$fetchLocalDBFast).not.toHaveBeenCalled();
        expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
            expect.stringContaining("requires --force")
        );
    });

    it("dispatches a forced rebuild to the existing Rebuilder service", async () => {
        const core = createCoreMock();
        const options = makeOptions("rebuild", []);
        options.force = true;

        await expect(runCommand(options, { ...context, core })).resolves.toBe(true);

        expect(core.serviceModules.rebuilder.$rebuildEverything).toHaveBeenCalledOnce();
        expect(core.serviceModules.rebuilder.$fetchLocal).not.toHaveBeenCalled();
    });

    it("dispatches a forced fetch without saving legacy Vault files first", async () => {
        const core = createCoreMock();
        const options = makeOptions("fetch", []);
        options.force = true;

        await expect(runCommand(options, { ...context, core })).resolves.toBe(true);

        expect(core.serviceModules.rebuilder.$fetchLocal).toHaveBeenCalledOnce();
        expect(core.serviceModules.rebuilder.$fetchLocal).toHaveBeenCalledWith(false, true);
        expect(core.serviceModules.rebuilder.$rebuildEverything).not.toHaveBeenCalled();
    });

    it("selects the reconstruction suffix before clearing old progress and starting Fast Fetch", async () => {
        const core = createCoreMock();
        const { rebuilder } = core.serviceModules;
        const options = { ...makeOptions("fetch-fast", []), force: true };
        await expect(runCommand(options, { ...context, core })).resolves.toBe(true);
        expect(core.services.setting.applyPartial).toHaveBeenCalledWith(
            expect.objectContaining({ additionalSuffixOfDatabaseName: "test-app" })
        );
        expect(core.services.setting.applyPartial).toHaveBeenCalledBefore(rebuilder.clearFastFetchCheckpoint);
        expect(rebuilder.clearFastFetchCheckpoint).toHaveBeenCalledBefore(rebuilder.$fetchLocalDBFast);
        expect(rebuilder.$fetchLocalDBFast).toHaveBeenCalledExactlyOnceWith(true);
        expect(rebuilder.$fetchLocal).not.toHaveBeenCalled();
    });

    it("keeps the device name when Fast Fetch selects the reconstruction suffix", async () => {
        const core = createCoreMock();
        const values = new Map([["old", "Home server"]]);
        let suffix = "old";
        Object.assign(core.services.setting, {
            applyPartial: vi.fn(async (partial: { additionalSuffixOfDatabaseName?: string }) => {
                suffix = partial.additionalSuffixOfDatabaseName ?? suffix;
            }),
            config: {
                getValue: vi.fn(async () => values.get(suffix) ?? ""),
                setValue: vi.fn(async (_key: string, value: string) => void values.set(suffix, value)),
            },
        });
        const options = { ...makeOptions("fetch-fast", []), force: true };
        await expect(runCommand(options, { ...context, core })).resolves.toBe(true);
        expect(values.get("test-app")).toBe("Home server");
    });

    it("stops before Fast Fetch if discarding previous progress fails", async () => {
        const core = createCoreMock();
        const { rebuilder } = core.serviceModules;
        rebuilder.clearFastFetchCheckpoint.mockRejectedValue(new Error("checkpoint unavailable"));
        const options = { ...makeOptions("fetch-fast", []), force: true };
        await expect(runCommand(options, { ...context, core })).resolves.toBe(false);
        expect(rebuilder.$fetchLocalDBFast).not.toHaveBeenCalled();
    });

    it.each(["fetch", "fetch-fast"] as const)("rejects %s in remediation mode even when forced", async (command) => {
        const core = createCoreMock();
        core.services.setting.currentSettings().maxMTimeForReflectEvents = 1;
        const options = makeOptions(command, []);
        options.force = true;

        await expect(runCommand(options, { ...context, core })).resolves.toBe(false);

        expect(core.serviceModules.rebuilder.$fetchLocal).not.toHaveBeenCalled();
        expect(core.serviceModules.rebuilder.$fetchLocalDBFast).not.toHaveBeenCalled();
        expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
            expect.stringContaining("remediation mode")
        );
    });

    it("surfaces an internal rebuild refusal as a failed command", async () => {
        const core = createCoreMock();
        core.serviceModules.rebuilder.$rebuildEverything.mockRejectedValue(
            new Error("Rebuilding is not available while remediation mode is active.")
        );
        const options = makeOptions("rebuild", []);
        options.force = true;

        await expect(runCommand(options, { ...context, core })).resolves.toBe(false);

        expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
            expect.stringContaining("Rebuilding is not available while remediation mode is active")
        );
    });

    it("retains visible progress for the interactive sync command", async () => {
        const core = createCoreMock();

        await expect(
            runCommand(makeOptions("sync", []), {
                ...context,
                core,
            })
        ).resolves.toBe(true);

        expect(core.services.replication.replicateUserInitiated).toHaveBeenCalledWith(
            expect.objectContaining({ progressPresentation: REPLICATION_PROGRESS_PRESENTATIONS.NOTICE })
        );
    });

    describe("journal-skip command", () => {
        const snapshot = { key: "7-docs.jsonl.gz", stage: "parse" } as const;

        it("skips only the exact stopped Journal after a normal user-initiated replication", async () => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(snapshot);
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);
            core.services.replication.replicateUserInitiated.mockResolvedValue(
                replicationFailed(new Error("stopped Journal"))
            );

            await expect(runCommand(makeJournalSkipOptions(snapshot.key), { ...context, core })).resolves.toBe(true);

            expect(core.services.replication.replicateUserInitiated).toHaveBeenCalledWith(
                expect.objectContaining({
                    trigger: "manual",
                    progressPresentation: REPLICATION_PROGRESS_PRESENTATIONS.NOTICE,
                    interaction: USER_INITIATED_REPLICATION_AUTHORITY,
                })
            );
            expect(replicator.getStoppedJournal).toHaveBeenCalledOnce();
            expect(replicator.skipStoppedJournalAndResume).toHaveBeenCalledWith(
                core.services.setting.currentSettings(),
                snapshot,
                true
            );
        });

        it("refuses a key which does not match the stopped Journal", async () => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(snapshot);
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);
            core.services.replication.replicateUserInitiated.mockResolvedValue(
                replicationFailed(new Error("stopped Journal"))
            );

            await expect(runCommand(makeJournalSkipOptions("8-docs.jsonl.gz"), { ...context, core })).resolves.toBe(
                false
            );

            expect(replicator.skipStoppedJournalAndResume).not.toHaveBeenCalled();
            expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                expect.stringContaining("7-docs.jsonl.gz")
            );
        });

        it("refuses when normal replication does not establish a stopped Journal", async () => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(undefined);
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);

            await expect(runCommand(makeJournalSkipOptions(snapshot.key), { ...context, core })).resolves.toBe(false);

            expect(replicator.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        });

        it("refuses when the active replicator is not a Journal replicator", async () => {
            const core = createCoreMock();
            core.services.replicator.getActiveReplicator.mockReturnValue({ getStoppedJournal: vi.fn(() => snapshot) });
            core.services.replication.replicateUserInitiated.mockResolvedValue(
                replicationFailed(new Error("stopped Journal"))
            );

            await expect(runCommand(makeJournalSkipOptions(snapshot.key), { ...context, core })).resolves.toBe(false);

            expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                expect.stringContaining("Journal replicator")
            );
        });

        it("propagates a failure while resuming after the requested Journal was skipped", async () => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(snapshot);
            replicator.skipStoppedJournalAndResume.mockResolvedValue(false);
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);
            core.services.replication.replicateUserInitiated.mockResolvedValue(
                replicationFailed(new Error("stopped Journal"))
            );

            await expect(runCommand(makeJournalSkipOptions(snapshot.key), { ...context, core })).resolves.toBe(false);

            expect(replicator.skipStoppedJournalAndResume).toHaveBeenCalledOnce();
        });

        it("refuses if the active replicator changes during the awaited replication", async () => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(snapshot);
            const replacement = createJournalReplicatorMock(snapshot);
            core.services.replicator.getActiveReplicator
                .mockReturnValueOnce(replicator)
                .mockReturnValueOnce(replacement);
            core.services.replication.replicateUserInitiated.mockResolvedValue(
                replicationFailed(new Error("stopped Journal"))
            );

            await expect(runCommand(makeJournalSkipOptions(snapshot.key), { ...context, core })).resolves.toBe(false);

            expect(replicator.skipStoppedJournalAndResume).not.toHaveBeenCalled();
            expect(replacement.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        });
    });

    describe("journal-rescan and journal-reset commands", () => {
        it.each(["send", "receive"] as const)("rescans %s without resetting history", async (direction) => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(undefined);
            core.services.setting.currentSettings().remoteType = REMOTE_MINIO;
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);

            await expect(runCommand(makeOptions("journal-rescan", [direction]), { ...context, core })).resolves.toBe(
                true
            );

            expect(replicator.rescanJournal).toHaveBeenCalledWith(
                core.services.setting.currentSettings(),
                direction,
                true
            );
            expect(replicator.resetJournalHistory).not.toHaveBeenCalled();
            expect(core.serviceModules.fileHandler.dbToStorage).not.toHaveBeenCalled();
            expect(core.serviceModules.storageAccess.writeFileAuto).not.toHaveBeenCalled();
            expect(core.services.context.standardIo.writeStdout).toHaveBeenCalledWith(
                `[Command] journal-rescan ${direction}\n`
            );
        });

        it.each(["send", "receive", "both"] as const)("resets only %s local history with force", async (scope) => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(undefined);
            core.services.setting.currentSettings().remoteType = REMOTE_MINIO;
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);

            await expect(
                runCommand({ ...makeOptions("journal-reset", [scope]), force: true }, { ...context, core })
            ).resolves.toBe(true);

            expect(replicator.resetJournalHistory).toHaveBeenCalledWith(core.services.setting.currentSettings(), scope);
            expect(replicator.rescanJournal).not.toHaveBeenCalled();
            expect(core.serviceModules.fileHandler.dbToStorage).not.toHaveBeenCalled();
            expect(core.serviceModules.storageAccess.writeFileAuto).not.toHaveBeenCalled();
        });

        it.each([
            { command: "journal-rescan" as const, args: [] },
            { command: "journal-rescan" as const, args: ["both"] },
            { command: "journal-rescan" as const, args: ["send", "extra"] },
            { command: "journal-reset" as const, args: ["all"], force: true },
            { command: "journal-reset" as const, args: ["both", "extra"], force: true },
        ])("rejects invalid $command arguments before accessing the replicator", async ({ command, args, force }) => {
            const core = createCoreMock();
            const options = { ...makeOptions(command, args), force };

            await expect(runCommand(options, { ...context, core })).resolves.toBe(false);

            expect(core.services.replicator.getActiveReplicator).not.toHaveBeenCalled();
            expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                expect.stringContaining(`${command} requires one argument`)
            );
        });

        it("rejects --force for rescan and requires it for reset", async () => {
            const core = createCoreMock();

            await expect(
                runCommand({ ...makeOptions("journal-rescan", ["send"]), force: true }, { ...context, core })
            ).resolves.toBe(false);
            await expect(runCommand(makeOptions("journal-reset", ["both"]), { ...context, core })).resolves.toBe(false);

            expect(core.services.replicator.getActiveReplicator).not.toHaveBeenCalled();
            expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                expect.stringContaining("does not accept --force")
            );
            expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                expect.stringContaining("requires --force")
            );
        });

        it("refuses non-Object Storage settings before changing Journal history", async () => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(undefined);
            core.services.setting.currentSettings().remoteType = REMOTE_COUCHDB;
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);

            await expect(runCommand(makeOptions("journal-rescan", ["receive"]), { ...context, core })).resolves.toBe(
                false
            );
            await expect(
                runCommand({ ...makeOptions("journal-reset", ["receive"]), force: true }, { ...context, core })
            ).resolves.toBe(false);

            expect(replicator.rescanJournal).not.toHaveBeenCalled();
            expect(replicator.resetJournalHistory).not.toHaveBeenCalled();
            expect(core.services.replicator.getActiveReplicator).not.toHaveBeenCalled();
        });

        it("refuses an Object Storage replicator without Journal maintenance support", async () => {
            const core = createCoreMock();
            core.services.setting.currentSettings().remoteType = REMOTE_MINIO;
            const nonJournalReplicator = { rescanJournal: vi.fn(), resetJournalHistory: vi.fn() };
            core.services.replicator.getActiveReplicator.mockReturnValue(nonJournalReplicator);

            await expect(runCommand(makeOptions("journal-rescan", ["receive"]), { ...context, core })).resolves.toBe(
                false
            );

            expect(nonJournalReplicator.rescanJournal).not.toHaveBeenCalled();
            expect(nonJournalReplicator.resetJournalHistory).not.toHaveBeenCalled();
        });

        it.each(["busy", "stopped", "failed"] as const)("reports an incomplete rescan status: %s", async (status) => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(undefined);
            core.services.setting.currentSettings().remoteType = REMOTE_MINIO;
            replicator.rescanJournal.mockResolvedValue(status);
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);

            await expect(runCommand(makeOptions("journal-rescan", ["send"]), { ...context, core })).resolves.toBe(
                false
            );

            expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                `[Error] journal-rescan send did not complete (${status})\n`
            );
        });

        it("reports a failed history reset without claiming completion", async () => {
            const core = createCoreMock();
            const replicator = createJournalReplicatorMock(undefined);
            core.services.setting.currentSettings().remoteType = REMOTE_MINIO;
            replicator.resetJournalHistory.mockResolvedValue("failed");
            core.services.replicator.getActiveReplicator.mockReturnValue(replicator);

            await expect(
                runCommand({ ...makeOptions("journal-reset", ["receive"]), force: true }, { ...context, core })
            ).resolves.toBe(false);

            expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
                "[Error] journal-reset receive did not complete (failed)\n"
            );
        });
    });

    it("reports a lock from the exact sync outcome without inspecting a replacement Replicator", async () => {
        const core = createCoreMock();
        core.services.replication.replicateUserInitiated.mockResolvedValue(
            replicationFailed(new Error("locked"), {
                reason: CENTRAL_COMPATIBILITY_REJECTION_REASONS.NODE_LOCKED,
            })
        );

        await expect(
            runCommand(makeOptions("sync", []), {
                ...context,
                core,
            })
        ).resolves.toBe(false);

        expect(core.services.context.standardIo.writeStderr).toHaveBeenCalledWith(
            expect.stringContaining("remote database is locked")
        );
        expect(core.services.replicator.getActiveReplicator).not.toHaveBeenCalled();
    });

    it("pull returns false for non-existing path", async () => {
        const core = createCoreMock();
        core.serviceModules.fileHandler.dbToStorage.mockResolvedValue(false);

        const result = await runCommand(makeOptions("pull", ["missing.md", "/tmp/out.md"]), {
            ...context,
            core,
        });

        expect(result).toBe(false);
        expect(core.serviceModules.fileHandler.dbToStorage).toHaveBeenCalled();
    });

    it("pull-rev throws on empty revision", async () => {
        const core = createCoreMock();

        await expect(
            runCommand(makeOptions("pull-rev", ["file.md", "/tmp/out.md", "   "]), {
                ...context,
                core,
            })
        ).rejects.toThrow("pull-rev requires a non-empty revision");
    });

    it("pull-rev returns false for invalid revision", async () => {
        const core = createCoreMock();
        core.serviceModules.databaseFileAccess.fetch.mockResolvedValue(undefined);

        const result = await runCommand(makeOptions("pull-rev", ["file.md", "/tmp/out.md", "9-invalid"]), {
            ...context,
            core,
        });

        expect(result).toBe(false);
        expect(core.serviceModules.databaseFileAccess.fetch).toHaveBeenCalledWith("file.md", "9-invalid", true);
    });

    it("cat-rev throws on empty revision", async () => {
        const core = createCoreMock();

        await expect(
            runCommand(makeOptions("cat-rev", ["file.md", "   "]), {
                ...context,
                core,
            })
        ).rejects.toThrow("cat-rev requires a non-empty revision");
    });

    it("cat-rev returns false for invalid revision", async () => {
        const core = createCoreMock();
        core.serviceModules.databaseFileAccess.fetch.mockResolvedValue(undefined);

        const result = await runCommand(makeOptions("cat-rev", ["file.md", "9-invalid"]), {
            ...context,
            core,
        });

        expect(result).toBe(false);
        expect(core.serviceModules.databaseFileAccess.fetch).toHaveBeenCalledWith("file.md", "9-invalid", true);
    });

    it.each([
        { birthtimeMs: 1000.9, expectedCtime: 1000 },
        { birthtimeMs: 0, expectedCtime: 2000 },
    ])(
        "push selects the source creation time with a change-time fallback (%j)",
        async ({ birthtimeMs, expectedCtime }) => {
            const core = createCoreMock();
            const directory = await fs.mkdtemp(path.join(os.tmpdir(), "livesync-push-time-"));
            const source = path.join(directory, "source.md");
            await fs.writeFile(source, "content");
            const sourceStat = await fs.stat(source);
            const stat = vi
                .spyOn(fs, "stat")
                .mockResolvedValue({ ...sourceStat, birthtimeMs, ctimeMs: 2000.8, mtimeMs: 3000.7 });
            try {
                const context = { core, vaultPath: "/tmp/vault", databasePath: "/tmp/vault" } as any;
                expect(await runCommand(makeOptions("push", [source, "note.md"]), context)).toBe(true);
                expect(core.serviceModules.storageAccess.writeFileAuto).toHaveBeenCalledWith(
                    "note.md",
                    expect.any(ArrayBuffer),
                    {
                        ctime: expectedCtime,
                        mtime: 3000,
                    }
                );
            } finally {
                stat.mockRestore();
                await fs.rm(directory, { recursive: true, force: true });
            }
        }
    );

    it("push rejects when source file does not exist", async () => {
        const core = createCoreMock();

        await expect(
            runCommand(makeOptions("push", ["/tmp/livesync-missing-src-file.md", "dst.md"]), {
                ...context,
                core,
            })
        ).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("setup rejects invalid URI", async () => {
        const core = createCoreMock();

        await expect(
            runCommand(makeOptions("setup", ["https://invalid.example/setup"]), {
                ...context,
                core,
            })
        ).rejects.toThrow(`setup URI must start with ${configURIBase}`);
    });

    it("setup rejects empty passphrase", async () => {
        const core = createCoreMock();
        core.services.context.standardIo.prompt.mockResolvedValue("");

        await expect(
            runCommand(makeOptions("setup", [`${configURIBase}dummy`]), {
                ...context,
                core,
            })
        ).rejects.toThrow("Passphrase is required");
    });

    it("setup accepts URI generated by encodeSettingsToSetupURI", async () => {
        const core = createCoreMock();
        const passphrase = "correct-passphrase";
        const setupURI = await createSetupURI(passphrase);
        core.services.context.standardIo.prompt.mockResolvedValue(passphrase);

        const result = await runCommand(makeOptions("setup", [setupURI]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        expect(core.services.setting.applyExternalSettings).toHaveBeenCalledTimes(1);
        expect(core.services.control.applySettings).toHaveBeenCalledTimes(1);
        const [appliedSettings, saveImmediately] = core.services.setting.applyExternalSettings.mock.calls[0];
        expect(saveImmediately).toBe(true);
        expect(appliedSettings.couchDB_URI).toBe("http://127.0.0.1:5984");
        expect(appliedSettings.couchDB_DBNAME).toBe("livesync-test-db");
        expect(appliedSettings.isConfigured).toBe(true);
        expect(appliedSettings.useIndexedDBAdapter).toBe(false);
    });

    it("setup opens Ephemeral in its window and leaves settings untouched afterwards", async () => {
        const end = Date.parse("2026-10-01T00:00:00Z");
        const clock = vi.spyOn(Date, "now").mockReturnValue(end - 1_000);
        const passphrase = "time-bound-passphrase";
        try {
            const { uri, usableUntil } = await processSetting.encodeTimeBoundSetupURI(
                { ...DEFAULT_SETTINGS, isConfigured: true, couchDB_DBNAME: "time-bound-vault" },
                passphrase
            );
            expect(usableUntil).toBe(end);

            const inWindow = createCoreMock();
            inWindow.services.context.standardIo.prompt.mockResolvedValue(passphrase);
            await runCommand(makeOptions("setup", [uri.trim()]), { ...context, core: inWindow });
            expect(inWindow.services.setting.applyExternalSettings).toHaveBeenCalledWith(
                expect.objectContaining({ couchDB_DBNAME: "time-bound-vault" }),
                true
            );

            clock.mockReturnValue(end);
            const outOfWindow = createCoreMock();
            outOfWindow.services.context.standardIo.prompt.mockResolvedValue(passphrase);
            await expect(
                runCommand(makeOptions("setup", [uri.trim()]), { ...context, core: outOfWindow })
            ).rejects.toThrow("Cannot open Setup URI");
            expect(outOfWindow.services.setting.applyExternalSettings).not.toHaveBeenCalled();
            expect(outOfWindow.services.control.applySettings).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
        }
    });

    it("setup imports managed TURN through the existing encrypted URI", async () => {
        const core = createCoreMock();
        const profiles = {
            turn: {
                id: "turn",
                name: "TURN",
                isEncrypted: false,
                uri: "sls+p2p://room?managedType=CF&managedId=turn-key&token=private-token",
            },
        };
        const passphrase = "setup-passphrase";
        const setupURI = await processSetting.encodeSettingsToSetupURI(
            {
                ...DEFAULT_SETTINGS,
                remoteConfigurations: profiles,
            },
            passphrase
        );
        expect(setupURI.startsWith(configURIBase)).toBe(true);
        expect(setupURI).not.toContain("private-token");
        core.services.context.standardIo.prompt.mockResolvedValue(passphrase);
        await runCommand(makeOptions("setup", [setupURI]), { ...context, core });
        expect(core.services.setting.applyExternalSettings).toHaveBeenCalledWith(
            expect.objectContaining({ remoteConfigurations: profiles }),
            true
        );
    });

    it("setup rejects encoded URI when passphrase is wrong", async () => {
        const core = createCoreMock();
        const setupURI = await createSetupURI("correct-passphrase");
        core.services.context.standardIo.prompt.mockResolvedValue("wrong-passphrase");

        await expect(
            runCommand(makeOptions("setup", [setupURI]), {
                ...context,
                core,
            })
        ).rejects.toThrow();

        expect(core.services.setting.applyExternalSettings).not.toHaveBeenCalled();
        expect(core.services.control.applySettings).not.toHaveBeenCalled();
    });

    it("put reads content from the injected standard input", async () => {
        const core = createCoreMock();
        core.services.context.standardIo.readStdin.mockResolvedValue("content from stdin");

        const result = await runCommand(makeOptions("put", ["notes/input.md"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        expect(core.services.context.standardIo.readStdin).toHaveBeenCalledOnce();
        expect(core.serviceModules.databaseFileAccess.storeContent).toHaveBeenCalledWith(
            "notes/input.md",
            "content from stdin"
        );
    });

    it("cat writes text to the injected standard output without adding a delimiter", async () => {
        const core = createCoreMock();
        core.serviceModules.databaseFileAccess.fetch.mockResolvedValue({
            deleted: false,
            body: new Blob(["exact text"], { type: "text/plain" }),
        });

        const result = await runCommand(makeOptions("cat", ["notes/output.md"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        expect(core.services.context.standardIo.writeStdout).toHaveBeenCalledWith("exact text");
    });

    it("cat preserves binary bytes through the injected standard output", async () => {
        const core = createCoreMock();
        const expected = Uint8Array.from([0x00, 0x7f, 0x80, 0xff]);
        core.serviceModules.databaseFileAccess.fetch.mockResolvedValue({
            deleted: false,
            body: new Blob([expected], { type: "application/octet-stream" }),
        });

        const result = await runCommand(makeOptions("cat", ["binary/output.bin"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        const chunk = core.services.context.standardIo.writeStdout.mock.calls.at(-1)?.[0];
        expect(chunk).toBeInstanceOf(Uint8Array);
        expect([...(chunk as Uint8Array)]).toEqual([...expected]);
    });

    it("remote-add stores canonical URI and prints the created id", async () => {
        const core = createCoreMock();
        const stdout = core.services.context.standardIo.writeStdout;

        const result = await runCommand(makeOptions("remote-add", ["my-remote", "sls+https://example.com/db"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        const settings = core.services.setting.currentSettings();
        const ids = Object.keys(settings.remoteConfigurations);
        expect(ids.length).toBe(1);
        expect(settings.remoteConfigurations[ids[0]].name).toBe("my-remote");
        expect(settings.remoteConfigurations[ids[0]].uri).toContain("sls+https://example.com/db");
        expect(settings.activeConfigurationId).toBe(ids[0]);
        expect(stdout).toHaveBeenCalled();
    });

    it("remote-activate switches active remote and applies settings", async () => {
        const core = createCoreMock();
        const settings = core.services.setting.currentSettings();
        settings.remoteConfigurations.r1 = {
            id: "r1",
            name: "R1",
            uri: "sls+https://example.com/db1",
            isEncrypted: false,
        };
        settings.remoteConfigurations.r2 = {
            id: "r2",
            name: "R2",
            uri: "sls+https://example.com/db2",
            isEncrypted: false,
        };
        settings.activeConfigurationId = "r1";

        const result = await runCommand(makeOptions("remote-activate", ["r2"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        expect(settings.activeConfigurationId).toBe("r2");
        expect(core.services.control.applySettings).toHaveBeenCalledTimes(1);
    });

    describe("device-name", () => {
        function createNamedCore(initial?: string) {
            const core = createCoreMock();
            const values = new Map<string, string>();
            if (initial !== undefined) values.set(SETTING_KEY_JOINED_DEVICE_NAME, initial);
            const config = {
                getValue: vi.fn(async (key: string, fallback: string) => values.get(key) ?? fallback),
                setValue: vi.fn(async (key: string, value: string) => void values.set(key, value)),
                delete: vi.fn(async (key: string) => void values.delete(key)),
            };
            Object.assign(core.services, { config });
            return { core, config, values };
        }

        it("saves a normalised name and prints the stored value", async () => {
            const { core, values } = createNamedCore();
            await expect(
                runCommand(makeOptions("device-name", [" Home  server "]), { ...context, core })
            ).resolves.toBe(true);
            expect(values.get(SETTING_KEY_JOINED_DEVICE_NAME)).toBe("Home server");
            expect(core.services.context.standardIo.writeStdout).toHaveBeenCalledWith("Home server\n");
        });

        it("shows the current name without changing it", async () => {
            const { core, config } = createNamedCore("Server");
            await runCommand(makeOptions("device-name", []), { ...context, core });
            expect(core.services.context.standardIo.writeStdout).toHaveBeenCalledWith("Server\n");
            expect(config.setValue).not.toHaveBeenCalled();
            expect(config.delete).not.toHaveBeenCalled();
        });

        it("removes the name for an empty argument", async () => {
            const { core, values } = createNamedCore("Server");
            await runCommand(makeOptions("device-name", [""]), { ...context, core });
            expect(values.has(SETTING_KEY_JOINED_DEVICE_NAME)).toBe(false);
            expect(core.services.context.standardIo.writeStdout).not.toHaveBeenCalled();
        });

        it("rejects an unquoted name which contains spaces", async () => {
            const { core, config } = createNamedCore();
            await expect(
                runCommand(makeOptions("device-name", ["Home", "server"]), { ...context, core })
            ).rejects.toThrow("Quote a name");
            expect(config.setValue).not.toHaveBeenCalled();
        });
    });

    it("remote-rm removes active remote and promotes first remaining", async () => {
        const core = createCoreMock();
        const settings = core.services.setting.currentSettings();
        settings.remoteConfigurations.r1 = {
            id: "r1",
            name: "R1",
            uri: "sls+https://example.com/db1",
            isEncrypted: false,
        };
        settings.remoteConfigurations.r2 = {
            id: "r2",
            name: "R2",
            uri: "sls+https://example.com/db2",
            isEncrypted: false,
        };
        settings.activeConfigurationId = "r1";

        const result = await runCommand(makeOptions("remote-rm", ["r1"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        expect(settings.remoteConfigurations.r1).toBeUndefined();
        expect(settings.activeConfigurationId).toBe("r2");
        expect(core.services.control.applySettings).toHaveBeenCalledTimes(1);
    });

    it("remote-export prints the exact stored connection string", async () => {
        const core = createCoreMock();
        const settings = core.services.setting.currentSettings();
        settings.remoteConfigurations.r1 = {
            id: "r1",
            name: "R1",
            uri: "sls+https://example.com/db?db=vault",
            isEncrypted: false,
        };
        const stdout = captureStdout(core);

        const result = await runCommand(makeOptions("remote-export", ["r1"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        const outLines = stdout.lines();
        expect(outLines.length > 0 ? outLines[outLines.length - 1] : "").toBe("sls+https://example.com/db?db=vault");
        expect(stdout.spy).toHaveBeenCalled();
    });

    it("remote-set updates URI and applies settings when target is active", async () => {
        const core = createCoreMock();
        const settings = core.services.setting.currentSettings();
        settings.remoteConfigurations.r1 = {
            id: "r1",
            name: "R1",
            uri: "sls+https://old.example/db",
            isEncrypted: false,
        };
        settings.activeConfigurationId = "r1";

        const result = await runCommand(makeOptions("remote-set", ["r1", "sls+https://new.example/db"]), {
            ...context,
            core,
        });

        expect(result).toBe(true);
        expect(settings.remoteConfigurations.r1.uri).toContain("sls+https://new.example/db");
        expect(core.services.control.applySettings).toHaveBeenCalledTimes(1);
    });

    it.each(protocolFixtures)(
        "remote-activate projects effective settings for $protocol",
        async ({ connectionString, assertProjectedFields }) => {
            const core = createCoreMock();
            const settings = core.services.setting.currentSettings();
            settings.remoteConfigurations.r1 = {
                id: "r1",
                name: "R1",
                uri: "sls+https://old.example/?db=old",
                isEncrypted: false,
            };
            settings.remoteConfigurations.r2 = {
                id: "r2",
                name: "R2",
                uri: connectionString,
                isEncrypted: false,
            };
            settings.activeConfigurationId = "r1";

            const result = await runCommand(makeOptions("remote-activate", ["r2"]), {
                ...context,
                core,
            });

            expect(result).toBe(true);
            expect(settings.activeConfigurationId).toBe("r2");
            assertProjectedFields(settings);
        }
    );

    it.each(protocolFixtures)(
        "remote-set projects effective settings for active remote ($protocol)",
        async ({ connectionString, assertProjectedFields }) => {
            const core = createCoreMock();
            const settings = core.services.setting.currentSettings();
            settings.remoteConfigurations.r1 = {
                id: "r1",
                name: "R1",
                uri: "sls+https://old.example/?db=old",
                isEncrypted: false,
            };
            settings.activeConfigurationId = "r1";

            const result = await runCommand(makeOptions("remote-set", ["r1", connectionString]), {
                ...context,
                core,
            });

            expect(result).toBe(true);
            assertProjectedFields(settings);
        }
    );

    it.each(protocolFixtures)(
        "remote-rm projects promoted active remote effective settings for $protocol",
        async ({ connectionString, assertProjectedFields }) => {
            const core = createCoreMock();
            const settings = core.services.setting.currentSettings();
            settings.remoteConfigurations.r1 = {
                id: "r1",
                name: "R1",
                uri: "sls+https://old.example/?db=old",
                isEncrypted: false,
            };
            settings.remoteConfigurations.r2 = {
                id: "r2",
                name: "R2",
                uri: connectionString,
                isEncrypted: false,
            };
            settings.activeConfigurationId = "r1";

            const result = await runCommand(makeOptions("remote-rm", ["r1"]), {
                ...context,
                core,
            });

            expect(result).toBe(true);
            expect(settings.activeConfigurationId).toBe("r2");
            assertProjectedFields(settings);
        }
    );

    it.each([
        ["couchdb", "sls+https://user:pass@example.com:5984/?db=vault"] as const,
        [
            "s3",
            "sls+s3://ak:sk@example.com/?endpoint=https%3A%2F%2Fs3.example.com&bucket=my-bucket&region=ap-northeast-1",
        ] as const,
        [
            "p2p",
            "sls+p2p://room-abc?passphrase=pass-123&relays=wss%3A%2F%2Frelay.example&appId=self-hosted-livesync",
        ] as const,
    ])("remote command round-trip works for %s", async (_protocol, initialConnStr) => {
        const core = createCoreMock();

        const addOut = captureStdout(core);
        const addResult = await runCommand(makeOptions("remote-add", ["rt", initialConnStr]), {
            ...context,
            core,
        });
        expect(addResult).toBe(true);
        const remoteId = parseAddedRemoteIdFromLines(addOut.lines());
        expect(remoteId).not.toBe("");

        const export1Out = captureStdout(core);
        const export1Result = await runCommand(makeOptions("remote-export", [remoteId]), {
            ...context,
            core,
        });
        expect(export1Result).toBe(true);
        const export1Lines = export1Out.lines();
        const exported1 = export1Lines.length > 0 ? export1Lines[export1Lines.length - 1] : "";
        expect(exported1).toBe(ConnectionStringParser.serialize(ConnectionStringParser.parse(initialConnStr)));

        const roundTripInput = ConnectionStringParser.serialize(ConnectionStringParser.parse(exported1));
        const setResult = await runCommand(makeOptions("remote-set", [remoteId, roundTripInput]), {
            ...context,
            core,
        });
        expect(setResult).toBe(true);

        const export2Out = captureStdout(core);
        const export2Result = await runCommand(makeOptions("remote-export", [remoteId]), {
            ...context,
            core,
        });
        expect(export2Result).toBe(true);
        const export2Lines = export2Out.lines();
        const exported2 = export2Lines.length > 0 ? export2Lines[export2Lines.length - 1] : "";
        expect(exported2).toBe(roundTripInput);
    });

    describe("runCommand with decoupled vault path", () => {
        it("push resolves target path relative to vaultPath, not databasePath", async () => {
            const core = createCoreMock();
            const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "livesync-test-"));
            const localVaultPath = path.join(tempDir, "vault");
            const localDatabasePath = path.join(tempDir, "db");
            await fs.mkdir(localVaultPath);
            await fs.mkdir(localDatabasePath);

            const fileInVault = path.join(localVaultPath, "existing.md");
            await fs.writeFile(fileInVault, "hello", "utf-8");

            const decoupledContext = {
                databasePath: localDatabasePath,
                vaultPath: localVaultPath,
                settingsPath: path.join(localDatabasePath, ".livesync/settings.json"),
            } as any;

            const options = {
                command: "push" as const,
                commandArgs: [fileInVault, fileInVault],
                databasePath: localDatabasePath,
                vaultPath: localVaultPath,
            };

            try {
                const result = await runCommand(options, { ...decoupledContext, core });
                expect(result).toBe(true);
                expect(core.serviceModules.storageAccess.writeFileAuto).toHaveBeenCalledWith(
                    "existing.md",
                    expect.any(ArrayBuffer),
                    expect.any(Object)
                );
            } finally {
                await fs.rm(tempDir, { recursive: true, force: true });
            }
        });
    });

    describe("mark-resolved and unlock-remote commands", () => {
        it("reports a connection failure without claiming that every central remote is CouchDB", async () => {
            const core = createCoreMock();
            core.services.replicator.runCentralRemoteAdministration.mockResolvedValueOnce({
                status: CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES.VERIFICATION_FAILED,
                reason: CENTRAL_REMOTE_ADMINISTRATION_FAILURE_REASONS.CONNECTION_FAILED,
                detail: new Error("remote unavailable"),
            });

            const result = await runCommand(makeOptions("mark-resolved", []), {
                ...context,
                core,
            });

            expect(result).toBe(false);
            const verificationOutput = core.services.context.standardIo.writeStderr.mock.calls
                .map(([chunk]: [string | Uint8Array]) =>
                    typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
                )
                .join("");
            expect(verificationOutput).toContain(
                "[Verification] Failed to connect to the configured remote: remote unavailable\n"
            );
            expect(verificationOutput).not.toContain("CouchDB");
        });

        it("reports when the active remote configuration changes before administration begins", async () => {
            const core = createCoreMock();
            core.services.replicator.runCentralRemoteAdministration.mockResolvedValueOnce({
                status: CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES.VERIFICATION_FAILED,
                reason: CENTRAL_REMOTE_ADMINISTRATION_FAILURE_REASONS.ACTIVE_CONFIGURATION_MISMATCH,
            });

            const result = await runCommand(makeOptions("mark-resolved", []), {
                ...context,
                core,
            });

            expect(result).toBe(false);
            const verificationOutput = core.services.context.standardIo.writeStderr.mock.calls
                .map(([chunk]: [string | Uint8Array]) =>
                    typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
                )
                .join("");
            expect(verificationOutput).toContain(
                "[Verification] The active remote configuration changed before remote administration could begin.\n"
            );
        });

        it("fails by default when remote administration cannot verify its postcondition", async () => {
            const core = createCoreMock();
            core.services.replicator.runCentralRemoteAdministration.mockResolvedValueOnce({
                status: CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES.VERIFICATION_FAILED,
                reason: CENTRAL_REMOTE_ADMINISTRATION_FAILURE_REASONS.NO_ACTIVE_REPLICATOR,
            });

            const result = await runCommand(makeOptions("mark-resolved", []), {
                ...context,
                core,
            });

            expect(result).toBe(false);
        });

        it("preserves the historical zero exit for returned verification failures only when requested", async () => {
            const core = createCoreMock();
            core.services.replicator.runCentralRemoteAdministration.mockResolvedValueOnce({
                status: CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES.VERIFICATION_FAILED,
                reason: CENTRAL_REMOTE_ADMINISTRATION_FAILURE_REASONS.NO_ACTIVE_REPLICATOR,
            });

            const result = await runCommand(
                { ...makeOptions("mark-resolved", []), compatRemoteAdminExitZero: true },
                {
                    ...context,
                    core,
                }
            );

            expect(result).toBe(true);
        });

        it("does not hide a thrown remote mutation failure behind the compatibility option", async () => {
            const core = createCoreMock();
            const failure = new Error("mutation failed");
            core.services.replicator.runCentralRemoteAdministration.mockRejectedValueOnce(failure);

            await expect(
                runCommand(
                    { ...makeOptions("mark-resolved", []), compatRemoteAdminExitZero: true },
                    {
                        ...context,
                        core,
                    }
                )
            ).rejects.toBe(failure);
        });

        it("does not hide an unknown remote ID behind the compatibility option", async () => {
            const core = createCoreMock();

            const result = await runCommand(
                { ...makeOptions("mark-resolved", ["missing-remote"]), compatRemoteAdminExitZero: true },
                {
                    ...context,
                    core,
                }
            );

            expect(result).toBe(false);
            expect(core.services.replicator.runCentralRemoteAdministration).not.toHaveBeenCalled();
        });

        it("fails a lock command when the observed milestone remains unlocked", async () => {
            const core = createCoreMock();
            core.services.replicator.runCentralRemoteAdministration.mockResolvedValueOnce({
                status: CENTRAL_REMOTE_ADMINISTRATION_RESULT_STATUSES.VERIFICATION_FAILED,
                reason: CENTRAL_REMOTE_ADMINISTRATION_FAILURE_REASONS.POSTCONDITION_MISMATCH,
                observation: {
                    kind: CENTRAL_REMOTE_ADMINISTRATION_OBSERVATION_KINDS.MILESTONE,
                    locked: false,
                    accepted: true,
                    nodeId: "test-node-id",
                },
            });

            const result = await runCommand(makeOptions("lock-remote", []), {
                ...context,
                core,
            });

            expect(result).toBe(false);
            const verificationOutput = core.services.context.standardIo.writeStderr.mock.calls
                .map(([chunk]: [string | Uint8Array]) =>
                    typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
                )
                .join("");
            expect(verificationOutput).toContain("[Verification] Remote Database: UNLOCKED\n");
            expect(verificationOutput).toContain("[Verification] Current Device Node ID (test-node-id): ACCEPTED\n");
        });

        it("mark-resolved without args runs on active database", async () => {
            const core = createCoreMock();
            const result = await runCommand(makeOptions("mark-resolved", []), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            expect(core.services.replicator.runCentralRemoteAdministration).toHaveBeenCalledWith({
                action: CENTRAL_REMOTE_ADMINISTRATION_ACTIONS.MARK_RESOLVED,
            });
            expect(core.services.control.applySettings).not.toHaveBeenCalled();
            expect(core.services.replication.markResolved).not.toHaveBeenCalled();
        });

        it("mark-resolved with remote-id temporarily activates it and runs markResolved", async () => {
            const core = createCoreMock();
            const settings = core.services.setting.currentSettings();
            settings.remoteConfigurations.r1 = {
                id: "r1",
                name: "R1",
                uri: "sls+https://example.com/db1",
                isEncrypted: false,
            };

            const result = await runCommand(makeOptions("mark-resolved", ["r1"]), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            expect(core.services.replicator.runCentralRemoteAdministration).toHaveBeenCalledWith({
                action: CENTRAL_REMOTE_ADMINISTRATION_ACTIONS.MARK_RESOLVED,
            });
            expect(core.services.control.applySettings).toHaveBeenCalledTimes(1);
            expect(settings.activeConfigurationId).toBe("r1");
            expect(core.services.setting.updateSettings).toHaveBeenCalledWith(expect.any(Function), false);
        });

        it("unlock-remote without args runs on active database", async () => {
            const core = createCoreMock();
            const result = await runCommand(makeOptions("unlock-remote", []), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            expect(core.services.replicator.runCentralRemoteAdministration).toHaveBeenCalledWith({
                action: CENTRAL_REMOTE_ADMINISTRATION_ACTIONS.UNLOCK,
            });
            expect(core.services.control.applySettings).not.toHaveBeenCalled();
        });

        it("unlock-remote with remote-id temporarily activates it and runs markUnlocked", async () => {
            const core = createCoreMock();
            const settings = core.services.setting.currentSettings();
            settings.remoteConfigurations.r1 = {
                id: "r1",
                name: "R1",
                uri: "sls+https://example.com/db1",
                isEncrypted: false,
            };

            const result = await runCommand(makeOptions("unlock-remote", ["r1"]), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            expect(core.services.replicator.runCentralRemoteAdministration).toHaveBeenCalledWith({
                action: CENTRAL_REMOTE_ADMINISTRATION_ACTIONS.UNLOCK,
            });
            expect(core.services.control.applySettings).toHaveBeenCalledTimes(1);
            expect(settings.activeConfigurationId).toBe("r1");
            expect(core.services.setting.updateSettings).toHaveBeenCalledWith(expect.any(Function), false);
        });

        it("lock-remote without args runs on active database", async () => {
            const core = createCoreMock();
            const result = await runCommand(makeOptions("lock-remote", []), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            expect(core.services.replicator.runCentralRemoteAdministration).toHaveBeenCalledWith({
                action: CENTRAL_REMOTE_ADMINISTRATION_ACTIONS.LOCK,
            });
            expect(core.services.control.applySettings).not.toHaveBeenCalled();
        });

        it("lock-remote with remote-id temporarily activates it and runs markLocked", async () => {
            const core = createCoreMock();
            const settings = core.services.setting.currentSettings();
            settings.remoteConfigurations.r1 = {
                id: "r1",
                name: "R1",
                uri: "sls+https://example.com/db1",
                isEncrypted: false,
            };

            const result = await runCommand(makeOptions("lock-remote", ["r1"]), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            expect(core.services.replicator.runCentralRemoteAdministration).toHaveBeenCalledWith({
                action: CENTRAL_REMOTE_ADMINISTRATION_ACTIONS.LOCK,
            });
            expect(core.services.control.applySettings).toHaveBeenCalledTimes(1);
            expect(settings.activeConfigurationId).toBe("r1");
            expect(core.services.setting.updateSettings).toHaveBeenCalledWith(expect.any(Function), false);
        });

        it("remote-status without args outputs status of active remote configuration", async () => {
            const core = createCoreMock();
            const getStatus = vi.fn(async () => ({
                db_name: "test-db",
                doc_count: 42,
            }));
            const dispose = vi.fn(async () => undefined);
            const createRemoteResource = vi.fn(async () => ({
                check: vi.fn(),
                getStatus,
                dispose,
            }));
            core.services.replicator.createRemoteResource = createRemoteResource;
            const stdout = captureStdout(core);
            const result = await runCommand(makeOptions("remote-status", []), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            const fullOutput = stdout.spy.mock.calls.map((call: [string | Uint8Array]) => call[0]).join("");
            const parsedStatus = JSON.parse(fullOutput);
            expect(parsedStatus.db_name).toBe("test-db");
            expect(parsedStatus.doc_count).toBe(42);
            expect(createRemoteResource).toHaveBeenCalledWith(
                REMOTE_RESOURCE_KINDS.CONNECTION,
                core.services.setting.currentSettings()
            );
            expect(getStatus).toHaveBeenCalledOnce();
            expect(dispose).toHaveBeenCalledOnce();
            expect(core.services.replicator.getActiveReplicator).not.toHaveBeenCalled();
        });

        it("remote-status with remote-id temporarily activates it and outputs status", async () => {
            const core = createCoreMock();
            const settings = core.services.setting.currentSettings();
            settings.remoteConfigurations.r1 = {
                id: "r1",
                name: "R1",
                uri: "sls+https://example.com/db1",
                isEncrypted: false,
            };
            const stdout = captureStdout(core);
            const result = await runCommand(makeOptions("remote-status", ["r1"]), {
                ...context,
                core,
            });
            expect(result).toBe(true);
            const fullOutput = stdout.spy.mock.calls.map((call: [string | Uint8Array]) => call[0]).join("");
            const parsedStatus = JSON.parse(fullOutput);
            expect(parsedStatus.db_name).toBe("test-db");
            expect(parsedStatus.doc_count).toBe(42);
            expect(settings.activeConfigurationId).toBe("r1");
            expect(core.services.setting.updateSettings).toHaveBeenCalledWith(expect.any(Function), false);
        });
    });
});
