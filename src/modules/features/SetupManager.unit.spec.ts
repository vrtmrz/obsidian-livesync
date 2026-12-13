import { MemoryValueStore } from "@vrtmrz/value-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    DEFAULT_SETTINGS,
    LOG_LEVEL_NOTICE,
    REMOTE_COUCHDB,
    REMOTE_MINIO,
    REMOTE_P2P,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { SettingService } from "@vrtmrz/livesync-commonlib/compat/services/base/SettingService";
import { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import { createNewVaultSettings } from "@/common/core/settings/newVaultSettings";
import type {
    P2PConnectionProbeAdmission,
    P2PConnectionProbeAdmissionResult,
    P2PConnectionProbeSettings,
} from "@vrtmrz/livesync-commonlib/p2p";
import OutroAskUserMode from "./SetupWizard/dialogs/OutroAskUserMode.svelte";
import OutroExistingUser from "./SetupWizard/dialogs/OutroExistingUser.svelte";
import OutroNewUser from "./SetupWizard/dialogs/OutroNewUser.svelte";
import UseSetupURI from "./SetupWizard/dialogs/UseSetupURI.svelte";

vi.mock("./SetupWizard/dialogs/Intro.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/SelectMethodNewUser.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/SelectMethodExisting.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/ScanQRCode.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/UseSetupURI.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/OutroNewUser.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/OutroExistingUser.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/OutroAskUserMode.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/ApplySettingsInitialisation.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/SetupRemote.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/SetupRemoteCouchDB.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/SetupRemoteBucket.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/SetupRemoteP2P.svelte", () => ({ default: {} }));
vi.mock("./SetupWizard/dialogs/SetupRemoteE2EE.svelte", () => ({ default: {} }));

vi.mock("@vrtmrz/livesync-commonlib/setup-uri", () => ({
    decodeQRCodeSettingsInput: vi.fn(),
}));

import { decodeQRCodeSettingsInput } from "@vrtmrz/livesync-commonlib/setup-uri";
import { SetupManager, UserMode } from "./SetupManager";

class TestSettingService extends SettingService<ServiceContext> {
    private stored?: ObsidianLiveSyncSettings;

    protected saveData(settings: ObsidianLiveSyncSettings): Promise<void> {
        this.stored = structuredClone(settings);
        return Promise.resolve();
    }
    protected loadData(): Promise<ObsidianLiveSyncSettings | undefined> {
        return Promise.resolve(structuredClone(this.stored));
    }
}

function createLegacyRemoteSetting(): ObsidianLiveSyncSettings {
    return {
        ...DEFAULT_SETTINGS,
        remoteConfigurations: {},
        activeConfigurationId: "",
        remoteType: REMOTE_COUCHDB,
        couchDB_URI: "http://localhost:5984",
        couchDB_USER: "user",
        couchDB_PASSWORD: "password",
        couchDB_DBNAME: "vault",
    };
}

const restoredNotice = "The imported settings have been applied successfully.";

/** Collect the notices in the order in which the wizard presented them. */
function setupNotices(calls: readonly unknown[][]) {
    return calls.filter(([, level]) => level === LOG_LEVEL_NOTICE).map(([message]) => message);
}

/** Return setup-disabled warning messages recorded by the test API log spy. */
function getSetupDisabledSettingsReports(logCalls: readonly unknown[][]): readonly unknown[][] {
    return logCalls.filter((call) => {
        const message = call[0];
        return typeof message === "string" && message.startsWith("Setup turned off ");
    });
}

function createSetupManager() {
    const setting = new TestSettingService(new ServiceContext(), {
        deviceValues: new MemoryValueStore(),
        APIService: {
            getSystemVaultName: vi.fn(() => "vault"),
            getAppID: vi.fn(() => "app"),
            confirm: {
                askString: vi.fn(() => Promise.resolve("")),
            },
            addLog: vi.fn(),
            addCommand: vi.fn(),
            registerWindow: vi.fn(),
            addRibbonIcon: vi.fn(),
            registerProtocolHandler: vi.fn(),
        } as any,
    });
    setting.settings = {
        ...DEFAULT_SETTINGS,
        remoteConfigurations: {},
        activeConfigurationId: "",
    };
    vi.spyOn(setting, "saveSettingData").mockResolvedValue();

    const dialogManager = {
        openWithExplicitCancel: vi.fn(),
        open: vi.fn(),
    };
    const services = {
        API: {
            addLog: vi.fn(),
            addCommand: vi.fn(),
            registerWindow: vi.fn(),
            addRibbonIcon: vi.fn(),
            registerProtocolHandler: vi.fn(),
        },
        UI: {
            dialogManager,
        },
        setting,
        replicator: {
            createRemoteResource: vi.fn(async () => ({
                inspectPathIdentity: vi.fn(async () => ({ status: "configured", pathNormalizationVersion: 0 })),
                dispose: vi.fn(async () => undefined),
            })),
        },
    } as any;
    const core: any = {
        _services: services,
        confirm: { confirmWithMessage: vi.fn() },
        rebuilder: {
            scheduleRebuild: vi.fn(async (prepareBeforeRestart?: () => Promise<void>) => {
                await prepareBeforeRestart?.();
                return true;
            }),
            scheduleFetch: vi.fn(async (prepareBeforeRestart?: () => Promise<void>) => {
                await prepareBeforeRestart?.();
                return true;
            }),
        },
    };
    Object.defineProperty(core, "services", {
        get() {
            return services;
        },
    });
    Object.defineProperty(core, "settings", {
        get() {
            return setting.settings;
        },
        set(value: ObsidianLiveSyncSettings) {
            setting.settings = value;
        },
    });

    const p2pSetupConnectionProbe: P2PConnectionProbeAdmission = {
        async run<T>(
            _settings: P2PConnectionProbeSettings,
            runOwnedTrial: () => Promise<T>
        ): Promise<P2PConnectionProbeAdmissionResult<T>> {
            return { status: "trial", result: await runOwnedTrial() };
        },
    };
    const manager = new SetupManager(core);
    manager.registerP2PSetupConnectionProbe(p2pSetupConnectionProbe);

    return {
        manager,
        setting,
        dialogManager,
        core,
        p2pSetupConnectionProbe,
    };
}

describe("SetupManager", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.restoreAllMocks();
    });

    it("opens P2P Setup with the registered owner admission", async () => {
        const { manager, setting, dialogManager, p2pSetupConnectionProbe } = createSetupManager();
        const settings = setting.currentSettings();
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("cancelled");

        await expect(manager.openP2PSetup(settings)).resolves.toBe("cancelled");

        expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ settings, connectionProbe: p2pSetupConnectionProbe })
        );
    });

    it.each([REMOTE_COUCHDB, REMOTE_MINIO])(
        "uses an existing remote declaration during first manual setup for %s",
        async (remoteType) => {
            const { manager, core, dialogManager } = createSetupManager();
            const dispose = vi.fn(async () => undefined);
            core.services.replicator.createRemoteResource.mockResolvedValue({
                inspectPathIdentity: vi.fn(async () => ({ status: "configured", pathNormalizationVersion: 0 })),
                dispose,
            });
            const confirm = vi.spyOn(manager, "onConfirmApplySettingsFromWizard").mockResolvedValue(true);
            dialogManager.openWithExplicitCancel.mockResolvedValue({
                couchDB_URI: "https://example.test",
                couchDB_DBNAME: "vault",
                couchDB_USER: "user",
                couchDB_PASSWORD: "pass",
                endpoint: "https://objects.test",
                bucket: "vault",
                accessKey: "key",
                secretKey: "secret",
                region: "auto",
                bucketPrefix: "",
            });
            const initial = { ...createLegacyRemoteSetting(), pathNormalizationVersion: 1 } as ObsidianLiveSyncSettings;
            if (remoteType === REMOTE_COUCHDB) await manager.onCouchDBManualSetup(UserMode.NewUser, initial);
            else await manager.onBucketManualSetup(UserMode.NewUser, initial);
            expect(confirm).toHaveBeenCalledWith(
                expect.objectContaining({ pathNormalizationVersion: 0 }),
                UserMode.NewUser,
                true
            );
            expect(dispose).toHaveBeenCalledOnce();
            expect(initial.pathNormalizationVersion).toBe(1);
        }
    );

    it.each([
        [{ status: "empty" }, 1],
        [{ status: "configured", pathNormalizationVersion: 1 }, 1],
    ] as const)("uses inspected setup identity %s", async (inspection, expected) => {
        const { manager, core, dialogManager } = createSetupManager();
        core.services.replicator.createRemoteResource.mockResolvedValue({
            inspectPathIdentity: vi.fn(async () => inspection),
            dispose: vi.fn(async () => undefined),
        });
        const confirm = vi.spyOn(manager, "onConfirmApplySettingsFromWizard").mockResolvedValue(true);
        dialogManager.openWithExplicitCancel.mockResolvedValue({
            couchDB_URI: "https://example.test",
            couchDB_DBNAME: "vault",
        });
        await manager.onCouchDBManualSetup(UserMode.NewUser, createNewVaultSettings());
        expect(confirm).toHaveBeenCalledWith(
            expect.objectContaining({ pathNormalizationVersion: expected }),
            UserMode.NewUser,
            true
        );
    });

    it("does not apply setup settings when identity inspection fails", async () => {
        const { manager, core, dialogManager, setting } = createSetupManager();
        const failure = new Error("remote unavailable");
        const dispose = vi.fn(async () => undefined);
        core.services.replicator.createRemoteResource.mockResolvedValue({
            inspectPathIdentity: vi.fn(async () => {
                throw failure;
            }),
            dispose,
        });
        const confirm = vi.spyOn(manager, "onConfirmApplySettingsFromWizard").mockResolvedValue(true);
        dialogManager.openWithExplicitCancel.mockResolvedValue({
            couchDB_URI: "https://example.test",
            couchDB_DBNAME: "vault",
        });
        await expect(manager.onCouchDBManualSetup(UserMode.NewUser, createNewVaultSettings())).resolves.toBe(false);
        expect(confirm).not.toHaveBeenCalled();
        expect(setting.saveSettingData).not.toHaveBeenCalled();
        expect(dispose).toHaveBeenCalledOnce();
    });

    it.each([
        [UserMode.Update, true],
        [UserMode.NewUser, false],
    ] as const)("keeps identity during profile edits in mode %s with activation %s", async (mode, activate) => {
        const { manager, core, dialogManager } = createSetupManager();
        const confirm = vi.spyOn(manager, "onConfirmApplySettingsFromWizard").mockResolvedValue(true);
        dialogManager.openWithExplicitCancel.mockResolvedValue({
            couchDB_URI: "https://example.test",
            couchDB_DBNAME: "vault",
        });
        await manager.onCouchDBManualSetup(mode, createLegacyRemoteSetting(), activate);
        expect(core.services.replicator.createRemoteResource).not.toHaveBeenCalled();
        expect(confirm).toHaveBeenCalledWith(expect.any(Object), mode, activate);
        expect(confirm.mock.calls[0]?.[0]).not.toHaveProperty("pathNormalizationVersion");
    });

    it.each([UserMode.ExistingUser, UserMode.NewUser])(
        "commits the accepted manual connection after reserving %s without replacing unrelated preferences",
        async (mode) => {
            const { manager, setting, dialogManager, core } = createSetupManager();
            const preserved = {
                isConfigured: false,
                additionalSuffixOfDatabaseName: "device-suffix",
                useIndexedDBAdapter: true,
                showVerboseLog: true,
                customChunkSize: 60,
            } as const;
            Object.assign(setting.settings, preserved);
            const original = mode === UserMode.NewUser ? createNewVaultSettings() : setting.currentSettings();
            dialogManager.openWithExplicitCancel
                .mockResolvedValueOnce({ encrypt: false })
                .mockResolvedValueOnce("couchdb")
                .mockResolvedValueOnce({
                    couchDB_URI: "https://couch.example",
                    couchDB_DBNAME: "notes",
                    couchDB_USER: "alice",
                    couchDB_PASSWORD: "secret",
                })
                .mockResolvedValueOnce("apply");
            core.confirm.confirmWithMessage.mockResolvedValueOnce("Restart and Fetch Data");
            const schedule = mode === UserMode.NewUser ? core.rebuilder.scheduleRebuild : core.rebuilder.scheduleFetch;
            schedule.mockImplementationOnce(async (prepare: () => Promise<void>) => {
                expect(setting.currentSettings()).toMatchObject(preserved);
                await prepare();
                return true;
            });

            await manager.onConfigureManually(original, mode);

            expect(schedule).toHaveBeenCalledOnce();
            expect(
                mode === UserMode.NewUser ? core.rebuilder.scheduleFetch : core.rebuilder.scheduleRebuild
            ).not.toHaveBeenCalled();
            expect(setting.currentSettings()).toMatchObject({
                ...preserved,
                isConfigured: true,
                couchDB_DBNAME: "notes",
            });
        }
    );

    it("keeps device settings and identity when accepting an appearance-only Setup URI", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const saved = {
            isConfigured: true,
            writeCredentialsForSettingSync: true,
            additionalSuffixOfDatabaseName: "device-suffix",
            pathNormalizationVersion: 1,
            idDerivationVersion: 1,
            idDerivationKey: "a4".repeat(32),
        } as const;
        Object.assign(setting.settings, saved);
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                displayLanguage: "ja",
                additionalSuffixOfDatabaseName: "other-device-suffix",
                isConfigured: false,
            })
            .mockResolvedValueOnce("compatible-existing-user");

        await manager.onUseSetupURI(UserMode.Unknown);

        expect(setting.currentSettings()).toMatchObject({ ...saved, displayLanguage: "ja" });
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
    });

    it("starts manual new-user setup from the recommended new-Vault settings", async () => {
        const { manager, dialogManager } = createSetupManager();
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("configure-manually");
        const configureManually = vi.spyOn(manager, "onConfigureManually").mockResolvedValue(true);
        const newVaultSettings = createNewVaultSettings();

        await manager.onOnboard(UserMode.NewUser);

        expect(newVaultSettings.customChunkSize).toBe(0);
        expect(configureManually).toHaveBeenCalledWith(newVaultSettings, UserMode.NewUser);
    });

    it("compatibility: normalises imported flat remote settings from a Setup URI before applying", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce(createLegacyRemoteSetting())
            .mockResolvedValueOnce("compatible-existing-user");

        const result = await manager.onUseSetupURI(UserMode.Unknown, "mock-config://settings");

        expect(result).toBe(true);
        expect(setting.currentSettings().remoteConfigurations["legacy-couchdb"]?.uri).toContain(
            "sls+http://user:password@localhost:5984"
        );
        expect(setting.currentSettings().activeConfigurationId).toBe("legacy-couchdb");
    });

    it("keeps a distinct legacy CouchDB profile and reuses the imported connection on a second import", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const previous = {
            id: "legacy-couchdb",
            name: "Original CouchDB",
            uri: "sls+https://old:secret@previous.example/?db=old-vault",
            isEncrypted: false,
        };
        Object.assign(setting.settings, {
            remoteConfigurations: { [previous.id]: previous },
            activeConfigurationId: previous.id,
            isConfigured: true,
        });
        const imported = { ...createLegacyRemoteSetting(), couchDB_URI: "https://incoming.example" };
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce(imported)
            .mockResolvedValueOnce("compatible-existing-user");

        await expect(manager.onUseSetupURI(UserMode.Unknown)).resolves.toBe(true);

        const current = setting.currentSettings();
        expect(current.remoteConfigurations[previous.id]).toEqual(previous);
        expect(Object.keys(current.remoteConfigurations)).toHaveLength(2);
        const selected = current.activeConfigurationId;
        expect(selected).not.toBe(previous.id);
        expect(current.remoteConfigurations[selected]?.uri).toContain("incoming.example");
        expect(current.couchDB_URI).toBe("https://incoming.example");

        dialogManager.openWithExplicitCancel.mockResolvedValueOnce(imported);
        await expect(manager.onUseSetupURI(UserMode.Unknown)).resolves.toBe(true);

        expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledTimes(3);
        expect(setting.currentSettings().activeConfigurationId).toBe(selected);
        expect(setting.currentSettings().remoteConfigurations).toEqual(current.remoteConfigurations);
    });

    it("remaps both selected IDs when a legacy QR contains a distinct Object Storage and P2P connection", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const existing = {
            "legacy-s3": {
                id: "legacy-s3",
                name: "Original Object Storage",
                uri: "sls+s3://key:secret@previous.example/?bucket=original&region=auto",
                isEncrypted: false,
            },
            "legacy-p2p": {
                id: "legacy-p2p",
                name: "Original P2P",
                uri: "sls+p2p://:secret@previous-room",
                isEncrypted: false,
            },
        };
        Object.assign(setting.settings, {
            remoteConfigurations: existing,
            activeConfigurationId: "legacy-s3",
            P2P_ActiveRemoteConfigurationId: "legacy-p2p",
            isConfigured: true,
        });
        vi.mocked(decodeQRCodeSettingsInput).mockReturnValue({
            remoteType: REMOTE_MINIO,
            endpoint: "https://incoming.example",
            accessKey: "key",
            secretKey: "secret",
            bucket: "new-vault",
            P2P_roomID: "incoming-room",
            P2P_passphrase: "passphrase",
        });
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("compatible-existing-user");

        await expect(manager.decodeQR("qr-data")).resolves.toBe(true);

        const current = setting.currentSettings();
        expect(current.remoteConfigurations).toMatchObject(existing);
        expect(Object.keys(current.remoteConfigurations)).toHaveLength(4);
        expect(current.remoteConfigurations[current.activeConfigurationId]?.uri).toContain("incoming.example");
        expect(current.remoteConfigurations[current.P2P_ActiveRemoteConfigurationId]?.uri).toContain("incoming-room");
        expect(current.endpoint).toBe("https://incoming.example");
        expect(current.P2P_roomID).toBe("incoming-room");
    });

    it("compatibility: treats omitted identity fields in a Setup URI as legacy defaults", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const savedKey = "12".repeat(32);
        setting.settings = {
            ...createLegacyRemoteSetting(),
            isConfigured: true,
            pathNormalizationVersion: 1,
            idDerivationVersion: 1,
            idDerivationKey: savedKey,
            acceptUnencryptedContent: true,
        } as ObsidianLiveSyncSettings;
        const imported = {
            ...createLegacyRemoteSetting(),
            isConfigured: true,
        } as Partial<ObsidianLiveSyncSettings>;
        delete imported.pathNormalizationVersion;
        delete imported.idDerivationVersion;
        delete imported.idDerivationKey;
        vi.spyOn(setting, "adjustSettings").mockImplementation((settings) => Promise.resolve(settings));
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce(imported).mockResolvedValueOnce("cancelled");

        await manager.onUseSetupURI(UserMode.Unknown, "mock-config://legacy-settings");

        const mergedSettings = vi.mocked(setting.adjustSettings).mock.calls[0][0];
        expect(mergedSettings.pathNormalizationVersion).toBe(0);
        expect(mergedSettings.idDerivationVersion).toBe(0);
        expect(mergedSettings.idDerivationKey).toBe("");
        expect((mergedSettings as any).acceptUnencryptedContent).toBe(false);
        expect(setting.currentSettings().idDerivationKey).toBe(savedKey);
    });

    it("does not inherit the missing half of a partially present Setup URI ID configuration", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const savedKey = "34".repeat(32);
        setting.settings = {
            ...createLegacyRemoteSetting(),
            isConfigured: true,
            idDerivationVersion: 1,
            idDerivationKey: savedKey,
            acceptUnencryptedContent: true,
        } as ObsidianLiveSyncSettings;
        const imported = {
            ...createLegacyRemoteSetting(),
            isConfigured: true,
            idDerivationVersion: 1,
        } as Partial<ObsidianLiveSyncSettings>;
        delete imported.idDerivationKey;
        vi.spyOn(setting, "adjustSettings").mockImplementation((settings) => Promise.resolve(settings));
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce(imported).mockResolvedValueOnce("cancelled");

        await manager.onUseSetupURI(UserMode.Unknown, "mock-config://partial-settings");

        const mergedSettings = vi.mocked(setting.adjustSettings).mock.calls[0][0];
        expect(mergedSettings.idDerivationVersion).toBe(1);
        expect(mergedSettings.idDerivationKey).toBe("");
        expect(setting.currentSettings().idDerivationKey).toBe(savedKey);
    });

    it("compatibility: normalises imported flat remote settings from QR data before applying", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        vi.mocked(decodeQRCodeSettingsInput).mockReturnValue(createLegacyRemoteSetting());
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("compatible-existing-user");

        const result = await manager.decodeQR("qr-data");

        expect(result).toBe(true);
        expect(decodeQRCodeSettingsInput).toHaveBeenCalledWith("qr-data");
        expect(setting.currentSettings().remoteConfigurations["legacy-couchdb"]?.uri).toContain(
            "sls+http://user:password@localhost:5984"
        );
        expect(setting.currentSettings().activeConfigurationId).toBe("legacy-couchdb");
    });

    it("compatibility: applies legacy defaults when QR data omits ID derivation fields", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const savedKey = "56".repeat(32);
        setting.settings = {
            ...createLegacyRemoteSetting(),
            isConfigured: true,
            idDerivationVersion: 1,
            idDerivationKey: savedKey,
        };
        const imported = { ...createLegacyRemoteSetting(), isConfigured: true } as Partial<ObsidianLiveSyncSettings>;
        delete imported.idDerivationVersion;
        delete imported.idDerivationKey;
        vi.mocked(decodeQRCodeSettingsInput).mockReturnValue(imported as ObsidianLiveSyncSettings);
        vi.spyOn(setting, "adjustSettings").mockImplementation((settings) => Promise.resolve(settings));
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("cancelled");

        await manager.decodeQR("qr-data");

        const mergedSettings = vi.mocked(setting.adjustSettings).mock.calls[0][0];
        expect(mergedSettings.idDerivationVersion).toBe(0);
        expect(mergedSettings.idDerivationKey).toBe("");
        expect((mergedSettings as any).acceptUnencryptedContent).toBe(false);
        expect(setting.currentSettings().idDerivationKey).toBe(savedKey);
    });

    it("normalises a malformed plaintext receipt value in a Setup URI to false", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = Object.assign(createLegacyRemoteSetting(), { acceptUnencryptedContent: true });
        const imported = Object.assign(createLegacyRemoteSetting(), { acceptUnencryptedContent: "true" });
        vi.spyOn(setting, "adjustSettings").mockImplementation((settings) => Promise.resolve(settings));
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce(imported).mockResolvedValueOnce("cancelled");

        await manager.onUseSetupURI(UserMode.Unknown, "mock-config://invalid-plaintext-policy");

        expect((vi.mocked(setting.adjustSettings).mock.calls[0]![0] as any).acceptUnencryptedContent).toBe(false);
    });

    it.each(["setup-uri", "qr"] as const)("preserves an explicit plaintext receipt choice from %s", async (source) => {
        const { manager, setting, dialogManager } = createSetupManager();
        const imported = Object.assign(createLegacyRemoteSetting(), { acceptUnencryptedContent: true });
        vi.spyOn(setting, "adjustSettings").mockImplementation((settings) => Promise.resolve(settings));
        if (source === "setup-uri") {
            dialogManager.openWithExplicitCancel.mockResolvedValueOnce(imported).mockResolvedValueOnce("cancelled");
            await manager.onUseSetupURI(UserMode.Unknown, "mock-config://enabled-plaintext-policy");
        } else {
            vi.mocked(decodeQRCodeSettingsInput).mockReturnValue(imported);
            dialogManager.openWithExplicitCancel.mockResolvedValueOnce("cancelled");
            await manager.decodeQR("qr-data");
        }

        expect((vi.mocked(setting.adjustSettings).mock.calls[0]![0] as any).acceptUnencryptedContent).toBe(true);
    });

    it("warns in the existing application confirmation when an import enables plaintext receipt", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = Object.assign(setting.currentSettings(), {
            encrypt: true,
            acceptUnencryptedContent: false,
        });
        const imported = { ...setting.currentSettings(), acceptUnencryptedContent: true };
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("cancelled");

        await expect(manager.onConfirmApplySettingsFromWizard(imported, UserMode.ExistingUser)).resolves.toBe(false);

        expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ enableUnencryptedContent: true })
        );
    });

    it("applies a preference-only import to an existing vault without Fetch or Rebuild", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = Object.assign(setting.currentSettings(), {
            isConfigured: true,
            encrypt: true,
            acceptUnencryptedContent: false,
        });
        const imported = { ...setting.currentSettings(), acceptUnencryptedContent: true };
        dialogManager.openWithExplicitCancel.mockImplementationOnce(async (dialog) => {
            expect(dialog).toBe(OutroAskUserMode);
            return "compatible-existing-user";
        });

        await expect(manager.onConfirmApplySettingsFromWizard(imported, UserMode.Unknown)).resolves.toBe(true);

        expect((setting.currentSettings() as any).acceptUnencryptedContent).toBe(true);
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
    });

    it("passes the warning through the mode choice before a compatible or new-user application", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = Object.assign(setting.currentSettings(), {
            encrypt: true,
            acceptUnencryptedContent: false,
        });
        const imported = {
            ...setting.currentSettings(),
            couchDB_DBNAME: "imported-vault",
            acceptUnencryptedContent: true,
        };
        dialogManager.openWithExplicitCancel.mockImplementation(async (dialog) => {
            if (dialog === OutroAskUserMode) return "new-user";
            if (dialog === OutroNewUser) return "cancelled";
            throw new Error("Unexpected setup dialogue");
        });

        await expect(manager.onConfirmApplySettingsFromWizard(imported, UserMode.Unknown)).resolves.toBe(false);

        expect(dialogManager.openWithExplicitCancel.mock.calls.map(([dialog]) => dialog)).toEqual([
            OutroAskUserMode,
            OutroNewUser,
        ]);
        expect(dialogManager.openWithExplicitCancel).toHaveBeenNthCalledWith(
            1,
            OutroAskUserMode,
            expect.objectContaining({ enableUnencryptedContent: true })
        );
        expect(dialogManager.openWithExplicitCancel).toHaveBeenNthCalledWith(
            2,
            OutroNewUser,
            expect.objectContaining({ enableUnencryptedContent: true })
        );
    });

    it("rejects invalid QR settings before applying them", async () => {
        const { manager, setting } = createSetupManager();
        vi.mocked(decodeQRCodeSettingsInput).mockImplementationOnce(() => {
            throw new Error("Invalid ID derivation key");
        });
        const applyExternalSettings = vi.spyOn(setting, "applyExternalSettings");

        await expect(manager.decodeQR("invalid-qr")).resolves.toBe(false);
        expect(applyExternalSettings).not.toHaveBeenCalled();
    });

    it("requires the normal Fetch choice when ID derivation changes with the Metadata preference", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const currentSettings: ObsidianLiveSyncSettings = {
            ...createLegacyRemoteSetting(),
            isConfigured: true,
            encrypt: true,
            passphrase: "e2ee-passphrase",
            usePathObfuscation: true,
            encryptInternalMetadata: false,
            idDerivationVersion: 0,
            idDerivationKey: "",
        };
        const nextIdKey = "78".repeat(32);
        setting.settings = currentSettings;
        const applyPartial = vi.spyOn(setting, "applyPartial");
        core.confirm.askSelectStringDialogue = vi.fn(() =>
            Promise.resolve("Enable without rebuilding — update every other device first")
        );
        core.confirm.confirmWithMessage.mockResolvedValueOnce("Restart and Fetch Data");
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                ...currentSettings,
                encryptInternalMetadata: true,
                idDerivationVersion: 1,
                idDerivationKey: nextIdKey,
            })
            .mockResolvedValueOnce("existing-user")
            .mockResolvedValueOnce("apply");

        await manager.onlyE2EEConfiguration(UserMode.Update, currentSettings);

        expect(applyPartial).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleFetch).toHaveBeenCalledWith(expect.any(Function));
        expect(setting.currentSettings().idDerivationVersion).toBe(1);
        expect(setting.currentSettings().idDerivationKey).toBe(nextIdKey);
    });

    it("reserves Rebuild before saving a new-user configuration", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = { ...setting.currentSettings(), isConfigured: false };
        const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
        dialogManager.openWithExplicitCancel.mockImplementationOnce(async (dialog) => {
            expect(dialog).toBe(OutroNewUser);
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            return "apply";
        });

        await manager.onConfirmApplySettingsFromWizard(
            { ...createLegacyRemoteSetting(), isConfigured: true },
            UserMode.NewUser
        );

        expect(core.rebuilder.scheduleRebuild).toHaveBeenCalledWith(expect.any(Function));
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleRebuild.mock.invocationCallOrder[0]).toBeLessThan(
            saveAcceptedSetupSettings.mock.invocationCallOrder[0]
        );
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
        expect(setting.currentSettings().isConfigured).toBe(true);
    });

    it("identifies P2P when opening the new-user initialisation confirmation", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = { ...setting.currentSettings(), isConfigured: false };
        dialogManager.openWithExplicitCancel.mockImplementationOnce(async (dialog) => {
            expect(dialog).toBe(OutroNewUser);
            return "apply";
        });
        const p2pProfileId = "p2p-profile";

        await manager.onConfirmApplySettingsFromWizard(
            {
                ...setting.currentSettings(),
                isConfigured: true,
                // Imported profile settings can still carry the previous compatibility field
                // until the selected profile is projected by the setting lifecycle.
                remoteType: REMOTE_COUCHDB,
                activeConfigurationId: p2pProfileId,
                remoteConfigurations: {
                    [p2pProfileId]: {
                        id: p2pProfileId,
                        name: "P2P room",
                        uri: "sls+p2p://:secret@team-room?relays=wss%3A%2F%2Frelay.example",
                        isEncrypted: false,
                    },
                },
            },
            UserMode.NewUser
        );

        expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledWith(OutroNewUser, {
            isP2P: true,
            enableUnencryptedContent: false,
        });
    });

    it.each([
        {
            name: "CouchDB",
            remoteType: REMOTE_COUCHDB,
            restart: "Restart and Fetch Data",
            settingsPage: "Sync Settings",
        },
        {
            name: "Object Storage",
            remoteType: REMOTE_MINIO,
            restart: "Restart and Fetch Data",
            settingsPage: "Sync Settings",
        },
        {
            name: "P2P",
            remoteType: REMOTE_P2P,
            restart: "Restart and Select Source Device",
            settingsPage: "P2P Status",
        },
    ])(
        "waits for the restart confirmation before reserving Fetch for $name",
        async ({ remoteType, restart, settingsPage }) => {
            const { manager, setting, dialogManager, core } = createSetupManager();
            const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
            dialogManager.openWithExplicitCancel.mockImplementationOnce(async (dialog) => {
                expect(dialog).toBe(OutroExistingUser);
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "apply";
            });
            core.confirm.confirmWithMessage.mockImplementationOnce(async () => {
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return restart;
            });
            core.rebuilder.scheduleFetch.mockImplementationOnce(async (prepareBeforeRestart?: () => Promise<void>) => {
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                await prepareBeforeRestart?.();
                return true;
            });

            await manager.onConfirmApplySettingsFromWizard(
                { ...createLegacyRemoteSetting(), isConfigured: true, remoteType },
                UserMode.ExistingUser,
                true
            );

            expect(core.confirm.confirmWithMessage).toHaveBeenCalledExactlyOnceWith(
                "Before restarting",
                expect.stringContaining(settingsPage),
                [restart, "Cancel"],
                restart
            );
            expect(core.rebuilder.scheduleFetch).toHaveBeenCalledOnce();
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(core.rebuilder.scheduleFetch.mock.invocationCallOrder[0]).toBeLessThan(
                saveAcceptedSetupSettings.mock.invocationCallOrder[0]
            );
            expect(saveAcceptedSetupSettings).toHaveBeenCalledOnce();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
        }
    );

    it.each(["Cancel", false])(
        "leaves settings and Fetch alone when the restart dialogue returns %s",
        async (action) => {
            const { manager, setting, dialogManager, core } = createSetupManager();
            setting.settings = { ...setting.currentSettings(), isConfigured: true, syncInternalFiles: true };
            const before = structuredClone(setting.currentSettings());
            const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
            dialogManager.openWithExplicitCancel.mockImplementationOnce(async (dialog) => {
                expect(dialog).toBe(OutroExistingUser);
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "apply";
            });
            core.confirm.confirmWithMessage.mockResolvedValueOnce(action);

            await expect(
                manager.onConfirmApplySettingsFromWizard(
                    { ...createLegacyRemoteSetting(), isConfigured: true, syncInternalFiles: true },
                    UserMode.ExistingUser,
                    true
                )
            ).resolves.toBe(false);

            expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledOnce();
            expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledWith(
                OutroExistingUser,
                expect.objectContaining({ isP2P: false })
            );
            expect(core.confirm.confirmWithMessage).toHaveBeenCalledOnce();
            expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            expect(setting.currentSettings()).toEqual(before);
        }
    );

    it("does not add a migrated remote profile to the current settings when cancelling a legacy Setup URI", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = { ...setting.currentSettings(), syncInternalFiles: true };
        const before = structuredClone(setting.currentSettings());
        const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
        const imported = {
            isConfigured: true,
            remoteType: REMOTE_COUCHDB,
            couchDB_URI: "http://localhost:5984",
            syncInternalFiles: true,
        };
        dialogManager.openWithExplicitCancel.mockImplementation(async (dialog) => {
            if (dialog === UseSetupURI) return imported;
            if (dialog === OutroAskUserMode) {
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "existing-user";
            }
            if (dialog === OutroExistingUser) {
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "apply";
            }
            throw new Error("Unexpected setup dialogue");
        });
        core.confirm.confirmWithMessage.mockImplementationOnce(async () => {
            expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
            expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            return "Cancel";
        });

        await expect(manager.onUseSetupURI(UserMode.Unknown, "mock-config://settings")).resolves.toBe(false);

        expect(dialogManager.openWithExplicitCancel.mock.calls.map(([dialog]) => dialog)).toEqual([
            UseSetupURI,
            OutroAskUserMode,
            OutroExistingUser,
        ]);
        expect(setting.currentSettings()).toEqual(before);
        expect(setting.saveSettingData).not.toHaveBeenCalled();
        expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(setupNotices(core.services.API.addLog.mock.calls)).not.toContain(restoredNotice);
    });

    it.each([
        { source: "setup-uri", sentConfigured: undefined },
        { source: "setup-uri", sentConfigured: true },
        { source: "qr", sentConfigured: false },
        { source: "qr", sentConfigured: true },
    ] as const)(
        "restores settings from $source without reserving initialisation (sender isConfigured: $sentConfigured)",
        async ({ source, sentConfigured }) => {
            const { manager, setting, dialogManager, core } = createSetupManager();
            setting.settings = { ...setting.currentSettings(), isConfigured: false };
            const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
            const onSaved = vi.fn(() => Promise.resolve(true));
            setting.onSettingSaved.addHandler(onSaved);
            const imported = { ...createLegacyRemoteSetting(), isConfigured: sentConfigured };
            if (source === "qr") {
                vi.mocked(decodeQRCodeSettingsInput).mockReturnValue(imported);
            }
            dialogManager.openWithExplicitCancel.mockImplementation(async (dialog) => {
                if (source === "setup-uri" && dialog === UseSetupURI) return imported;
                if (dialog === OutroAskUserMode) {
                    expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                    expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
                    expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                    expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                    return "compatible-existing-user";
                }
                throw new Error("Unexpected setup dialogue");
            });

            const result = await (source === "setup-uri"
                ? manager.onUseSetupURI(UserMode.Unknown)
                : manager.decodeQR("qr-data"));

            expect(result).toBe(true);
            expect(dialogManager.openWithExplicitCancel.mock.calls.map(([dialog]) => dialog)).toEqual(
                source === "setup-uri" ? [UseSetupURI, OutroAskUserMode] : [OutroAskUserMode]
            );
            expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(saveAcceptedSetupSettings).toHaveBeenCalledOnce();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            expect(setupNotices(core.services.API.addLog.mock.calls)).toEqual([restoredNotice]);
            expect(setting.currentSettings().isConfigured).toBe(true);
            expect(setting.currentSettings().couchDB_DBNAME).toBe("vault");
            expect(onSaved).not.toHaveBeenCalled();
            await setting.loadSettings();
            expect(setting.currentSettings().isConfigured).toBe(true);
            expect(setting.currentSettings().couchDB_DBNAME).toBe("vault");
        }
    );

    it.each([true, false])("reports a restore before listing disabled settings (configured: %s)", async (isConfigured) => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        Object.assign(setting.settings, {
            isConfigured,
            syncInternalFiles: true,
            usePluginSync: true,
            writeCredentialsForSettingSync: true,
        });
        // Only the connection is supplied. The safety policy turns off all three local settings.
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({ couchDB_URI: "http://localhost:5984", couchDB_USER: "user", couchDB_PASSWORD: "secret" })
            .mockResolvedValueOnce("compatible-existing-user");

        await expect(manager.onUseSetupURI(UserMode.Unknown)).resolves.toBe(true);

        expect(setupNotices(core.services.API.addLog.mock.calls)).toEqual([
            restoredNotice,
            "Setup turned off the following settings\n• Hidden file synchronization\n• Enable customization sync\n• Write credentials in the file",
        ]);
    });

    it("does not announce a failed restore", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings.isConfigured = false;
        vi.spyOn(setting, "saveAcceptedSetupSettings").mockRejectedValueOnce(new Error("save failed"));
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce(createLegacyRemoteSetting())
            .mockResolvedValueOnce("compatible-existing-user");

        await expect(manager.onUseSetupURI(UserMode.Unknown)).rejects.toThrow("save failed");
        expect(setupNotices(core.services.API.addLog.mock.calls)).not.toContain(restoredNotice);
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
    });

    it("can restore an unconfigured Vault which already contains the imported connection", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const profile = {
            id: "same",
            name: "Current CouchDB",
            uri: "sls+http://user:password@localhost:5984/?db=vault",
            isEncrypted: false,
        };
        setting.settings = {
            ...createLegacyRemoteSetting(),
            remoteConfigurations: { same: profile },
            activeConfigurationId: "same",
            isConfigured: false,
        };
        const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
        const imported = { remoteConfigurations: { same: profile }, activeConfigurationId: "same" };
        dialogManager.openWithExplicitCancel.mockImplementation(async (dialog) => {
            if (dialog === UseSetupURI) return imported;
            if (dialog === OutroAskUserMode) {
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "compatible-existing-user";
            }
            throw new Error("Unexpected setup dialogue");
        });

        await expect(manager.onUseSetupURI(UserMode.Unknown)).resolves.toBe(true);

        expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledTimes(2);
        expect(dialogManager.openWithExplicitCancel.mock.calls.map(([dialog]) => dialog)).toEqual([
            UseSetupURI,
            OutroAskUserMode,
        ]);
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
        expect(saveAcceptedSetupSettings).toHaveBeenCalledOnce();
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
        expect(setting.currentSettings()).toMatchObject({ activeConfigurationId: "same", isConfigured: true });
    });

    it("reserves Fetch and completes setup when choosing to join after importing a Setup URI", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = { ...setting.currentSettings(), isConfigured: false };
        const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
        const imported = { ...createLegacyRemoteSetting(), isConfigured: false };
        dialogManager.openWithExplicitCancel.mockImplementation(async (dialog) => {
            if (dialog === UseSetupURI) return imported;
            if (dialog === OutroAskUserMode) {
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "existing-user";
            }
            if (dialog === OutroExistingUser) {
                expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "apply";
            }
            throw new Error("Unexpected setup dialogue");
        });
        core.confirm.confirmWithMessage.mockImplementationOnce(async () => {
            expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
            expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            return "Restart and Fetch Data";
        });
        core.rebuilder.scheduleFetch.mockImplementationOnce(async (prepareBeforeRestart?: () => Promise<void>) => {
            expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            await prepareBeforeRestart?.();
            return true;
        });

        await manager.onUseSetupURI(UserMode.Unknown);

        expect(dialogManager.openWithExplicitCancel.mock.calls.map(([dialog]) => dialog)).toEqual([
            UseSetupURI,
            OutroAskUserMode,
            OutroExistingUser,
        ]);
        expect(core.confirm.confirmWithMessage).toHaveBeenCalledOnce();
        expect(core.rebuilder.scheduleFetch).toHaveBeenCalledWith(expect.any(Function));
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleFetch.mock.invocationCallOrder[0]).toBeLessThan(
            saveAcceptedSetupSettings.mock.invocationCallOrder[0]
        );
        expect(saveAcceptedSetupSettings).toHaveBeenCalledOnce();
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
        expect(setting.currentSettings().isConfigured).toBe(true);
    });

    it("reports a safety-disabled setting only after its accepted settings have been saved", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            isConfigured: false,
            syncInternalFiles: true,
        };
        const imported = { ...createLegacyRemoteSetting(), isConfigured: true, syncInternalFiles: true };
        const saveSettings = setting.saveAcceptedSetupSettings.bind(setting);
        let releaseSave!: () => void;
        let markSaveStarted!: () => void;
        const saveGate = new Promise<void>((resolve) => {
            releaseSave = resolve;
        });
        const saveStarted = new Promise<void>((resolve) => {
            markSaveStarted = resolve;
        });
        const saveAcceptedSetupSettings = vi
            .spyOn(setting, "saveAcceptedSetupSettings")
            .mockImplementation(async (settings) => {
                markSaveStarted();
                await saveGate;
                await saveSettings(settings);
            });
        dialogManager.openWithExplicitCancel.mockImplementation(async (dialog) => {
            if (dialog === UseSetupURI) return imported;
            if (dialog === OutroAskUserMode) {
                expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "new-user";
            }
            if (dialog === OutroNewUser) {
                expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
                expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
                expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
                return "apply";
            }
            throw new Error("Unexpected setup dialogue");
        });

        const applying = manager.onUseSetupURI(UserMode.Unknown);
        await saveStarted;

        expect(dialogManager.openWithExplicitCancel.mock.calls.map(([dialog]) => dialog)).toEqual([
            UseSetupURI,
            OutroAskUserMode,
            OutroNewUser,
        ]);
        expect(core.rebuilder.scheduleRebuild).toHaveBeenCalledOnce();
        expect(saveAcceptedSetupSettings).toHaveBeenCalledOnce();
        expect(setting.currentSettings().syncInternalFiles).toBe(true);
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);

        releaseSave();
        await applying;

        expect(setting.currentSettings().syncInternalFiles).toBe(false);
        const [report] = getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls);
        expect(report?.[0]).toBe("Setup turned off the following settings\n• Hidden file synchronization");
        expect(setupNotices(core.services.API.addLog.mock.calls)).not.toContain(restoredNotice);
        const reportCallIndex = core.services.API.addLog.mock.calls.findIndex(
            (call: unknown[]) => typeof call[0] === "string" && call[0].startsWith("Setup turned off ")
        );
        expect(reportCallIndex).toBeGreaterThanOrEqual(0);
        expect(saveAcceptedSetupSettings.mock.invocationCallOrder[0]).toBeLessThan(
            core.services.API.addLog.mock.invocationCallOrder[reportCallIndex]!
        );
    });

    it("does not report a safety-disabled setting when saving accepted setup settings fails", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            isConfigured: false,
            syncInternalFiles: true,
        };
        const failure = new Error("save failed");
        const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings").mockRejectedValueOnce(failure);
        dialogManager.openWithExplicitCancel.mockImplementationOnce(async (dialog) => {
            expect(dialog).toBe(OutroNewUser);
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            return "apply";
        });

        await expect(
            manager.onConfirmApplySettingsFromWizard(
                { ...createLegacyRemoteSetting(), isConfigured: true, syncInternalFiles: true },
                UserMode.NewUser
            )
        ).rejects.toBe(failure);

        expect(dialogManager.openWithExplicitCancel.mock.calls.map(([dialog]) => dialog)).toEqual([OutroNewUser]);
        expect(core.rebuilder.scheduleRebuild).toHaveBeenCalledOnce();
        expect(saveAcceptedSetupSettings).toHaveBeenCalledOnce();
        expect(setting.currentSettings().syncInternalFiles).toBe(true);
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
    });

    it("removes permission to write credentials to settings Markdown when importing an unselected profile", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const config = {
            writeCredentialsForSettingSync: true,
            configPassphraseStore: "LOCALSTORAGE",
            P2P_DevicePeerName: "Receiver only",
        } as const;
        Object.assign(setting.settings, config);
        await setting.deviceValues.setValue("ls-setting-passphrase", "receiver-configuration-passphrase");
        const inactive = {
            id: "inactive",
            name: "Archive",
            uri: "sls+https://user:secret@couch.example/?db=archive",
            isEncrypted: false,
        };
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                remoteConfigurations: { inactive },
                configPassphraseStore: "",
                P2P_DevicePeerName: "Sender only",
            })
            .mockResolvedValueOnce("compatible-existing-user");

        await manager.onUseSetupURI(UserMode.Unknown);

        expect(setting.currentSettings()).toMatchObject({
            ...config,
            writeCredentialsForSettingSync: false,
            remoteConfigurations: { inactive },
        });
        expect(setting.currentSettings().activeConfigurationId).toBe("");
    });

    it("keeps credentials permission when the same Setup URI supplies no change", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const current = setting.currentSettings();
        current.writeCredentialsForSettingSync = true;
        const inactive = {
            id: "inactive",
            name: "Archive",
            uri: "sls+https://user:secret@couch.example/?db=archive",
            isEncrypted: false,
        };
        current.remoteConfigurations.inactive = inactive;
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce({ remoteConfigurations: { inactive } });

        await expect(manager.onUseSetupURI(UserMode.Unknown)).resolves.toBe(true);

        expect(setting.currentSettings().writeCredentialsForSettingSync).toBe(true);
        expect(setupNotices(core.services.API.addLog.mock.calls)).not.toContain(restoredNotice);
        expect(setting.saveSettingData).not.toHaveBeenCalled();
        expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledOnce();
    });

    it("supplies an empty E2EE passphrase for a compatible legacy Setup URI that omits it", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        Object.assign(setting.settings, { isConfigured: true, encrypt: true, passphrase: "receiver-passphrase" });
        const imported = {
            ...createLegacyRemoteSetting(),
            encrypt: true,
            permitEmptyPassphrase: true,
        } as Partial<ObsidianLiveSyncSettings>;
        delete imported.passphrase;
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce(imported)
            .mockResolvedValueOnce("compatible-existing-user");

        await manager.onUseSetupURI(UserMode.Unknown);

        expect(setting.currentSettings()).toMatchObject({ encrypt: true, passphrase: "" });
    });

    it("applies compatible settings to an already configured device without scheduling Fetch", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = { ...setting.currentSettings(), isConfigured: true };
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({ ...createLegacyRemoteSetting(), isConfigured: true })
            .mockResolvedValueOnce("compatible-existing-user");

        await manager.onUseSetupURI(UserMode.Unknown, "mock-config://settings");

        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(setting.currentSettings().isConfigured).toBe(true);
    });

    it("does not enable imported settings when the initialisation flag cannot be reserved", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = { ...setting.currentSettings(), isConfigured: false, syncInternalFiles: true };
        const saveAcceptedSetupSettings = vi.spyOn(setting, "saveAcceptedSetupSettings");
        core.rebuilder.scheduleRebuild.mockResolvedValueOnce(false);
        dialogManager.openWithExplicitCancel.mockImplementationOnce(async (dialog) => {
            expect(dialog).toBe(OutroNewUser);
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
            expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
            return "apply";
        });

        await expect(
            manager.onConfirmApplySettingsFromWizard(
                { ...createLegacyRemoteSetting(), isConfigured: true, syncInternalFiles: true },
                UserMode.NewUser
            )
        ).resolves.toBe(false);

        expect(core.rebuilder.scheduleRebuild).toHaveBeenCalledWith(expect.any(Function));
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(saveAcceptedSetupSettings).not.toHaveBeenCalled();
        expect(getSetupDisabledSettingsReports(core.services.API.addLog.mock.calls)).toHaveLength(0);
        expect(setting.currentSettings().isConfigured).toBe(false);
        expect(setting.currentSettings().syncInternalFiles).toBe(true);
    });

    it("reports cancellation separately when applying settings which require initialisation", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const before = structuredClone(setting.currentSettings());
        const applySettings = vi.fn(async () => undefined);
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("cancelled");

        const result = await manager.applySettingsWithInitialisationChoice({ applySettings, isP2P: true });

        expect(result).toEqual({ result: "cancelled" });
        expect(dialogManager.openWithExplicitCancel).toHaveBeenCalledWith(expect.anything(), { isP2P: true });
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
        expect(applySettings).not.toHaveBeenCalled();
        expect(setting.currentSettings()).toEqual(before);
    });

    it("reserves the selected initialisation before applying pending settings", async () => {
        const { manager, dialogManager, core } = createSetupManager();
        const applySettings = vi.fn(async () => undefined);
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("fetch");

        const result = await manager.applySettingsWithInitialisationChoice({ applySettings, isP2P: false });

        expect(result).toEqual({ result: "scheduled", mode: "fetch" });
        expect(core.rebuilder.scheduleFetch).toHaveBeenCalledWith(expect.any(Function));
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleFetch.mock.invocationCallOrder[0]).toBeLessThan(
            applySettings.mock.invocationCallOrder[0]
        );
    });

    it("reserves Rebuild before applying pending settings", async () => {
        const { manager, dialogManager, core } = createSetupManager();
        const applySettings = vi.fn(async () => undefined);
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("rebuild");

        const result = await manager.applySettingsWithInitialisationChoice({ applySettings, isP2P: false });

        expect(result).toEqual({ result: "scheduled", mode: "rebuild" });
        expect(core.rebuilder.scheduleRebuild).toHaveBeenCalledWith(expect.any(Function));
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleRebuild.mock.invocationCallOrder[0]).toBeLessThan(
            applySettings.mock.invocationCallOrder[0]
        );
    });

    it("reports a failed reservation without applying pending settings", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const before = structuredClone(setting.currentSettings());
        const applySettings = vi.fn(async () => undefined);
        core.rebuilder.scheduleRebuild.mockResolvedValueOnce(false);
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("rebuild");

        const result = await manager.applySettingsWithInitialisationChoice({ applySettings, isP2P: false });

        expect(result).toEqual({ result: "failed", mode: "rebuild" });
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(applySettings).not.toHaveBeenCalled();
        expect(setting.currentSettings()).toEqual(before);
    });

    it("does not apply pending settings when the Fetch reservation fails", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const before = structuredClone(setting.currentSettings());
        const applySettings = vi.fn(async () => undefined);
        core.rebuilder.scheduleFetch.mockResolvedValueOnce(false);
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("fetch");

        const result = await manager.applySettingsWithInitialisationChoice({ applySettings, isP2P: false });

        expect(result).toEqual({ result: "failed", mode: "fetch" });
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
        expect(applySettings).not.toHaveBeenCalled();
        expect(setting.currentSettings()).toEqual(before);
    });

    it("does not reserve initialisation when the selected source cannot be validated", async () => {
        const { manager, dialogManager, core } = createSetupManager();
        const applySettings = vi.fn(async () => undefined);
        const validateChoice = vi.fn(async () => false);
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce("fetch");

        const result = await manager.applySettingsWithInitialisationChoice({
            applySettings,
            isP2P: false,
            validateChoice,
        });

        expect(result).toEqual({ result: "failed", mode: "fetch" });
        expect(validateChoice).toHaveBeenCalledWith("fetch");
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        expect(applySettings).not.toHaveBeenCalled();
    });

    it.each([
        { importedSize: 0, expectedSize: 0 },
        { importedSize: undefined, expectedSize: 60 },
    ])(
        "preserves modern Setup URI profiles and adopts the supplied chunk size $importedSize",
        async ({ importedSize, expectedSize }) => {
            const { manager, setting, dialogManager } = createSetupManager();
            setting.settings = {
                ...setting.currentSettings(),
                customChunkSize: 60,
            };
            const imported = {
                ...DEFAULT_SETTINGS,
                remoteConfigurations: {
                    couch: {
                        id: "couch",
                        name: "Office CouchDB",
                        uri: "sls+https://alice:secret@couch.example/?db=notes",
                        isEncrypted: false,
                    },
                    archive: {
                        id: "archive",
                        name: "Archive bucket",
                        uri: "sls+s3://key:secret@storage.example/?endpoint=https%3A%2F%2Fstorage.example&bucket=archive&region=auto",
                        isEncrypted: false,
                    },
                },
                activeConfigurationId: "archive",
            } as ObsidianLiveSyncSettings;
            if (importedSize === undefined) delete (imported as Partial<ObsidianLiveSyncSettings>).customChunkSize;
            else imported.customChunkSize = importedSize;
            dialogManager.openWithExplicitCancel
                .mockResolvedValueOnce(imported)
                .mockResolvedValueOnce("compatible-existing-user");

            await manager.onUseSetupURI(UserMode.Unknown, "mock-config://modern-settings");

            const current = setting.currentSettings();
            expect(current.customChunkSize).toBe(expectedSize);
            expect(current.remoteConfigurations).toEqual(imported.remoteConfigurations);
            expect(current.activeConfigurationId).toBe("archive");
            expect(Object.keys(current.remoteConfigurations).some((id) => id.startsWith("legacy-"))).toBe(false);
        }
    );

    it("adds and activates a manually configured CouchDB without replacing existing profiles", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            customChunkSize: 60,
            isConfigured: true,
            remoteConfigurations: {
                existing: {
                    id: "existing",
                    name: "Existing remote",
                    uri: "sls+http://old:secret@old.example/?db=old",
                    isEncrypted: false,
                },
            },
            activeConfigurationId: "existing",
        };
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                couchDB_URI: "https://couch.example",
                couchDB_USER: "alice",
                couchDB_PASSWORD: "secret",
                couchDB_DBNAME: "notes",
                couchDB_CustomHeaders: "",
                useJWT: false,
                jwtAlgorithm: "",
                jwtKey: "",
                jwtKid: "",
                jwtSub: "",
                jwtExpDuration: 5,
                useRequestAPI: false,
            })
            .mockResolvedValueOnce("apply");
        core.confirm.confirmWithMessage.mockResolvedValueOnce("Restart and Fetch Data");

        await manager.onCouchDBManualSetup(UserMode.ExistingUser, setting.currentSettings());

        const current = setting.currentSettings();
        expect(current.customChunkSize).toBe(60);
        expect(current.remoteConfigurations.existing).toBeDefined();
        expect(Object.keys(current.remoteConfigurations)).toHaveLength(2);
        expect(current.activeConfigurationId).not.toBe("existing");
        const activeProfile = current.remoteConfigurations[current.activeConfigurationId];
        expect(activeProfile?.name).toBe("CouchDB couch.example");
        expect(activeProfile?.uri).toContain("sls+https://alice:secret@couch.example");
    });

    it.each([
        [UserMode.NewUser, "create-or-connect"],
        [UserMode.ExistingUser, "connect-existing"],
        [UserMode.Update, "settings"],
    ] as const)(
        "passes the %s CouchDB database policy to the manual setup dialogue",
        async (userMode, expectedMode) => {
            const { manager, setting, dialogManager } = createSetupManager();
            const couchConf = {
                couchDB_URI: "https://couch.example",
                couchDB_USER: "alice",
                couchDB_PASSWORD: "secret",
                couchDB_DBNAME: "notes",
                couchDB_CustomHeaders: "",
                useJWT: false,
                jwtAlgorithm: "",
                jwtKey: "",
                jwtKid: "",
                jwtSub: "",
                jwtExpDuration: 5,
                useRequestAPI: false,
            };
            dialogManager.openWithExplicitCancel.mockResolvedValueOnce(couchConf).mockResolvedValueOnce("cancelled");

            await manager.onCouchDBManualSetup(userMode, setting.currentSettings());

            expect(dialogManager.openWithExplicitCancel).toHaveBeenNthCalledWith(1, expect.anything(), {
                settings: setting.currentSettings(),
                mode: expectedMode,
            });
        }
    );

    it("adds and activates a manually configured Object Storage profile without replacing existing profiles", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            isConfigured: true,
            remoteConfigurations: {
                existing: {
                    id: "existing",
                    name: "Existing remote",
                    uri: "sls+http://old:secret@old.example/?db=old",
                    isEncrypted: false,
                },
            },
            activeConfigurationId: "existing",
        };
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                endpoint: "https://storage.example",
                accessKey: "key",
                secretKey: "secret",
                bucket: "notes",
                region: "auto",
                bucketPrefix: "",
                useCustomRequestHandler: false,
                bucketCustomHeaders: "",
                forcePathStyle: true,
            })
            .mockResolvedValueOnce("apply");
        core.confirm.confirmWithMessage.mockResolvedValueOnce("Restart and Fetch Data");

        await manager.onBucketManualSetup(UserMode.ExistingUser, setting.currentSettings());

        const current = setting.currentSettings();
        expect(current.remoteConfigurations.existing).toBeDefined();
        expect(Object.keys(current.remoteConfigurations)).toHaveLength(2);
        expect(current.activeConfigurationId).not.toBe("existing");
        const activeProfile = current.remoteConfigurations[current.activeConfigurationId];
        expect(activeProfile?.name).toBe("S3 notes");
        expect(activeProfile?.uri).toContain("sls+s3://key:secret@storage.example");
    });

    it("creates and selects a P2P profile during fresh manual onboarding", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            isConfigured: false,
            remoteConfigurations: {},
            activeConfigurationId: "",
            P2P_ActiveRemoteConfigurationId: "",
        };
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                P2P_Enabled: true,
                P2P_roomID: "team-room",
                P2P_passphrase: "secret",
                P2P_DevicePeerName: "This Vault",
                P2P_relays: "wss://relay.example",
                P2P_AppID: "self-hosted-livesync",
                P2P_AutoStart: true,
                P2P_AutoBroadcast: false,
                P2P_turnServers: "",
                P2P_turnUsername: "",
                P2P_turnCredential: "",
            })
            .mockResolvedValueOnce("apply");

        await manager.onP2PManualSetup(UserMode.NewUser, setting.currentSettings());

        const current = setting.currentSettings();
        expect(current.customChunkSize).toBe(0);
        expect(current.P2P_DevicePeerName).toBe("This Vault");
        expect(Object.keys(current.remoteConfigurations)).toHaveLength(1);
        expect(current.activeConfigurationId).not.toBe("");
        expect(current.P2P_ActiveRemoteConfigurationId).toBe(current.activeConfigurationId);
        const activeProfile = current.remoteConfigurations[current.activeConfigurationId];
        expect(activeProfile?.name).toBe("P2P team-room");
        expect(activeProfile?.uri).toContain("sls+p2p://");
    });

    it("selects a configured P2P profile without replacing the active main remote", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            isConfigured: true,
            remoteConfigurations: {
                main: {
                    id: "main",
                    name: "Main CouchDB",
                    uri: "sls+http://old:secret@old.example/?db=old",
                    isEncrypted: false,
                },
            },
            activeConfigurationId: "main",
            P2P_ActiveRemoteConfigurationId: "",
        };
        dialogManager.openWithExplicitCancel.mockResolvedValueOnce({
            P2P_Enabled: true,
            P2P_roomID: "team-room",
            P2P_passphrase: "secret",
            P2P_relays: "wss://relay.example",
            P2P_AppID: "self-hosted-livesync",
            P2P_AutoStart: true,
            P2P_AutoBroadcast: false,
            P2P_turnServers: "",
            P2P_turnUsername: "",
            P2P_turnCredential: "",
        });

        await manager.onP2PManualSetup(UserMode.Unknown, setting.currentSettings(), false);

        const current = setting.currentSettings();
        expect(Object.keys(current.remoteConfigurations)).toHaveLength(2);
        expect(current.activeConfigurationId).toBe("main");
        expect(current.P2P_ActiveRemoteConfigurationId).not.toBe("");
        expect(current.P2P_ActiveRemoteConfigurationId).not.toBe("main");
        expect(current.remoteConfigurations[current.P2P_ActiveRemoteConfigurationId]?.name).toBe("P2P team-room");
    });

    it("does not register Object Storage when final confirmation is cancelled", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            isConfigured: true,
            remoteConfigurations: {
                existing: {
                    id: "existing",
                    name: "Existing remote",
                    uri: "sls+http://old:secret@old.example/?db=old",
                    isEncrypted: false,
                },
            },
            activeConfigurationId: "existing",
        };
        const before = structuredClone(setting.currentSettings().remoteConfigurations);
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                endpoint: "https://storage.example",
                accessKey: "key",
                secretKey: "secret",
                bucket: "notes",
                region: "auto",
                bucketPrefix: "",
                useCustomRequestHandler: false,
                bucketCustomHeaders: "",
                forcePathStyle: true,
            })
            .mockResolvedValueOnce("cancelled");

        await manager.onBucketManualSetup(UserMode.ExistingUser, setting.currentSettings());

        expect(setting.currentSettings().remoteConfigurations).toEqual(before);
        expect(setting.currentSettings().activeConfigurationId).toBe("existing");
    });

    it("does not mutate an existing P2P profile when final confirmation is cancelled", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        setting.settings = {
            ...setting.currentSettings(),
            isConfigured: true,
            remoteConfigurations: {
                existing: {
                    id: "existing",
                    name: "Existing P2P remote",
                    uri: "sls+p2p://old-room?passphrase=old-secret",
                    isEncrypted: false,
                },
            },
            activeConfigurationId: "existing",
            P2P_ActiveRemoteConfigurationId: "existing",
        };
        const before = structuredClone(setting.currentSettings().remoteConfigurations);
        dialogManager.openWithExplicitCancel
            .mockResolvedValueOnce({
                P2P_Enabled: true,
                P2P_roomID: "new-room",
                P2P_passphrase: "new-secret",
                P2P_relays: "wss://relay.example",
                P2P_AppID: "self-hosted-livesync",
                P2P_AutoStart: true,
                P2P_AutoBroadcast: false,
                P2P_turnServers: "",
                P2P_turnUsername: "",
                P2P_turnCredential: "",
            })
            .mockResolvedValueOnce("cancelled");

        await manager.onP2PManualSetup(UserMode.ExistingUser, setting.currentSettings());

        expect(setting.currentSettings().remoteConfigurations).toEqual(before);
        expect(setting.currentSettings().activeConfigurationId).toBe("existing");
        expect(setting.currentSettings().P2P_ActiveRemoteConfigurationId).toBe("existing");
    });
});

