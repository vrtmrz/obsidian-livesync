import { withScope } from "octagonal-wheels/resource/scope";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DoctorRegulation } from "@vrtmrz/livesync-commonlib/compat/common/configForDoc";
import { createGCPinCodecForSettings, type GCDeviceIdentity } from "@vrtmrz/livesync-commonlib/replication";
import type { Locator, Page } from "playwright";
import { evalObsidianJson } from "../runner/cli.ts";
import {
    assertCouchDbReachable,
    createCouchDbDatabase,
    deleteCouchDbDatabase,
    fetchCouchDbDatabaseInfo,
    fetchCouchDbDocument,
    loadCouchDbConfig,
    makeUniqueDatabaseName,
    putCouchDbDocument,
    waitForCouchDbDocs,
} from "../runner/couchdb.ts";
import { requireObsidianBinary, requireObsidianCli } from "../runner/environment.ts";
import {
    createE2eCouchDbPluginData,
    createE2eObsidianDeviceLocalState,
    prepareRemote,
    pushLocalChanges,
    waitForLiveSyncCoreReady,
    waitForLocalDatabaseEntry,
} from "../runner/liveSyncWorkflow.ts";
import { startObsidianLiveSyncSession, type ObsidianLiveSyncSession } from "../runner/session.ts";
import {
    captureObsidianElement,
    obsidianRemoteDebuggingPort,
    openLiveSyncSettings,
    waitForVisibleObsidianDialogue,
    withObsidianPage,
} from "../runner/ui.ts";
import { createTemporaryVault, type TemporaryVault } from "../runner/vault.ts";

process.env.E2E_OBSIDIAN_CLI_TIMEOUT_MS ??= "30000";
const timeout = 20000;
const encryption = { encrypt: true, passphrase: "coordinated-gc-e2e-fixture" };
const controlId = "/sys:gc:control-v1";
const shared = { path: "Shared.md", content: "A shared note that must survive collection.\n" };
const edited = { path: "Edited.md", content: "Original content before the unsent edit.\n" };
const reused = { path: "Reused.md", content: "A retired Chunk that an unsent edit will need again.\n" };
const orphan = { path: "Retired.md", content: "An unused Chunk that must stay deleted.\n" };

function isGenerationOneTombstone(leaf: unknown): boolean {
    if (typeof leaf !== "object" || leaf === null || !("ok" in leaf)) {
        return false;
    }
    const { ok } = leaf;
    return (
        typeof ok === "object" &&
        ok !== null &&
        "_deleted" in ok &&
        ok._deleted === true &&
        "gcGeneration" in ok &&
        ok.gcGeneration === 1
    );
}

function readMember(member: unknown): GCDeviceIdentity {
    assert.ok(typeof member === "object" && member !== null && "deviceId" in member && "databaseId" in member);
    assert.ok(typeof member.deviceId === "string" && typeof member.databaseId === "string");
    return { deviceId: member.deviceId, databaseId: member.databaseId };
}

function button(pane: Locator, name: string) {
    return pane.getByRole("button", { name, exact: true });
}

async function waitForStatus(dialogue: Locator, expected: string) {
    await dialogue.locator(".gc-status").getByText(expected, { exact: false }).waitFor({ timeout });
}

function coordinatedGCPanel(pane: Locator) {
    return pane.getByRole("heading", { name: "Coordinated Garbage Collection", exact: true }).locator("..");
}

function coordinatedGCToggle(section: Locator) {
    const label = section.page().getByText("Use Coordinated Garbage Collection", { exact: true });
    return section.locator(".setting-item").filter({ has: label }).locator(".checkbox-container");
}

async function assertIncompatibleMaintenanceActionsDisabled(pane: Locator): Promise<void> {
    for (const name of ["Send chunks", "Perform Garbage Collection"]) {
        const action = button(pane, name);
        await action.waitFor({ timeout });
        assert.equal(await action.isDisabled(), true, `${name} must be disabled when Coordinated GC is enabled`);
        assert.equal(await action.evaluate((element) => element.classList.contains("mod-warning")), false);
    }
}

