import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTemporaryVault, withObsidianPage } from "@vrtmrz/obsidian-test-session";
import { CURRENT_SETTING_VERSION } from "@vrtmrz/livesync-commonlib/compat/common/models/setting.const";
import { DoctorRegulation } from "@vrtmrz/livesync-commonlib/compat/common/configForDoc";
import { EVENT_APPLICATION_READY } from "@vrtmrz/livesync-commonlib/compat/events/coreEvents";
import type { FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { FileReflectionProvenanceRecord } from "@vrtmrz/livesync-commonlib/compat/interfaces/FileReflectionProvenance";
import { FILE_REFLECTION_PROVENANCE_STORE } from "@/serviceModules/FileReflectionProvenance.ts";
import type ObsidianLiveSyncPlugin from "@/main.ts";
import type { App } from "obsidian";
import { discoverObsidianCli, requireObsidianBinary } from "../runner/environment.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";

type SessionWindow = Window & {
    app: App & {
        plugins: {
            plugins: Record<string, ObsidianLiveSyncPlugin>;
        };
    };
    __livesyncStartupScanResumeReleaseLayout?: () => void;
};

const pluginId = "obsidian-livesync";
const scanConcurrency = 10;
const paths = Array.from({ length: 28 }, (_, index) => `startup-scan-resume-${String(index).padStart(2, "0")}.md`);
const editedPaths = paths.slice(16);
const originalBody = "This note was indexed before the startup scan.\n";
const editedBody = "This note was changed before the startup scan.\n";
const originalHash = `sha256:${createHash("sha256").update(originalBody).digest("hex")}`;
const timeoutMs = Number(process.env.E2E_OBSIDIAN_LOCAL_DB_TIMEOUT_MS ?? 15000);

async function writeNotes(vaultPath: string, notes: string[], body: string, mtime: Date): Promise<void> {
    await Promise.all(
        notes.map(async (path) => {
            const fullPath = join(vaultPath, path);
            await writeFile(fullPath, body, "utf8");
            await utimes(fullPath, mtime, mtime);
        })
    );
}

const vault = await createTemporaryVault({ prefix: "livesync-startup-scan-resume-", pluginIds: [] });
let session: ObsidianLiveSyncSession | undefined;
try {
    const binary = requireObsidianBinary();
    const cli = discoverObsidianCli();
    const cliBinary = cli.binary ?? (process.env.OBSIDIAN_CLI?.trim() || "obsidian-cli");
    const initialMtime = new Date(Date.now() - 120000);
    await writeNotes(vault.path, paths, originalBody, initialMtime);
    await writeNotes(vault.path, editedPaths, editedBody, new Date(initialMtime.getTime() + 60000));
    session = await startObsidianLiveSyncSession({
        binary,
        cliBinary,
        vault,
        artifactRoot: process.env.E2E_OBSIDIAN_ARTIFACT_ROOT?.trim() || process.cwd(),
        pluginData: {
            isConfigured: true,
            settingVersion: CURRENT_SETTING_VERSION,
            doctorProcessedVersion: DoctorRegulation.version,
            versionUpFlash: "",
            useIndexedDBAdapter: false,
            strictContentCheckOnStartup: false,
            syncOnStart: false,
            liveSync: false,
            periodicReplication: false,
            P2P_Enabled: false,
            P2P_AutoStart: false,
            notifyThresholdOfRemoteStorageSize: 0,
        },
        lifecycle: {
            beforePluginStart: async ({ remoteDebuggingPort, pluginId: id }) => {
                await withObsidianPage(remoteDebuggingPort, async (page) => {
                    await page.evaluate(
                        "globalThis.__name ??= (target, value) => Object.defineProperty(target, 'name', { value, configurable: true })"
                    );
                    await page.evaluate((pluginId) => {
                        const host = window as unknown as SessionWindow;
                        const property = "__livesyncStartupScanResumeReleaseLayout" as const;
                        if (host[property]) {
                            throw new Error("The startup scan layout release was already installed.");
                        }
                        if (Object.keys(host.app.plugins.plugins).includes(pluginId)) {
                            throw new Error("LiveSync loaded before the controlled startup fixture was installed.");
                        }

                        const workspace = host.app.workspace;
                        const descriptor = Object.getOwnPropertyDescriptor(workspace, "onLayoutReady");
                        const originalOnLayoutReady = workspace.onLayoutReady;
                        const callbacks: Parameters<App["workspace"]["onLayoutReady"]>[0][] = [];
                        workspace.onLayoutReady = (callback) => {
                            callbacks.push(callback);
                        };
                        host[property] = () => {
                            if (descriptor) {
                                Object.defineProperty(workspace, "onLayoutReady", descriptor);
                            } else {
                                Reflect.deleteProperty(workspace, "onLayoutReady");
                            }
                            Reflect.deleteProperty(host, property);
                            for (const callback of callbacks.splice(0)) {
                                originalOnLayoutReady.call(workspace, callback);
                            }
                        };
                    }, id);
                });
            },
        },
    });
    const result = await withObsidianPage(session.remoteDebuggingPort, async (page) => {
        return await page.evaluate(
            async ({
                id,
                paths,
                editedPaths,
                originalBody,
                originalHash,
                initialMtime,
                provenanceStoreName,
                scanConcurrency,
                timeoutMs,
                applicationReadyEvent,
            }) => {
                function signal() {
                    let resolve!: () => void;
                    const promise = new Promise<void>((done) => {
                        resolve = done;
                    });
                    return { promise, resolve };
                }

                async function within<T>(operation: Promise<T>, description: string): Promise<T> {
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    const deadline = new Promise<never>((_, reject) => {
                        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}.`)), timeoutMs);
                    });
                    try {
                        return await Promise.race([operation, deadline]);
                    } finally {
                        clearTimeout(timer);
                    }
                }

                const { app } = window as unknown as SessionWindow;
                const restore: (() => void)[] = [];
                const fixtures = new Set<string>(paths);
                const started = new Set<string>();
                const premature: { path: string; phase: "hidden" | "visible" }[] = [];
                const held: { release: ReturnType<typeof signal>; settled: ReturnType<typeof signal> }[] = [];
                const seedFinished = signal();
                const firstBatchStarted = signal();
                const newHiddenWork = signal();
                const newVisibleWork = signal();
                const probeHasResult = signal();
                const releaseProbe = signal();
                const releaseLayoutCallbacks = (window as unknown as SessionWindow)
                    .__livesyncStartupScanResumeReleaseLayout;
                if (!releaseLayoutCallbacks) throw new Error("The startup scan layout interception was not installed.");
                let phase: "startup" | "hidden" | "visible" | "confirmed" = "startup";
                let probeCount = 0;
                let healthyProbeResults = 0;
                let seedError: unknown;

                try {
                    const { core } = app.plugins.plugins[id];
                    const { API, appLifecycle, database } = core.services;
                    const { fileHandler } = core.serviceModules;
                    const provenance =
                        core.services.keyValueDB.openSimpleStore<FileReflectionProvenanceRecord>(provenanceStoreName);
                    const originalPlatform = API.getPlatform.bind(API);
                    const originalIsMobile = API.isMobile.bind(API);
                    API.getPlatform = () => "ios";
                    API.isMobile = () => true;
                    restore.push(() => {
                        API.getPlatform = originalPlatform;
                        API.isMobile = originalIsMobile;
                    });

                    async function observe(path: string, reconcile: () => Promise<boolean>): Promise<boolean> {
                        if (!fixtures.has(path) || started.has(path)) return await reconcile();
                        started.add(path);
                        if (phase === "hidden" || phase === "visible") {
                            premature.push({ path, phase });
                            (phase === "hidden" ? newHiddenWork : newVisibleWork).resolve();
                        }
                        if (phase !== "startup" || held.length === scanConcurrency) return await reconcile();
                        const release = signal();
                        const settled = signal();
                        held.push({ release, settled });
                        if (held.length === scanConcurrency) firstBatchStarted.resolve();
                        await release.promise;
                        try {
                            return await reconcile();
                        } finally {
                            settled.resolve();
                        }
                    }

                    if (!fileHandler.canSkipUnchangedFile) {
                        throw new Error("The startup scan fixture requires unchanged-file detection.");
                    }
                    const originalCanSkip = fileHandler.canSkipUnchangedFile.bind(fileHandler);
                    const originalStore = fileHandler.storeFileToDB.bind(fileHandler);
                    fileHandler.canSkipUnchangedFile = (...args) =>
                        observe(args[0].path, () => originalCanSkip(...args));
                    fileHandler.storeFileToDB = (...args) =>
                        observe(typeof args[0] === "string" ? args[0] : args[0].path, () => originalStore(...args));
                    restore.push(() => {
                        fileHandler.canSkipUnchangedFile = originalCanSkip;
                        fileHandler.storeFileToDB = originalStore;
                    });

                    // Populate the open local database before any layout handlers or the scanner can process the files.
                    // The edited fixtures already exist on disk at a newer mtime, so there are no competing writes.
                    const removeSeed = appLifecycle.onLayoutReady.addHandler(async () => {
                        const body = new Blob([originalBody], { type: "text/plain" });
                        try {
                            for (const name of paths) {
                                const path = name as FilePathWithPrefix;
                                if (!editedPaths.includes(name)) {
                                    if (!(await originalStore(path))) {
                                        throw new Error(`Could not seed the unchanged fixture ${path}.`);
                                    }
                                    continue;
                                }
                                const saved = await database.localDatabase.putDBEntry({
                                    _id: await core.services.path.path2id(path),
                                    path,
                                    data: body,
                                    ctime: initialMtime,
                                    mtime: initialMtime,
                                    size: body.size,
                                    children: [],
                                    datatype: "plain",
                                    type: "plain",
                                    eden: {},
                                });
                                if (!saved || !saved.ok) {
                                    throw new Error(`Could not seed the preceding revision of ${path}.`);
                                }
                                // The old bytes and mtime describe the revision previously present on disk.
                                await provenance.set(path, {
                                    revision: saved.rev,
                                    observedStorageMtime: initialMtime,
                                    contentHash: originalHash,
                                    contentSize: body.size,
                                });
                            }
                            return true;
                        } catch (error) {
                            seedError = error;
                            return false;
                        } finally {
                            seedFinished.resolve();
                        }
                    }, -100);
                    restore.push(removeSeed);

                    const originalProbe = database.canReadCurrentDatabaseInfo.bind(database);
                    database.canReadCurrentDatabaseInfo = async () => {
                        if (phase === "startup" || phase === "hidden") return await originalProbe();
                        probeCount++;
                        if (phase === "confirmed") return await originalProbe();
                        const readable = await originalProbe();
                        if (readable) healthyProbeResults++;
                        probeHasResult.resolve();
                        await releaseProbe.promise;
                        return readable;
                    };
                    restore.push(() => {
                        database.canReadCurrentDatabaseInfo = originalProbe;
                    });

                    const doc = document;
                    const hiddenDescriptor = Object.getOwnPropertyDescriptor(doc, "hidden");
                    const visibilityDescriptor = Object.getOwnPropertyDescriptor(doc, "visibilityState");
                    Object.defineProperty(doc, "hidden", { configurable: true, get: () => phase === "hidden" });
                    Object.defineProperty(doc, "visibilityState", {
                        configurable: true,
                        get: () => (phase === "hidden" ? "hidden" : "visible"),
                    });
                    restore.push(() => {
                        for (const [key, descriptor] of [
                            ["hidden", hiddenDescriptor],
                            ["visibilityState", visibilityDescriptor],
                        ] as const) {
                            if (descriptor) Object.defineProperty(doc, key, descriptor);
                            else Reflect.deleteProperty(doc, key);
                        }
                    });

                    releaseLayoutCallbacks();
                    await within(seedFinished.promise, "the fixture revisions to be seeded in the local database");
                    if (seedError) throw seedError;
                    await within(firstBatchStarted.promise, "the first batch of startup reconciliations");
                    if (appLifecycle.isReady() || started.size !== scanConcurrency) {
                        throw new Error(
                            "The fixture did not pause the startup scan before the application became ready."
                        );
                    }
                    const pendingEdit = editedPaths.find((path) => !started.has(path));
                    if (!pendingEdit) throw new Error("The fixture left no edited note outside the first scan batch.");
                    const selected = database.localDatabase;
                    async function readNote(path: string, revision?: string) {
                        const current = database.localDatabase;
                        const meta = await current.getDBEntryMeta(path as FilePathWithPrefix, {
                            conflicts: true,
                            revs: true,
                            ...(revision ? { rev: revision } : {}),
                        });
                        if (!meta) throw new Error(`The local database had no metadata for ${path}.`);
                        const entry = await current.getDBEntryFromMeta(meta, false, true, true);
                        if (!entry)
                            throw new Error(`The local database had no readable body for ${path} at ${meta._rev}.`);
                        const data: unknown = entry.data;
                        const chunks = Array.isArray(entry.data) ? entry.data : [entry.data];
                        // Binary chunks are base64-encoded individually. The fixture contents are ASCII.
                        const body =
                            data instanceof Blob
                                ? await data.text()
                                : chunks.map((chunk) => (entry.datatype === "newnote" ? atob(chunk) : chunk)).join("");
                        const history = (meta as typeof meta & PouchDB.Core.GetMeta)._revisions;
                        const parent = history?.ids[1] ? `${history.start - 1}-${history.ids[1]}` : undefined;
                        return { body, revision: meta._rev, parent, conflicts: meta._conflicts ?? [] };
                    }
                    const previousNote = await readNote(pendingEdit);
                    if (previousNote.body !== originalBody) {
                        throw new Error(
                            `The local database did not retain the original body of ${pendingEdit}. Found ${JSON.stringify(previousNote.body)}.`
                        );
                    }
                    const recorded = await provenance.get(pendingEdit);
                    if (
                        !recorded ||
                        recorded.revision !== previousNote.revision ||
                        recorded.contentHash !== originalHash
                    ) {
                        throw new Error(
                            `The fixture did not retain the provenance of the previous revision of ${pendingEdit}.`
                        );
                    }

                    phase = "hidden";
                    doc.dispatchEvent(new Event("visibilitychange"));
                    // Let one worker finish while hidden. A renderer task allows the scanner's promise continuations to run.
                    const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
                    held[0].release.resolve();
                    await within(
                        Promise.race([held[0].settled.promise.then(nextTask), newHiddenWork.promise]),
                        "a hidden worker to finish"
                    );

                    phase = "visible";
                    doc.dispatchEvent(new Event("visibilitychange"));
                    for (const worker of held) worker.release.resolve();
                    // On the baseline the startup lifecycle can skip the probe. Observe early work even in that case.
                    await within(
                        Promise.race([probeHasResult.promise, newVisibleWork.promise]),
                        "the foreground probe or a new reconciliation"
                    );
                    if (premature.length === 0) {
                        await within(
                            Promise.all(held.map((worker) => worker.settled.promise)),
                            "the remaining in-flight workers to finish"
                        );
                        await nextTask();
                    }
                    if (premature.length > 0) {
                        const pathsByPhase = premature.map(({ path, phase }) => `${phase}: ${path}`).join(", ");
                        throw new Error(
                            `Startup scan began ${premature.length} new reconciliations before database confirmation (${pathsByPhase}). ` +
                                `Initial in-flight paths: ${held.length}. Foreground probes started: ${probeCount}. ` +
                                `Healthy results available for release: ${healthyProbeResults}.`
                        );
                    }
                    if (probeCount !== 1 || healthyProbeResults !== 1) {
                        throw new Error(
                            `Expected one successful foreground database probe, received ${probeCount} calls and ${healthyProbeResults} healthy results.`
                        );
                    }

                    const applicationReady = signal();
                    const removeApplicationReady = core.services.context.events.onceEvent(
                        applicationReadyEvent as typeof EVENT_APPLICATION_READY,
                        () => applicationReady.resolve()
                    );
                    restore.push(removeApplicationReady);
                    phase = "confirmed";
                    releaseProbe.resolve();
                    await within(applicationReady.promise, "the application-ready event after database confirmation");
                    if (!appLifecycle.isReady()) {
                        throw new Error("The application-ready event fired before the lifecycle became ready.");
                    }
                    const currentNote = await readNote(pendingEdit);
                    const conflictNotes = await Promise.all(
                        currentNote.conflicts.map((rev) => readNote(pendingEdit, rev))
                    );
                    return {
                        probed: probeCount,
                        keptConnection: database.localDatabaseDirect === selected,
                        reconciled: started.size,
                        pendingEdit,
                        previousRevision: previousNote.revision,
                        currentNote,
                        conflictNotes,
                    };
                } finally {
                    for (const worker of held) worker.release.resolve();
                    releaseProbe.resolve();
                    for (const reset of restore.reverse()) reset();
                }
            },
            {
                id: pluginId,
                paths,
                editedPaths,
                originalBody,
                originalHash,
                initialMtime: initialMtime.getTime(),
                provenanceStoreName: FILE_REFLECTION_PROVENANCE_STORE,
                scanConcurrency,
                timeoutMs,
                applicationReadyEvent: EVENT_APPLICATION_READY,
            }
        );
    });
    assert.equal(result.probed, 1, "The healthy connection should be checked once.");
    assert.equal(result.keptConnection, true, "The healthy database connection should remain open.");
    assert.equal(result.reconciled, paths.length, "The resumed startup scan should reconcile every fixture note.");
    assert.equal(
        result.currentNote.body,
        editedBody,
        `Startup scan did not store the offline edit to ${result.pendingEdit} as the current revision. ` +
            `Previous revision: ${result.previousRevision}. Current: ${JSON.stringify(result.currentNote)}. ` +
            `Conflicts: ${JSON.stringify(result.conflictNotes)}.`
    );
    assert.equal(
        result.currentNote.parent,
        result.previousRevision,
        "The offline edit should extend its recorded revision."
    );
    assert.deepEqual(result.currentNote.conflicts, [], "The known offline edit should remain on the existing branch.");
    console.log(
        `Startup scan resumed after database confirmation and stored the offline edit to ${result.pendingEdit}.`
    );
} finally {
    try {
        await session?.app.stop();
    } finally {
        await vault.dispose();
    }
}
