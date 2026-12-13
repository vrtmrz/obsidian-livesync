import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { DEFAULT_SETTINGS } from "@vrtmrz/livesync-commonlib/settings";
import { encodeSettingsToQRCodeData } from "@vrtmrz/livesync-commonlib/compat/API/processSetting";
import type ObsidianLiveSyncPlugin from "../../../src/main.ts";
import type { ModuleObsidianSettingDialogue } from "../../../src/modules/features/ModuleObsidianSettingTab.ts";
import type { SetupManager } from "../../../src/modules/features/SetupManager.ts";
import { requireObsidianBinary, requireObsidianCli } from "../runner/environment.ts";
import { startObsidianLiveSyncSession } from "../runner/session.ts";
import { openLiveSyncSettings, withObsidianPage } from "../runner/ui.ts";
import { createTemporaryVault } from "../runner/vault.ts";

const invitation = ".sls-onboarding-invitation-action";
const fetchFlag = "flag_fetch.md";
const rebuildFlag = "flag_rebuild.md";
const connection = {
    couchDB_URI: "http://127.0.0.1:1",
    couchDB_DBNAME: "wizard-reservation",
    couchDB_USER: "fixture",
    couchDB_PASSWORD: "fixture",
};
const previousConnection = { ...connection, couchDB_URI: "http://127.0.0.1:2", couchDB_DBNAME: "previous-remote" };
const cases = [
    "existing",
    "new",
    "retry",
    "cancel",
    "blocked",
    "save-failed",
    "restore",
    "restore-with-notice",
] as const;
type Scenario = (typeof cases)[number];
type ObsidianWindow = typeof window & { app: { plugins: { plugins: Record<string, ObsidianLiveSyncPlugin> } } };

/** Reads setup, lifecycle, and replication state from the active Obsidian renderer for scenario assertions. */
async function readRunningState(page: Page) {
    return await page.evaluate((selector) => {
        const { core } = (window as ObsidianWindow).app.plugins.plugins["obsidian-livesync"];
        const { settings, services } = core;
        const { sent, arrived } = services.replicator.replicationStatics.value;
        return core.kvDB.get("initialized").then((initialized) => ({
            configured: settings.isConfigured,
            uri: settings.couchDB_URI,
            database: settings.couchDB_DBNAME,
            activeRemote: settings.activeConfigurationId,
            profiles: Object.keys(settings.remoteConfigurations),
            suffix: settings.additionalSuffixOfDatabaseName,
            deviceName: services.setting.getDeviceAndVaultName(),
            showVerboseLog: settings.showVerboseLog,
            lessInformationInLog: settings.lessInformationInLog,
            onboarding: Boolean(document.querySelector(selector)),
            databaseReady: services.database.isDatabaseReady(),
            ready: services.appLifecycle.isReady(),
            scanned: initialized === true,
            transfers: { sent, arrived, active: services.replicator.finiteReplicationActivityCount.value },
        }));
    }, invitation);
}

/** Toggle the logging preference and wait for its new value to reach storage. */
async function saveLoggingPreference(page: Page, value: boolean): Promise<void> {
    const settings = await openLiveSyncSettings(page);
    try {
        const logging = await settings.openPage(settings.renderer === "imperative" ? "General Settings" : "Logging");
        await logging
            .locator(".setting-item")
            .filter({ hasText: "Show only notifications" })
            .locator(".checkbox-container")
            .click();
        await page.waitForFunction(async (expected) => {
            const plugin = (window as ObsidianWindow).app.plugins.plugins["obsidian-livesync"];
            return (await plugin.loadData())?.lessInformationInLog === expected;
        }, value);
    } finally {
        await settings.close();
    }
}

/**
 * Save a logging preference after a failed setup and reload the Vault. Only the logging edit should persist.
 */