async function captureMaintenance(session: ObsidianLiveSyncSession, pane: Locator): Promise<void> {
    if (!process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR) {
        return;
    }
    const section = coordinatedGCPanel(pane);
    const syncing = pane.getByRole("heading", { name: "Syncing", exact: true });
    await captureObsidianElement(session.remoteDebuggingPort, "01-maintenance.png", async (page) => {
        await button(section, "Manage").waitFor({ timeout });
        await section.evaluate((element) => element.scrollIntoView({ block: "center" }));
        const modal = page.locator(".modal.mod-settings:visible").last();
        const [sectionBounds, syncingBounds, modalBounds] = await Promise.all([
            section.boundingBox(), syncing.boundingBox(), modal.boundingBox(),
        ]);
        assert.ok(sectionBounds && syncingBounds && modalBounds);
        assert.ok(sectionBounds.y + sectionBounds.height <= syncingBounds.y, "Coordinated GC belongs above Syncing");
        assert.ok(
            sectionBounds.y >= modalBounds.y &&
                syncingBounds.y + syncingBounds.height <= modalBounds.y + modalBounds.height,
            "The screenshot must show the whole Coordinated GC section and the Syncing heading"
        );
        return modal;
    }, timeout);
}

async function assertFullWidthAction(dialogue: Locator, label: string) {
    const group = dialogue.locator(":scope > .button-group");
    const primary = button(group, label);
    await primary.waitFor({ timeout });
    const captions = [label, "Refresh", "Close"];
    assert.deepEqual((await group.getByRole("button").allTextContents()).map((text) => text.trim()), captions);
    const groupBounds = await group.boundingBox();
    assert.ok(groupBounds);
    for (const caption of captions) {
        const bounds = await button(group, caption).boundingBox();
        assert.ok(bounds);
        assert.ok(Math.abs(groupBounds.width - bounds.width) < 1, "Each action fills the button group");
        assert.ok(Math.abs(groupBounds.x - bounds.x) < 1, "Each action aligns with the button group");
    }
}

async function captureDialogue(session: ObsidianLiveSyncSession, filename: string, dialogue: Locator) {
    if (!process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR) return;
    await captureObsidianElement(session.remoteDebuggingPort, filename, async (page) => {
        await dialogue.waitFor({ timeout });
        return page.locator(".modal:visible").last();
    }, timeout);
}

async function openGCDialogue(pane: Locator, page: Page): Promise<Locator> {
    await button(coordinatedGCPanel(pane), "Manage").click();
    const modal = await waitForVisibleObsidianDialogue(page, "Reclaim unreferenced CouchDB Chunks", timeout);
    return modal.locator(".dialog-host");
}

async function withGCDialogue<T>(
    session: ObsidianLiveSyncSession,
    work: (dialogue: Locator) => Promise<T>
): Promise<T> {
    return await withMaintenance(session, async (pane, page) => {
        const dialogue = await openGCDialogue(pane, page);
        try {
            return await work(dialogue);
        } finally {
            await button(dialogue, "Close").click();
            await dialogue.waitFor({ state: "hidden", timeout });
        }
    });
}

async function withMaintenance<T>(
    vault: ObsidianLiveSyncSession,
    work: (pane: Locator, page: Page) => Promise<T>
): Promise<T> {
    return await withObsidianPage(vault.remoteDebuggingPort, async (page) => {
        const settings = await openLiveSyncSettings(page, timeout);
        try {
            const pane = await settings.openPage("Maintenance");
            await coordinatedGCPanel(pane).getByText("Manage Coordinated Garbage Collection", { exact: true }).waitFor({ timeout });
            return await work(pane, settings.page);
        } finally {
            await settings.close();
        }
    });
}

async function showGCRemovalConfirmation(page: Page, peer: Locator, id: string) {
    await button(peer, `More actions for ${id}`).click({ timeout });
    const menu = page.locator(".menu:visible").last();
    await menu.getByText("Remove from Coordinated GC…", { exact: true }).click({ timeout });
    await peer.getByText("Remove this device from Coordinated GC?", { exact: true }).waitFor({ timeout });
}

async function assertFiles(vault: TemporaryVault, files: { path: string; content: string }[], absent: string[]) {
    const deadline = Date.now() + timeout;
    while (true) {
        const actual = await Promise.all(
            [...files.map(({ path }) => path), ...absent].map((path) =>
                readFile(join(vault.path, path), "utf8").catch((error: NodeJS.ErrnoException) => {
                    if (error.code !== "ENOENT") throw error;
                    return undefined;
                })
            )
        );
        const expected = [...files.map(({ content }) => content), ...absent.map(() => undefined)];
        if (actual.every((content, index) => content === expected[index]) || Date.now() >= deadline) {
            assert.deepEqual(actual, expected, `Vault files in ${vault.name}`);
            return;
        }
        await delay(250);
    }
}