describe("internal Metadata configuration", () => {
    it.each([true, false])(
        "applies the preference only after accepting the no-Rebuild warning (%s)",
        async (accept) => {
            const { manager, setting, dialogManager, core } = createSetupManager();
            const current = { ...setting.settings, encryptInternalMetadata: false, remoteType: REMOTE_COUCHDB };
            dialogManager.openWithExplicitCancel.mockResolvedValue({ ...current, encryptInternalMetadata: true });
            const ask = vi.fn(async (_message: string, choices: string[]) => (accept ? choices[0] : "Cancel"));
            core.confirm = { askSelectStringDialogue: ask };
            const apply = vi.spyOn(setting, "applyPartial").mockResolvedValue(undefined);
            await expect(manager.onlyE2EEConfiguration(UserMode.Update, current)).resolves.toBe(accept);
            expect(ask.mock.calls[0][1][0]).toContain("update every other device first");
            expect(ask.mock.calls[0][0]).toContain("currently running LiveSync");
            expect(apply).toHaveBeenCalledTimes(accept ? 1 : 0);
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        }
    );
});

describe("plaintext receipt configuration", () => {
    it("retains the saved preference when encryption is turned off", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const current = Object.assign(setting.currentSettings(), {
            encrypt: true,
            acceptUnencryptedContent: true,
        });
        dialogManager.openWithExplicitCancel.mockResolvedValue({ ...current, encrypt: false });
        const confirm = vi.spyOn(manager, "onConfirmApplySettingsFromWizard").mockResolvedValue(true);

        await expect(manager.onlyE2EEConfiguration(UserMode.Update, current)).resolves.toBe(true);

        expect(confirm).toHaveBeenCalledWith(
            expect.objectContaining({ encrypt: false, acceptUnencryptedContent: true }),
            UserMode.Update
        );
    });

    it("keeps the normal setup path when the E2EE passphrase changes with plaintext receipt", async () => {
        const { manager, setting, dialogManager } = createSetupManager();
        const current = Object.assign(setting.currentSettings(), {
            encrypt: true,
            passphrase: "old-passphrase",
            acceptUnencryptedContent: false,
        });
        dialogManager.openWithExplicitCancel.mockResolvedValue({
            ...current,
            passphrase: "new-passphrase",
            acceptUnencryptedContent: true,
        });
        const apply = vi.spyOn(setting, "applyPartial");
        const confirm = vi.spyOn(manager, "onConfirmApplySettingsFromWizard").mockResolvedValue(true);

        await expect(manager.onlyE2EEConfiguration(UserMode.Update, current)).resolves.toBe(true);

        expect(apply).not.toHaveBeenCalled();
        expect(confirm).toHaveBeenCalledWith(
            expect.objectContaining({ passphrase: "new-passphrase", acceptUnencryptedContent: true }),
            UserMode.Update
        );
    });

    it("applies a plaintext receipt preference alone without setup initialisation", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const current = Object.assign(setting.currentSettings(), {
            encrypt: true,
            acceptUnencryptedContent: false,
        });
        dialogManager.openWithExplicitCancel.mockResolvedValue({ ...current, acceptUnencryptedContent: true });
        const apply = vi.spyOn(setting, "applyPartial").mockImplementation(async (partial) => {
            Object.assign(setting.settings, partial);
        });
        const confirm = vi.spyOn(manager, "onConfirmApplySettingsFromWizard");

        await expect(manager.onlyE2EEConfiguration(UserMode.Update, current)).resolves.toBe(true);

        expect(apply).toHaveBeenCalledWith(expect.objectContaining({ acceptUnencryptedContent: true }), true);
        expect(confirm).not.toHaveBeenCalled();
        expect((setting.currentSettings() as any).acceptUnencryptedContent).toBe(true);
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
    });

    it("does not show the Metadata Rebuild warning when only plaintext receipt changes", async () => {
        const { manager, setting, dialogManager, core } = createSetupManager();
        const current = Object.assign(setting.currentSettings(), {
            encrypt: true,
            encryptInternalMetadata: true,
            acceptUnencryptedContent: false,
            remoteType: REMOTE_COUCHDB,
        });
        dialogManager.openWithExplicitCancel.mockResolvedValue({ ...current, acceptUnencryptedContent: true });
        const ask = vi.fn(async (_message: string, choices: string[]) => choices[0]);
        core.confirm = { askSelectStringDialogue: ask };
        const apply = vi.spyOn(setting, "applyPartial").mockResolvedValue(undefined);

        await expect(manager.onlyE2EEConfiguration(UserMode.Update, current)).resolves.toBe(true);

        expect(ask).not.toHaveBeenCalled();
        expect(apply).toHaveBeenCalledWith(expect.objectContaining({ acceptUnencryptedContent: true }), true);
        expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
        expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
    });

    it.each([true, false])(
        "retains the internal Metadata warning when both preferences change (accepted: %s)",
        async (accept) => {
            const { manager, setting, dialogManager, core } = createSetupManager();
            const current = Object.assign(setting.currentSettings(), {
                encrypt: true,
                encryptInternalMetadata: false,
                acceptUnencryptedContent: false,
                remoteType: REMOTE_COUCHDB,
            });
            dialogManager.openWithExplicitCancel.mockResolvedValue({
                ...current,
                encryptInternalMetadata: true,
                acceptUnencryptedContent: true,
            });
            const ask = vi.fn(async (_message: string, choices: string[]) => (accept ? choices[0] : "Cancel"));
            core.confirm = { askSelectStringDialogue: ask };
            const apply = vi.spyOn(setting, "applyPartial").mockImplementation(async (partial) => {
                Object.assign(setting.settings, partial);
            });

            await expect(manager.onlyE2EEConfiguration(UserMode.Update, current)).resolves.toBe(accept);

            expect(ask).toHaveBeenCalledOnce();
            expect(ask.mock.calls[0]![0]).toContain("currently running LiveSync");
            expect(apply).toHaveBeenCalledTimes(accept ? 1 : 0);
            if (accept) {
                expect(apply.mock.calls[0]![0]).toEqual(
                    expect.objectContaining({
                        encryptInternalMetadata: true,
                        acceptUnencryptedContent: true,
                    })
                );
                expect(setting.currentSettings().encryptInternalMetadata).toBe(true);
                expect((setting.currentSettings() as any).acceptUnencryptedContent).toBe(true);
            }
            expect(core.rebuilder.scheduleRebuild).not.toHaveBeenCalled();
            expect(core.rebuilder.scheduleFetch).not.toHaveBeenCalled();
        }
    );
});