async function verifyFailedSaveRecovery(
    page: Page,
    dataPath: string,
    before: Awaited<ReturnType<typeof readRunningState>>
): Promise<void> {
    const editedValue = !before.lessInformationInLog;
    await saveLoggingPreference(page, editedValue);
    const persisted = JSON.parse(await readFile(dataPath, "utf8"));
    assert.equal(persisted.lessInformationInLog, editedValue);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(
        ({ expected, selector }) => {
            const core = (window as ObsidianWindow).app?.plugins?.plugins["obsidian-livesync"]?.core;
            return core?.settings?.lessInformationInLog === expected && document.querySelector(selector) !== null;
        },
        { expected: editedValue, selector: invitation }
    );
    const reloaded = await readRunningState(page);
    console.log(JSON.stringify({ scenario: "save-failed", afterLoggingSave: persisted.isConfigured, reloaded }));
    assert.equal(persisted.isConfigured, before.configured, "Logging save carried failed setup into data.json");
    assert.equal(reloaded.configured, before.configured);
    assert.equal(reloaded.uri, previousConnection.couchDB_URI);
    assert.equal(reloaded.database, previousConnection.couchDB_DBNAME);
    assert.equal(reloaded.activeRemote, before.activeRemote);
    assert.deepEqual(reloaded.profiles, before.profiles);
    assert.equal(reloaded.onboarding, true);
    assert.equal(reloaded.databaseReady, false);
    assert.equal(reloaded.scanned, false);
}

/** Return false for a missing file and propagate other filesystem errors. */
async function fileExists(path: string): Promise<boolean> {
    try {
        return (await stat(path)).isFile();
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
    }
}

/** Restore a QR configuration through the settings-only dialogue and check the real Obsidian notice. */
async function verifySettingsOnlyRestore(
    page: Page,
    dataPath: string,
    bothSettingsWereEnabled: boolean
): Promise<void> {
    // An old QR may carry the source Vault's unconfigured state and settings that must start disabled.
    const qr = encodeSettingsToQRCodeData({
        ...DEFAULT_SETTINGS,
        ...connection,
        isConfigured: false,
        syncInternalFiles: true,
        usePluginSync: true,
    });
    const restoring = page.evaluate(async (qrData) => {
        const { core } = (window as ObsidianWindow).app.plugins.plugins["obsidian-livesync"];
        const setup = core["modules"].find((module): module is SetupManager => "decodeQR" in module);
        if (!setup) throw new Error("SetupManager is unavailable");
        const { appLifecycle } = core.services;
        const restart = appLifecycle.performRestart;
        const schedule = appLifecycle.scheduleRestart;
        const syncInternalFilesBefore = core.settings.syncInternalFiles;
        const usePluginSyncBefore = core.settings.usePluginSync;
        let restartRequested = false;
        appLifecycle.performRestart = () => {
            restartRequested = true;
        };
        appLifecycle.scheduleRestart = Object.assign(appLifecycle.performRestart, schedule);
        try {
            await setup.decodeQR(qrData);
            return {
                syncInternalFilesBefore,
                usePluginSyncBefore,
                configured: core.settings.isConfigured,
                restartRequested,
                ready: appLifecycle.isReady(),
                scanned: (await core.kvDB.get("initialized")) === true,
            };
        } finally {
            appLifecycle.performRestart = restart;
            appLifecycle.scheduleRestart = schedule;
        }
    }, qr);
    await page.getByRole("radio", { name: /Apply settings only/ }).check();
    await page.getByRole("button", { name: "Apply the settings", exact: true }).click();
    assert.deepEqual(await restoring, {
        syncInternalFilesBefore: bothSettingsWereEnabled,
        usePluginSyncBefore: bothSettingsWereEnabled,
        configured: true,
        restartRequested: false,
        ready: false,
        scanned: false,
    });

    const success = page.locator(".notice").filter({ hasText: /^The imported settings have been applied successfully\.$/u });
    await success.waitFor({ state: "visible" });
    const notice = page
        .locator(".notice")
        .filter({ hasText: /^(Setup turned off |Ui\.SetupWizard\.SettingsTurnedOff$)/u });
    let noticeText: string | undefined;
    if (bothSettingsWereEnabled) {
        await notice.waitFor({ state: "visible" });
        noticeText = (await notice.innerText()).trim();
        assert.equal(
            noticeText,
            "Setup turned off the following settings\n• Hidden file synchronization\n• Enable customization sync"
        );
        assert.equal(await success.isVisible(), true, "The success and safety notices should be separate");
        const diagnostics = process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR;
        if (diagnostics) {
            await mkdir(diagnostics, { recursive: true });
            await notice.screenshot({ path: join(diagnostics, "setup-disabled-setting-notice.png") });
            await page.screenshot({ path: join(diagnostics, "setup-disabled-setting-in-obsidian.png") });
        }
    } else {
        assert.equal(await notice.isVisible(), false, "Setup reported turning off an already disabled setting");
    }
    const saved = JSON.parse(await readFile(dataPath, "utf8"));
    assert.equal(saved.isConfigured, true);
    assert.equal(saved.syncInternalFiles, false);
    assert.equal(saved.usePluginSync, false);
    console.log(
        JSON.stringify({
            syncInternalFilesBefore: bothSettingsWereEnabled,
            syncInternalFilesSaved: saved.syncInternalFiles,
            usePluginSyncBefore: bothSettingsWereEnabled,
            usePluginSyncSaved: saved.usePluginSync,
            notice: noticeText ?? null,
        })
    );
}