async function main() {
    const config = await loadCouchDbConfig();
    const cli = requireObsidianCli();
    const binary = requireObsidianBinary();
    const name = makeUniqueDatabaseName(config.dbPrefix, "coordinated-gc");
    const remoteUrl = `${config.uri}/${encodeURIComponent(name)}`;
    const headers = {
        authorization: `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`,
    };
    const firstPort = obsidianRemoteDebuggingPort();
    const sessions: ObsidianLiveSyncSession[] = [];
    const vaults: TemporaryVault[] = [];

    const evaluate = <T>(session: ObsidianLiveSyncSession, script: string) =>
        evalObsidianJson<T>(cli, script, session.cliEnv);
    const sync = (session: ObsidianLiveSyncSession) => pushLocalChanges(cli, session.cliEnv);
    const entry = (session: ObsidianLiveSyncSession, path: string) =>
        waitForLocalDatabaseEntry(cli, session.cliEnv, path);
    const control = async () => {
        const document = await fetchCouchDbDocument(config, name, controlId);
        const { _rev, state, completedGeneration, members } = document;
        assert.equal(typeof _rev, "string");
        assert.ok(state === "open" || state === "preparing" || state === "deleting");
        assert.equal(typeof completedGeneration, "number");
        assert.ok(Array.isArray(members));
        return { _rev, state, completedGeneration, members: members.map(readMember) };
    };
    const db = "app.plugins.plugins['obsidian-livesync'].core.localDatabase.localDatabase";
    const localSequence = (session: ObsidianLiveSyncSession) =>
        evaluate(session, `(async()=>JSON.stringify((await ${db}.info()).update_seq))()`);

    async function start(label: string) {
        const vault = await createTemporaryVault(`obsidian-livesync-gc-${label}-`);
        vaults.push(vault);
        const session = await startObsidianLiveSyncSession({
            binary,
            cliBinary: cli,
            vault,
            env: {
                E2E_OBSIDIAN_REMOTE_DEBUGGING_PORT: String(firstPort + sessions.length),
                XDG_RUNTIME_DIR: vault.statePath,
            },
            lifecycle: {
                beforeLaunch: async () => {
                    const path = join(vault.userDataPath, "obsidian.json");
                    const registry = JSON.parse(await readFile(path, "utf8"));
                    registry.updateDisabled = true;
                    await writeFile(path, JSON.stringify(registry));
                },
            },
            artifactRoot: process.env.E2E_OBSIDIAN_ARTIFACT_ROOT,
            localStorageEntries: createE2eObsidianDeviceLocalState(vault.name),
            pluginData: createE2eCouchDbPluginData(
                { ...config, dbName: name },
                {
                    ...encryption,
                    E2EEAlgorithm: "v2",
                    acceptUnencryptedContent: false,
                    usePathObfuscation: true,
                    useCoordinatedGC: false,
                    readChunksOnline: true,
                    useRequestAPI: true,
                    deleteMetadataOfDeletedFiles: true,
                    doctorProcessedVersion: DoctorRegulation.version,
                    periodicReplication: false,
                    syncOnFileOpen: false,
                    syncOnEditorSave: false,
                    syncAfterMerge: false,
                    notifyThresholdOfRemoteStorageSize: -1,
                }
            ),
        });
        sessions.push(session);
        await waitForLiveSyncCoreReady(cli, session.cliEnv);
        assert.equal(await evaluate(session, "JSON.stringify(app.vault.getName())"), vault.name);
        assert.deepEqual(
            await evaluate(
                session,
                `(()=>{
                const {encrypt, E2EEAlgorithm, acceptUnencryptedContent} =
                    app.plugins.plugins['obsidian-livesync'].core.services.setting.currentSettings();
                return JSON.stringify({encrypt,E2EEAlgorithm,acceptUnencryptedContent});
            })()`
            ),
            { encrypt: true, E2EEAlgorithm: "v2", acceptUnencryptedContent: false }
        );
        return session;
    }

    async function expireHistory(session: ObsidianLiveSyncSession, member: GCDeviceIdentity, expectedIds: string[]) {
        const salt = await evaluate<number[]>(
            session,
            `(async()=>{
                const core=app.plugins.plugins['obsidian-livesync'].core;
                return JSON.stringify(Array.from(await core.replicator.getReplicationPBKDF2Salt(core.settings)));
            })()`
        );
        const codec = createGCPinCodecForSettings(encryption, async () => Uint8Array.from(salt));
        assert.ok(codec);
        const identity = encodeURIComponent(JSON.stringify([member.deviceId, member.databaseId]));
        const id = `_local/livesync-gc-pin-v1-history-${identity}`;
        const doc = await fetchCouchDbDocument(config, name, id);
        assert.equal(doc.refs, undefined);
        assert.ok(typeof doc.ciphertext === "string");
        const storedRefs: unknown = JSON.parse(await codec.decode(doc.ciphertext));
        assert.ok(Array.isArray(storedRefs));
        const refs = storedRefs.map((ref: unknown) => {
            assert.ok(typeof ref === "object" && ref !== null && "id" in ref && "rev" in ref);
            assert.ok(typeof ref.id === "string" && typeof ref.rev === "string");
            return { id: ref.id, rev: ref.rev };
        });
        for (const expectedId of expectedIds) {
            assert.ok(
                refs.some((ref) => ref.id === expectedId),
                "Expected a History Pin for the previous revision"
            );
        }
        // Age the actual pins without changing either renderer's clock.
        const ciphertext = await codec.encode(JSON.stringify(refs.map((ref) => ({ ...ref, expiresAt: 1 }))));
        await putCouchDbDocument(config, name, { ...doc, ciphertext });
        return async () => {
            const pruned = await fetchCouchDbDocument(config, name, id);
            assert.ok(typeof pruned.ciphertext === "string");
            assert.deepEqual(JSON.parse(await codec.decode(pruned.ciphertext)), []);
        };
    }

    await assertCouchDbReachable(config);
    const versionResponse = await fetch(config.uri, { headers });
    assert.ok(versionResponse.ok);
    const version: unknown = await versionResponse.json();
    assert.ok(typeof version === "object" && version !== null && "version" in version);
    const couchDbVersion = version.version;
    assert.equal(couchDbVersion, "3.5.0");
    await createCouchDbDatabase(config, name);
    await withScope(sessions, async (scope) => {
        scope.defer(async () => {
            const stopped = await Promise.allSettled(sessions.map((session) => session.app.stop()));
            const removed = await Promise.allSettled([
                ...vaults.map((vault) => vault.dispose()),
                deleteCouchDbDatabase(config, name),
            ]);
            const failures = [...stopped, ...removed].flatMap((result) =>
                result.status === "rejected" ? [result.reason] : []
            );
            if (failures.length) {
                throw new Error(`Could not clean up the Coordinated GC fixtures\n${failures.map(String).join("\n")}`);
            }
        });
        const a = await start("a");
        await prepareRemote(cli, a.cliEnv);
        const b = await start("b");
        const obsidianVersion = await withObsidianPage(a.remoteDebuggingPort, (page) =>
            page.evaluate(() => navigator.userAgent.match(/obsidian\/([^ ]+)/u)?.[1])
        );
        assert.equal(obsidianVersion, "1.12.7");
        console.log(`Obsidian ${obsidianVersion}, CouchDB ${couchDbVersion}, strict E2EE V2`);

        for (const [index, session] of [a, b].entries()) {
            const requestCount = () =>
                evaluate<number>(
                    session,
                    "JSON.stringify(app.plugins.plugins['obsidian-livesync'].core.services.API.requestCount.value)"
                );
            const before = Number(await requestCount());
            await withMaintenance(session, async (pane, page) => {
                const section = coordinatedGCPanel(pane);
                const manage = button(section, "Manage");
                await manage.waitFor({ timeout });
                assert.equal(await manage.isDisabled(), true);
                await coordinatedGCToggle(section).click({ timeout });
                await manage.and(pane.locator("button:enabled")).waitFor({ timeout });
                await assertIncompatibleMaintenanceActionsDisabled(pane);
                const dataPath = join(vaults[index].path, ".obsidian", "plugins", "obsidian-livesync", "data.json");
                const { useCoordinatedGC, readChunksOnline } = JSON.parse(await readFile(dataPath, "utf8"));
                assert.deepEqual({ useCoordinatedGC, readChunksOnline }, { useCoordinatedGC: true, readChunksOnline: false });
                if (index === 0) {
                    await captureMaintenance(session, pane);
                }
                await delay(500);
                assert.equal(
                    Number(await requestCount()),
                    before,
                    "Opening Maintenance and enabling Coordinated GC must make no CouchDB requests"
                );
                const dialogue = await openGCDialogue(pane, page);
                try {
                    await waitForStatus(dialogue, "Applied generation 0");
                    await waitForStatus(
                        dialogue,
                        index === 0
                            ? "Not set up on this CouchDB remote yet"
                            : "Generation 0 (Open) · Enrolled devices: 1"
                    );
                    const after = Number(await requestCount());
                    assert.ok(after > before, `Opening the dialogue must contact CouchDB (${before} → ${after})`);
                    if (index === 0) {
                        await assertFullWidthAction(dialogue, "Enable and enrol this device");
                        await captureDialogue(session, "02-not-set-up.png", dialogue);
                    }
                    await button(dialogue, index === 0 ? "Enable and enrol this device" : "Enrol this device").click();
                    await waitForStatus(dialogue, "This device is enrolled.");
                    await waitForStatus(dialogue, `Enrolled devices: ${index + 1}`);
                    assert.equal((await control()).members.length, index + 1);
                    if (index === 0) {
                        await waitForStatus(dialogue, "Generation 0 (Open)");
                        assert.equal(await dialogue.getByRole("button").count(), 3);
                        await assertFullWidthAction(dialogue, "Collect unused Chunks");
                        await captureDialogue(session, "03-enrolled-open.png", dialogue);
                    }
                } finally {
                    await button(dialogue, "Close").click();
                    await dialogue.waitFor({ state: "hidden", timeout });
                }
            });
        }
        const [memberA, memberB] = (await control()).members;
        console.log("A and B enabled GC without HTTP, turned off on-demand reads, and enrolled through the UI");

        const paletteOpened = await evaluate<boolean>(
            a,
            'JSON.stringify(app.commands.executeCommandById("obsidian-livesync:coordinated-gc"))'
        );
        assert.equal(paletteOpened, true, "The Obsidian command palette action must be available");
        await withObsidianPage(a.remoteDebuggingPort, async (page) => {
            const modal = await waitForVisibleObsidianDialogue(page, "Reclaim unreferenced CouchDB Chunks", timeout);
            try {
                await waitForStatus(modal, "Enrolled devices: 2");
            } finally {
                await button(modal, "Close").click();
                await modal.waitFor({ state: "hidden", timeout });
            }
        });
        console.log("The Obsidian palette command opened the Coordinated GC dialogue");

        await evaluate(
            a,
            `(async()=>{
            for(const note of ${JSON.stringify([shared, edited, reused, orphan])}) {
                await app.vault.create(note.path,note.content);
            }
            return JSON.stringify(true);
        })()`
        );
        const sharedEntry = await entry(a, shared.path);
        const reusedEntry = await entry(a, reused.path);
        const orphanEntry = await entry(a, orphan.path);
        const chunkGroups = [sharedEntry.children, reusedEntry.children, orphanEntry.children];
        assert.ok(
            chunkGroups.every((ids) => ids.length > 0),
            "Each fixture note must have Chunks"
        );
        const chunkIds = chunkGroups.flat();
        assert.equal(new Set(chunkIds).size, chunkIds.length, "Fixture Chunk IDs must be distinct");
        await sync(a);
        await sync(b);
        await assertFiles(vaults[1], [shared, edited, reused, orphan], []);
        await evaluate(
            a,
            `(async()=>{
            for(const path of ${JSON.stringify([reused.path, orphan.path])}) {
                await app.vault.delete(app.vault.getAbstractFileByPath(path));
            }
            return JSON.stringify(true);
        })()`
        );
        await sync(a);
        await sync(b);
        const retiredPaths = [reused.path, orphan.path];
        await assertFiles(vaults[1], [shared, edited], retiredPaths);
        const retiredIds = [reusedEntry.id, orphanEntry.id];
        await expireHistory(a, memberA, retiredIds);
        await expireHistory(b, memberB, retiredIds);
        const remoteEditBefore = await fetchCouchDbDocument(config, name, (await entry(b, edited.path)).id);
        await evaluate(
            b,
            `(async()=>{
            await app.vault.modify(app.vault.getAbstractFileByPath(${JSON.stringify(edited.path)}), ${JSON.stringify(reused.content)});
            return JSON.stringify(true);
        })()`
        );
        const unsent = await entry(b, edited.path);
        assert.deepEqual(unsent.children, reusedEntry.children);
        assert.notEqual(unsent.rev, remoteEditBefore._rev);
        assert.equal((await fetchCouchDbDocument(config, name, unsent.id))._rev, remoteEditBefore._rev);
        console.log("Created two remote orphan Chunks and kept B's edit referencing one of them unsent");

        const localBefore = await localSequence(a);
        const remoteBefore = (await fetchCouchDbDatabaseInfo(config, name)).update_seq;
        await withMaintenance(a, assertIncompatibleMaintenanceActionsDisabled);
        assert.equal(await localSequence(a), localBefore);
        assert.equal((await fetchCouchDbDatabaseInfo(config, name)).update_seq, remoteBefore);
        console.log("Legacy garbage collection and Send chunks remained disabled without database changes");

        await withGCDialogue(a, async (dialogue) => {
            await button(dialogue, "Collect unused Chunks").click();
            await waitForStatus(dialogue, "Collection completed at generation 1");
            await waitForStatus(dialogue, "Generation 1 (Open)");
            await waitForStatus(dialogue, "Applied generation 1");
        });
        const collected = await control();
        assert.deepEqual(
            { state: collected.state, generation: collected.completedGeneration },
            { state: "open", generation: 1 }
        );
        const assertGenerationOneTombstones = async (ids: readonly string[]) => {
            for (const id of ids) {
                const response = await fetch(`${remoteUrl}/${encodeURIComponent(id)}?open_revs=all`, {
                    headers: { ...headers, accept: "application/json" },
                });
                assert.ok(response.ok);
                const leaves: unknown = await response.json();
                assert.ok(Array.isArray(leaves));
                assert.ok(leaves.length > 0 && leaves.every(isGenerationOneTombstone));
            }
        };
        const collectedChunks = [...reusedEntry.children, ...orphanEntry.children];
        await assertGenerationOneTombstones(collectedChunks);
        for (const id of sharedEntry.children) {
            assert.equal((await fetchCouchDbDocument(config, name, id))._deleted, undefined);
        }
        console.log(
            "A completed generation 1 through the UI. Both orphan Chunks were tombstoned and shared Chunks survived"
        );

        await sync(a);
        await assertGenerationOneTombstones(collectedChunks);
        const attempt = evaluate<{ status: string; errorName: string }>(
            b,
            `(async()=>{
                const core = app.plugins.plugins['obsidian-livesync'].core;
                const outcome = await core.services.replication.replicateUserInitiated();
                return JSON.stringify({status: outcome.status, errorName: outcome.error?.name});
            })()`
        );
        const [blocked] = await Promise.all([
            attempt,
            withObsidianPage(b.remoteDebuggingPort, async (page) => {
                const modal = await waitForVisibleObsidianDialogue(page, "Reclaim unreferenced CouchDB Chunks", timeout);
                const dialogue = modal.locator(".dialog-host");
                try {
                    await waitForStatus(dialogue, "Applied generation 0");
                    const guidance = dialogue.locator(".sls-info-note").filter({ hasText: "Please apply generation 1" });
                    await guidance.waitFor({ timeout });
                    assert.equal(await dialogue.locator(".sls-info-note").count(), 1);
                    const [applyBounds, guidanceBounds] = await Promise.all([
                        button(dialogue, "Apply generation 1").boundingBox(),
                        guidance.boundingBox(),
                    ]);
                    assert.ok(applyBounds && guidanceBounds);
                    assert.ok(Math.abs(applyBounds.x - guidanceBounds.x) < 1, "The primary action aligns with its guidance");
                    await assertGenerationOneTombstones(collectedChunks);
                    await assertFullWidthAction(dialogue, "Apply generation 1");
                    await captureDialogue(b, "04-apply-generation-1.png", dialogue);
                    await button(dialogue, "Apply generation 1").click();
                    await waitForStatus(dialogue, "Generation 1 applied. You can now resume synchronisation.");
                    await waitForStatus(dialogue, "Applied generation 1");
                    assert.equal(
                        await dialogue.getByText("A newer Coordinated GC generation is available", { exact: false }).count(),
                        0,
                        "The initial recovery notice must not return after applying the generation"
                    );
                } finally {
                    await button(dialogue, "Close").click();
                    await dialogue.waitFor({ state: "hidden", timeout });
                }
            }),
        ]);
        assert.deepEqual(blocked, { status: "failed", errorName: "GCCatchUpRequiredError" });
        for (const id of reusedEntry.children) {
            assert.equal((await fetchCouchDbDocument(config, name, id))._deleted, undefined);
        }
        await assertGenerationOneTombstones(orphanEntry.children);
        console.log("B's ordinary sync stopped at generation 0. The explicit Apply generation 1 repaired the required Chunk");

        await sync(b);
        for (const id of reusedEntry.children) {
            assert.equal((await fetchCouchDbDocument(config, name, id))._deleted, undefined);
        }
        await assertGenerationOneTombstones(orphanEntry.children);
        await waitForCouchDbDocs(config, name, (docs) =>
            docs.some((doc) => doc._id === unsent.id && doc._rev === unsent.rev)
        );
        await sync(a);
        const expectedFiles = [shared, { ...edited, content: reused.content }];
        for (const [index, session] of [a, b].entries()) {
            assert.equal(
                await evaluate(
                    session,
                    `(async()=>JSON.stringify((await ${db}.get('_local/livesync-gc-applied-v1')).lastAppliedGC))()`
                ),
                1
            );
            await assertFiles(vaults[index], expectedFiles, retiredPaths);
        }
        console.log(
            "Both Vaults applied generation 1. B repaired the missing Chunk and both Vaults have the same files"
        );

        const assertHistoryPruned = await expireHistory(b, memberB, [unsent.id]);
        await sync(b);
        await assertHistoryPruned();
        await withObsidianPage(a.remoteDebuggingPort, async (page) => {
            if (process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR) {
                // Fit the dialogue title, device cards, and confirmation in one capture.
                await page.setViewportSize({ width: 1120, height: 920 });
            }
            const settings = await openLiveSyncSettings(page, timeout);
            try {
                const pane = await settings.openPage("Remote Configuration");
                await button(pane, "Review devices").click({ timeout });
                const modal = await waitForVisibleObsidianDialogue(page, "Joined devices", timeout);
                const dialogue = modal.locator(".joined-devices-dialog");
                try {
                    const card = (id: string) => dialogue.locator(".device-card").filter({
                        has: dialogue.page().getByText(id, { exact: true }),
                    });
                    const peer = card(memberB.deviceId);
                    const badge = peer.getByText("Coordinated GC", { exact: true });
                    await badge.waitFor({ timeout });
                    assert.equal(await card(memberA.deviceId).locator(".device-more-actions").count(), 0);
                    const confirm = () => showGCRemovalConfirmation(page, peer, memberB.deviceId);
                    const before = await control();
                    await confirm();
                    await peer.scrollIntoViewIfNeeded({ timeout });
                    await captureDialogue(a, "05-joined-devices-gc-confirm.png", dialogue);
                    await button(peer, "Cancel").click();
                    assert.deepEqual(await control(), before, "Cancelling must leave membership unchanged");

                    await confirm();
                    const raw = await fetchCouchDbDocument(config, name, controlId);
                    await putCouchDbDocument(config, name, { ...raw, revisedDuringConfirmation: true });
                    await button(peer, "Remove from Coordinated GC").click();
                    await dialogue.getByRole("alert").getByText("Coordinated GC membership changed.", { exact: false })
                        .waitFor({ timeout });
                    assert.deepEqual((await control()).members, before.members, "A stale confirmation must leave membership unchanged");

                    await button(dialogue, "Refresh").click();
                    await confirm();
                    await button(peer, "Remove from Coordinated GC").click();
                    await dialogue.getByRole("status").getByText("The device was removed from Coordinated GC.", { exact: true })
                        .waitFor({ timeout });
                    await badge.waitFor({ state: "detached", timeout });
                    assert.equal(await peer.count(), 1, "The joined-device record must remain");
                    assert.deepEqual((await control()).members, [memberA]);
                    await captureDialogue(a, "06-joined-devices-gc-removed.png", dialogue);
                } finally {
                    await button(dialogue, "Close").click();
                    await dialogue.waitFor({ state: "hidden", timeout });
                }
            } finally {
                await settings.close();
            }
        });
        console.log(
            "Ordinary synchronisation pruned expired History Pins. Review devices preserved membership on cancellation and conflict, then removed B while retaining its joined-device record"
        );
    });
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