/** Runs one reservation scenario in a temporary Vault and Obsidian session, asserting its saved and reloaded state. */
async function checkReservation(scenario: Scenario): Promise<void> {
    const binary = requireObsidianBinary();
    const cliBinary = requireObsidianCli();
    const vault = await createTemporaryVault("obsidian-livesync-e2e-wizard-reservation-");
    const dataPath = join(vault.path, ".obsidian/plugins/obsidian-livesync/data.json");
    const readSavedData = async () => ((await fileExists(dataPath)) ? await readFile(dataPath, "utf8") : undefined);
    try {
        if (scenario === "blocked") {
            await mkdir(join(vault.path, fetchFlag));
        }
        if (scenario === "retry") {
            await writeFile(join(vault.path, fetchFlag), "Previous reservation");
        }
        const session = await startObsidianLiveSyncSession({
            binary,
            cliBinary,
            vault,
            artifactRoot: process.env.E2E_OBSIDIAN_ARTIFACT_ROOT,
            ...(scenario === "save-failed"
                ? { pluginData: { ...previousConnection, isConfigured: false } }
                : scenario === "restore-with-notice"
                  ? {
                        pluginData: {
                            isConfigured: false,
                            // Customisation sync needs a device name to stay enabled on start-up.
                            deviceAndVaultName: "notice-fixture-device",
                            syncInternalFiles: true,
                            usePluginSync: true,
                        },
                    }
                  : scenario === "new"
                    ? {
                          pluginData: {
                              isConfigured: false,
                              additionalSuffixOfDatabaseName: "fixture-scope",
                              showVerboseLog: true,
                          },
                      }
                    : {}),
        });
        try {
            await withObsidianPage(session.remoteDebuggingPort, async (page) => {
                await page.locator(invitation).first().waitFor({ state: "visible" });
                if (scenario === "restore" || scenario === "restore-with-notice") {
                    await verifySettingsOnlyRestore(page, dataPath, scenario === "restore-with-notice");
                    for (const flag of [fetchFlag, rebuildFlag])
                        assert.equal(await fileExists(join(vault.path, flag)), false);
                    await page.reload({ waitUntil: "domcontentloaded" });
                    await page.waitForFunction((expectedDatabase) => {
                        const core = (window as ObsidianWindow).app?.plugins?.plugins["obsidian-livesync"]?.core;
                        return (
                            core?.settings?.isConfigured === true &&
                            core.settings.couchDB_DBNAME === expectedDatabase &&
                            core.settings.syncInternalFiles === false &&
                            core.settings.usePluginSync === false
                        );
                    }, connection.couchDB_DBNAME);
                    return;
                }
                const before = await readSavedData();
                const beforeFailure = scenario === "save-failed" ? await readRunningState(page) : undefined;
                const isNew = scenario === "new";
                const expectedDialogues = [
                    ["Intro", isNew ? "new-user" : "existing-user"],
                    [isNew ? "SelectMethodNewUser" : "SelectMethodExisting", "configure-manually"],
                    ["SetupRemoteE2EE", { encrypt: false }],
                    ["SetupRemote", "couchdb"],
                    ["SetupRemoteCouchDB", connection],
                    [isNew ? "OutroNewUser" : "OutroExistingUser", "apply"],
                ] as const;
                const outcome = await page.evaluate(
                    async ({ expectedDialogues, scenario }) => {
                        const plugin = (window as ObsidianWindow).app.plugins.plugins["obsidian-livesync"];
                        const { core } = plugin;
                        const setting = core.services.setting;
                        const originalSuffix = core.settings.additionalSuffixOfDatabaseName;
                        if (scenario === "new") {
                            setting.setDeviceAndVaultName("previous-device-name");
                            await setting.saveDeviceAndVaultName();
                        }
                        const setup = core["modules"].find(
                            (module): module is SetupManager => "startOnBoarding" in module
                        );
                        if (!setup) throw new Error("SetupManager is unavailable");
                        const lifecycle = core.services.appLifecycle;
                        const dialogManager = setup.dialogManager;
                        const originalOpen = dialogManager.openWithExplicitCancel;
                        const originalInspect = setup["selectInitialPathIdentity"];
                        const originalConfirm = core.confirm.confirmWithMessage;
                        const originalRestart = lifecycle.performRestart;
                        const originalSuspend = lifecycle.setSuspended;
                        const originalSave = plugin.saveData;
                        const saveError = new Error("Fixture settings write failed");
                        let dialogues = 0;
                        let confirmations = 0;
                        let deviceNameAtRestart: string | undefined;
                        const steps: string[] = [];
                        dialogManager.openWithExplicitCancel = async <Result>(component: unknown) => {
                            const { name } = component as { name: string };
                            const expected = expectedDialogues[dialogues++];
                            if (name !== expected?.[0]) {
                                throw new Error(`Expected ${expected?.[0]}, opened ${name}`);
                            }
                            return expected[1] as Result;
                        };
                        setup["selectInitialPathIdentity"] = async () => true;
                        core.confirm.confirmWithMessage = async (
                            _title: string,
                            _message: string,
                            actions: string[]
                        ) => {
                            if (actions[0] !== "Restart and Fetch Data" || actions[1] !== "Cancel") {
                                throw new Error(`Unexpected confirmation actions: ${actions.join(", ")}`);
                            }
                            confirmations++;
                            return actions[scenario === "cancel" ? 1 : 0];
                        };
                        lifecycle.performRestart = () => {
                            steps.push("restart");
                            if (scenario === "new") {
                                deviceNameAtRestart = setting.getDeviceAndVaultName();
                            }
                        };
                        lifecycle.setSuspended = (value: boolean) => {
                            steps.push(value ? "suspend" : "resume");
                            return originalSuspend.call(lifecycle, value);
                        };
                        plugin.saveData = async (data: unknown) => {
                            steps.push("save");
                            if (scenario === "save-failed") throw saveError;
                            if (scenario === "new") {
                                const module = core["modules"].find(
                                    (entry): entry is ModuleObsidianSettingDialogue => "settingTab" in entry
                                );
                                if (!module) throw new Error("LiveSync settings tab is unavailable");
                                module.settingTab.editingSettings.deviceAndVaultName = "edited-device-name";
                                await module.settingTab.saveSettings(["deviceAndVaultName"]);
                            }
                            await originalSave.call(plugin, data);
                            steps.push("saved");
                        };
                        let saveFailed = false;
                        try {
                            await setup.startOnBoarding();
                        } catch (error) {
                            if (error !== saveError) throw error;
                            saveFailed = true;
                        } finally {
                            dialogManager.openWithExplicitCancel = originalOpen;
                            setup["selectInitialPathIdentity"] = originalInspect;
                            core.confirm.confirmWithMessage = originalConfirm;
                            lifecycle.performRestart = originalRestart;
                            lifecycle.setSuspended = originalSuspend;
                            plugin.saveData = originalSave;
                        }
                        return {
                            dialogues,
                            confirmations,
                            steps,
                            saveFailed,
                            configured: core.settings.isConfigured,
                            ready: lifecycle.isReady(),
                            scanned: (await core.kvDB.get("initialized")) === true,
                            originalSuffix,
                            deviceNameAtRestart,
                        };
                    },
                    { expectedDialogues, scenario }
                );
                assert.equal(outcome.dialogues, expectedDialogues.length);
                assert.equal(outcome.confirmations, isNew ? 0 : 1);
                const saved = await readSavedData();
                if (scenario === "cancel" || scenario === "blocked" || scenario === "save-failed") {
                    const saveFailed = scenario === "save-failed";
                    console.log(JSON.stringify({ scenario, ...outcome }));
                    assert.equal(outcome.saveFailed, saveFailed);
                    assert.deepEqual(outcome.steps, saveFailed ? ["suspend", "save", "resume"] : []);
                    assert.equal(outcome.configured, false);
                    assert.equal(outcome.ready, false);
                    assert.equal(outcome.scanned, false);
                    assert.equal(saved, before);
                    assert.equal(await fileExists(join(vault.path, fetchFlag)), false);
                    assert.equal(await fileExists(join(vault.path, rebuildFlag)), false);
                    if (scenario === "blocked") {
                        assert.ok((await stat(join(vault.path, fetchFlag))).isDirectory());
                    }
                    if (beforeFailure) {
                        await verifyFailedSaveRecovery(page, dataPath, beforeFailure);
                        assert.equal(await fileExists(join(vault.path, fetchFlag)), false);
                        assert.equal(await fileExists(join(vault.path, rebuildFlag)), false);
                    }
                    return;
                }

                assert.deepEqual(outcome.steps, ["suspend", "save", "saved", "restart"]);
                const flagPath = join(vault.path, isNew ? rebuildFlag : fetchFlag);
                assert.equal(await readFile(flagPath, "utf8"), "");
                assert.equal(await fileExists(join(vault.path, isNew ? fetchFlag : rebuildFlag)), false);
                assert.ok(saved, "Setup must persist data.json before requesting a restart");
                const settings = JSON.parse(saved);
                assert.equal(Object.keys(settings.remoteConfigurations).length, 1);

                await page.reload({ waitUntil: "domcontentloaded" });
                const title = isNew
                    ? "Final Confirmation: Overwrite Server Data with This Device's Files"
                    : "Data retrieval scheduled";
                const confirmation = page
                    .locator(".modal-title, .vpk-action-dialog__title, .modal h2")
                    .filter({ hasText: title })
                    .first();
                const onboarding = page.locator(invitation).first();
                await confirmation.or(onboarding).first().waitFor({ state: "visible" });
                const observed = await readRunningState(page);
                const reachedConfirmation = await confirmation.isVisible();
                console.log(
                    JSON.stringify({
                        scenario,
                        storedConfigured: settings.isConfigured,
                        ...observed,
                        reachedConfirmation,
                        deviceNameAtRestart: outcome.deviceNameAtRestart,
                    })
                );
                assert.equal(reachedConfirmation, true, `Expected '${title}' after reloading the Vault`);
                assert.equal(observed.onboarding, false);
                assert.equal(settings.isConfigured, true);
                assert.equal(observed.configured, true);
                assert.equal(observed.uri, connection.couchDB_URI);
                assert.equal(observed.database, connection.couchDB_DBNAME);
                assert.equal(observed.ready, false);
                assert.equal(observed.scanned, false);
                assert.deepEqual(observed.transfers, { sent: 0, arrived: 0, active: 0 });
                assert.equal(await readFile(flagPath, "utf8"), "");
                if (isNew) {
                    assert.equal(observed.suffix, outcome.originalSuffix);
                    assert.equal(observed.suffix, "fixture-scope");
                    assert.equal(observed.showVerboseLog, true);
                    assert.equal(
                        observed.deviceName,
                        "edited-device-name",
                        "Reload lost the device name saved during reservation"
                    );
                    assert.equal(outcome.deviceNameAtRestart, "edited-device-name");
                }
            });
        } finally {
            await session.app.stop();
        }
    } finally {
        await vault.dispose();
    }
}

/** Executes each reservation scenario sequentially, giving each case its own temporary Vault and session. */
async function main(): Promise<void> {
    for (const scenario of cases) {
        await checkReservation(scenario);
        console.log(`Wizard reservation: ${scenario} passed`);
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
