import { afterEach, describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { combineOnUpdate, type OnUpdateFunc } from "./SettingPane";

const maintenanceHarness = vi.hoisted(() => ({
    createdSettings: [] as Array<{
        name: string;
        description?: string;
        click?: () => Promise<void>;
        buttonText?: string;
        disabled?: boolean;
        toggleKey?: string;
        onUpdate?: OnUpdateFunc;
    }>,
    logger: vi.fn(),
    notice: vi.fn(),
}));

vi.mock("@/common/events.ts", () => ({
    EVENT_REQUEST_PERFORM_GC_V3: "request-gc-v3",
    eventHub: { emitEvent: vi.fn() },
}));
vi.mock("@/common/translation", () => ({
    $msg: (message: string, replacements?: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(replacements ?? {})) {
            message = message.split(String.fromCharCode(36) + "{" + key + "}").join(String(value));
        }
        return message;
    },
}));
vi.mock("@/deps.ts", () => ({
    Notice: class {
        constructor(message: string) {
            maintenanceHarness.notice(message);
        }
    },
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/logger", () => ({
    LOG_LEVEL_NOTICE: "notice",
    LOG_LEVEL_VERBOSE: "verbose",
    Logger: maintenanceHarness.logger,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/types", () => ({
    FlagFilesHumanReadable: {
        FETCH_ALL: "fetch-all",
        REBUILD_ALL: "rebuild-all",
    },
    FlagFilesOriginal: { SUSPEND_ALL: "suspend-all" },
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/common/utils", () => ({
    fireAndForget: (operation: Promise<unknown>) => operation,
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/replication/couchdb/LiveSyncReplicator", () => ({
    LiveSyncCouchDBReplicator: class {},
}));
vi.mock("@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator", () => {
    class LiveSyncJournalReplicator {}
    return {
        LiveSyncJournalReplicator,
        isLiveSyncJournalReplicator: (value: unknown) => value instanceof LiveSyncJournalReplicator,
    };
});
vi.mock("./LiveSyncSetting.ts", () => ({
    LiveSyncSetting: class {
        name = "";
        description?: string;
        buttonText?: string;
        disabled?: boolean;
        click?: () => Promise<void>;
        toggleKey?: string;
        onUpdate?: OnUpdateFunc;

        constructor() {
            maintenanceHarness.createdSettings.push(this);
        }

        setName(name: string) {
            this.name = name;
            return this;
        }

        setDesc(description: string) {
            this.description = description;
            return this;
        }

        autoWireToggle(key: string) {
            this.toggleKey = key;
            return this;
        }

        addButton(callback: (button: this) => void) {
            callback(this);
            return this;
        }

        setButtonText(buttonText: string) {
            this.buttonText = buttonText;
            return this;
        }

        setDisabled(disabled: boolean) {
            this.disabled = disabled;
            return this;
        }

        setCta() {
            return this;
        }

        onClick(callback: () => Promise<void>) {
            this.click = callback;
            return this;
        }

        addOnUpdate(onUpdate: OnUpdateFunc) {
            this.onUpdate = this.onUpdate ? combineOnUpdate(this.onUpdate, onUpdate) : onUpdate;
            return this;
        }
    },
}));
vi.mock("./settingComponentStyles.ts", () => ({
    setButtonDestructiveState: <T>(button: T) => button,
}));

import { LiveSyncJournalReplicator } from "@vrtmrz/livesync-commonlib/compat/replication/journal/LiveSyncJournalReplicator";
import { paneMaintenance } from "./PaneMaintenance.ts";

afterEach(() => {
    maintenanceHarness.createdSettings.length = 0;
    maintenanceHarness.logger.mockClear();
    maintenanceHarness.notice.mockClear();
    vi.clearAllMocks();
});

type TestStoppedJournal = Readonly<{ key: string; stage: string }>;
type ConfirmationOptions = { title: string; defaultOption: "No" };
type AskYesNoDialog = (message: string, options: ConfirmationOptions) => Promise<"yes" | "no">;

function createJournalReplicator(
    stoppedJournal: TestStoppedJournal | undefined,
    result = true,
    rescanResult: "completed" | "busy" | "stopped" | "failed" = "completed",
    transferActive = false
) {
    const getStoppedJournal = vi.fn(() => stoppedJournal);
    const skipStoppedJournalAndResume = vi.fn(async (_settings: unknown, _snapshot: unknown) => result);
    const isJournalTransferActive = vi.fn(() => transferActive);
    const rescanJournal = vi.fn(
        async (_settings: unknown, _direction: "send" | "receive", _showingNotice?: boolean) => rescanResult
    );
    const resetJournalHistory = vi.fn(async (_settings: unknown, _scope: "send" | "receive" | "both") =>
        transferActive ? "busy" : rescanResult
    );
    const runJournalMaintenance = vi.fn(async (operation: () => Promise<void>) => {
        if (transferActive) return false;
        await operation();
        return true;
    });
    const replicator = Object.assign(new LiveSyncJournalReplicator({} as never), {
        getStoppedJournal,
        skipStoppedJournalAndResume,
        isJournalTransferActive,
        rescanJournal,
        resetJournalHistory,
        runJournalMaintenance,
    });
    return {
        replicator,
        getStoppedJournal,
        skipStoppedJournalAndResume,
        isJournalTransferActive,
        rescanJournal,
        resetJournalHistory,
        runJournalMaintenance,
    };
}

function createSyncingPane(replicator: unknown, askYesNoDialog: AskYesNoDialog = async () => "no") {
    const settings = { databaseName: "test-database" };
    const onlyOnMinIO = vi.fn(() => ({ visibility: true }));
    const confirmation = vi.fn(askYesNoDialog);
    const host = {
        core: { replicator, settings, confirm: { askYesNoDialog: confirmation } },
        createEl: vi.fn(),
        getMinioJournalSyncClient: vi.fn(),
        onlyOnCouchDB: vi.fn(),
        onlyOnCouchDBOrMinIO: vi.fn(),
        onlyOnMinIO,
        services: { replication: { markLocked: vi.fn(), markUnlocked: vi.fn() } },
    };
    const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
        then(callback: (paneEl: HTMLElement) => void) {
            if (heading === "Syncing") {
                callback({} as HTMLElement);
            }
            return Promise.resolve();
        },
    }));

    paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);

    const setting = maintenanceHarness.createdSettings.find(({ name }) => name === "Skip stopped Journal and resume");
    if (!setting?.click) {
        throw new Error("Skip stopped Journal action was not registered");
    }
    return {
        setting,
        click: setting.click,
        host,
        settings,
        askYesNoDialog: confirmation,
        onlyOnMinIO,
        getSetting: (name: string) => {
            const found = maintenanceHarness.createdSettings.find((item) => item.name === name);
            if (!found) {
                throw new Error(`Maintenance action was not registered: ${name}`);
            }
            return found;
        },
    };
}

function registerLocalResetActions() {
    const database = {
        localDatabaseDirect: {} as object | null,
        isDatabaseReady: () => database.localDatabaseDirect !== null,
        resetDatabase: vi.fn(
            async (_options?: { cancelPendingUse: true }): Promise<boolean> => database.localDatabaseDirect !== null
        ),
    };
    const askYesNoDialog = vi.fn(async () => "yes");
    const saveAllDirtySettings = vi.fn();
    const resetEditingSettings = vi.fn();
    const updateSettings = vi.fn(async (reset: () => { isConfigured?: boolean }, _save: boolean) => {
        expect(reset().isConfigured).toBe(false);
    });
    const setSuspended = vi.fn();
    const askSelectStringDialogue = vi.fn(async () => "Restart Obsidian");
    const resetIsReady = vi.fn();
    const initialiseDatabase = vi.fn(async () => true);
    const performRestart = vi.fn();
    const askRestart = vi.fn();
    const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
        then(callback: (paneEl: HTMLElement) => void) {
            if (heading === "Reset") {
                callback({} as HTMLElement);
            }
            return Promise.resolve();
        },
    }));
    const host = {
        createEl: vi.fn(),
        isConfiguredAs: () => true,
        saveAllDirtySettings,
        resetEditingSettings,
        services: {
            UI: { confirm: { askYesNoDialog, askSelectStringDialogue } },
            appLifecycle: { askRestart, performRestart, resetIsReady, setSuspended },
            database,
            setting: { updateSettings },
            databaseEvents: { initialiseDatabase },
        },
    };

    paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
    const setting = maintenanceHarness.createdSettings.find(
        ({ name }) => name === "Delete local database to reset or uninstall Self-hosted LiveSync"
    );
    if (!setting?.click) {
        throw new Error("Delete local database action was not registered");
    }

    const discard = maintenanceHarness.createdSettings.find(
        ({ name }) => name === "obsidianLiveSyncSettingTab.nameDiscardSettings"
    );
    if (!discard?.click) throw new Error("Discard settings action was not registered");
    return {
        click: setting.click,
        discard: discard.click,
        actions: [setting, discard],
        database,
        resetDatabase: database.resetDatabase,
        resetIsReady,
        initialiseDatabase,
        performRestart,
        askRestart,
        askYesNoDialog,
        saveAllDirtySettings,
        resetEditingSettings,
        updateSettings,
        setSuspended,
        askSelectStringDialogue,
    };
}

describe("paneMaintenance", () => {
    it("does not announce success when the remote wipe reports failure", async () => {
        const wipe = promiseWithResolvers<boolean>();
        const started = promiseWithResolvers<void>();
        const resetRemoteBucket = vi.fn(() => {
            started.resolve();
            return wipe.promise;
        });
        const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
            then(callback: (paneEl: HTMLElement) => void) {
                if (heading === "Rebuilding Operations (Remote Only)") {
                    callback({} as HTMLElement);
                }
                return Promise.resolve();
            },
        }));
        const { replicator, runJournalMaintenance } = createJournalReplicator(undefined);
        const host = {
            core: {
                replicator,
                storageAccess: {},
            },
            createEl: vi.fn(),
            onlyOnCouchDB: vi.fn(),
            onlyOnCouchDBOrMinIO: vi.fn(),
            onlyOnMinIO: vi.fn(),
            resetRemoteBucket,
            services: {
                appLifecycle: { performRestart: vi.fn() },
                database: { resetDatabase: vi.fn() },
                databaseEvents: { initialiseDatabase: vi.fn() },
                replication: { markLocked: vi.fn(), markUnlocked: vi.fn() },
                setting: { saveSettingData: vi.fn() },
            },
        };

        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
        const freshStartWipe = maintenanceHarness.createdSettings.find(({ name }) => name === "Fresh Start Wipe");
        if (!freshStartWipe?.click) {
            throw new Error("Fresh Start Wipe action was not registered");
        }

        const finished = freshStartWipe.click();
        await started.promise;
        // Releasing the checkpoint while deletion is in flight would admit a rescan.
        const reservation = runJournalMaintenance.mock.settledResults[0].type;
        wipe.resolve(false);
        await finished;

        expect(reservation).toBe("incomplete");
        expect(runJournalMaintenance).toHaveBeenCalledOnce();
        expect(resetRemoteBucket).toHaveBeenCalledOnce();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Fresh Start Wipe did not complete. Keep all synchronising devices stopped and run it again.",
            "notice"
        );
        expect(maintenanceHarness.logger).not.toHaveBeenCalledWith("Deleted all data on remote server", "notice");
    });

    it("disables both reset actions while the database is closed and guards stale clicks", async () => {
        const reset = registerLocalResetActions();
        reset.database.localDatabaseDirect = null;
        for (const action of reset.actions) {
            expect(action.onUpdate?.().disabled).toBe(true);
        }
        await reset.click();
        await reset.discard();
        expect(reset.askYesNoDialog).not.toHaveBeenCalled();
        expect(reset.resetIsReady).not.toHaveBeenCalled();
        expect(reset.saveAllDirtySettings).not.toHaveBeenCalled();
        expect(reset.updateSettings).not.toHaveBeenCalled();
        expect(reset.setSuspended).not.toHaveBeenCalled();
        expect(reset.performRestart).not.toHaveBeenCalled();
        expect(reset.resetDatabase).not.toHaveBeenCalled();
        expect(reset.askRestart).not.toHaveBeenCalled();

        reset.database.localDatabaseDirect = {};
        for (const action of reset.actions) {
            expect(action.onUpdate?.().disabled).toBe(false);
        }
    });

    it("leaves the running Vault untouched when Discard is cancelled", async () => {
        const reset = registerLocalResetActions();
        reset.askYesNoDialog.mockResolvedValueOnce("no");
        await reset.discard();
        expect(reset.askYesNoDialog).toHaveBeenCalledExactlyOnceWith(
            expect.stringMatching(/Unsaved changes to settings will be discarded\.[\s\S]*restart/),
            { defaultOption: "No" }
        );
        expect(reset.setSuspended).not.toHaveBeenCalled();
        expect(reset.resetEditingSettings).not.toHaveBeenCalled();
        expect(reset.updateSettings).not.toHaveBeenCalled();
        expect(reset.resetDatabase).not.toHaveBeenCalled();
        expect(reset.performRestart).not.toHaveBeenCalled();
    });

    it("discards the draft, saves only the fresh settings, resets, and restarts without a second question", async () => {
        const reset = registerLocalResetActions();
        reset.askYesNoDialog.mockImplementationOnce(async () => {
            // Reopening the same Vault can replace the connection while confirmation is open.
            reset.database.localDatabaseDirect = {};
            return "yes";
        });
        await reset.discard();
        expect(reset.setSuspended).toHaveBeenCalledExactlyOnceWith(true);
        expect(reset.resetIsReady).toHaveBeenCalledOnce();
        expect(reset.setSuspended).toHaveBeenCalledBefore(reset.updateSettings);
        expect(reset.resetEditingSettings).toHaveBeenCalledOnce();
        expect(reset.saveAllDirtySettings).not.toHaveBeenCalled();
        expect(reset.updateSettings).toHaveBeenCalledExactlyOnceWith(expect.any(Function), true);
        expect(reset.updateSettings).toHaveBeenCalledBefore(reset.resetDatabase);
        expect(reset.resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
        expect(reset.resetDatabase).toHaveBeenCalledBefore(reset.performRestart);
        expect(reset.askRestart).not.toHaveBeenCalled();
        expect(reset.askSelectStringDialogue).not.toHaveBeenCalled();
        expect(reset.performRestart).toHaveBeenCalledOnce();
    });

    it("leaves the database alone if the settings reset cannot be saved", async () => {
        const reset = registerLocalResetActions();
        reset.updateSettings.mockRejectedValueOnce(new Error("write failed"));
        await reset.discard();
        expect(reset.resetDatabase).not.toHaveBeenCalled();
        expect(reset.performRestart).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(expect.stringContaining("could not be saved"), "notice");
    });

    it.each(["closed", "refused", "exception"])(
        "reports an incomplete Discard before restarting (%s)",
        async (failure) => {
            const reset = registerLocalResetActions();
            if (failure === "closed") {
                reset.updateSettings.mockImplementationOnce(async () => {
                    reset.database.localDatabaseDirect = null;
                });
            } else if (failure === "refused") {
                reset.resetDatabase.mockResolvedValueOnce(false);
            } else {
                reset.resetDatabase.mockRejectedValueOnce(new Error("reset failed"));
            }
            await reset.discard();
            expect(reset.updateSettings).toHaveBeenCalledOnce();
            expect(reset.resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
            expect(reset.askSelectStringDialogue).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("local database"),
                ["Restart Obsidian"],
                { defaultAction: "Restart Obsidian" }
            );
            expect(reset.askSelectStringDialogue).toHaveBeenCalledBefore(reset.performRestart);
            expect(reset.performRestart).toHaveBeenCalledOnce();
            expect(reset.askRestart).not.toHaveBeenCalled();
        }
    );

    it.each(["completed", "incomplete", "exception"] as const)(
        "marks the application not ready before local database deletion (%s)",
        async (outcome) => {
            const { click, resetDatabase, resetIsReady, initialiseDatabase, performRestart, askRestart } =
                registerLocalResetActions();
            if (outcome === "exception") {
                const error = new Error("reset failed");
                resetDatabase.mockRejectedValue(error);
                await expect(click()).rejects.toBe(error);
            } else {
                resetDatabase.mockResolvedValue(outcome === "completed");
                await click();
            }

            expect(resetIsReady).toHaveBeenCalledOnce();
            expect(resetIsReady).toHaveBeenCalledBefore(resetDatabase);
            expect(resetDatabase).toHaveBeenCalledExactlyOnceWith({ cancelPendingUse: true });
            expect(initialiseDatabase).not.toHaveBeenCalled();
            expect(performRestart).not.toHaveBeenCalled();
            expect(askRestart).not.toHaveBeenCalled();
            expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(
                "Ui.Common.LocalDatabaseInitialisationFailed",
                "notice"
            );
            const failureNotice = "The local database reset did not complete.";
            if (outcome === "completed") {
                expect(maintenanceHarness.logger).not.toHaveBeenCalledWith(failureNotice, "notice");
            } else {
                expect(maintenanceHarness.logger).toHaveBeenCalledWith(failureNotice, "notice");
            }
        }
    );

    it.each([
        ["Reset journal received history", "receive", "Journal received history has been cleared."],
        ["Reset journal sent history", "send", "Journal sent history has been cleared."],
    ] as const)("delegates %s to the selected connection", async (name, scope, message) => {
        const { replicator, resetJournalHistory } = createJournalReplicator(undefined);
        const rendered = createSyncingPane(replicator);
        expect(maintenanceHarness.createdSettings.some(({ toggleKey }) => toggleKey === "ignoreBrokenJournals")).toBe(
            false
        );
        await rendered.getSetting(name).click?.();
        expect(resetJournalHistory).toHaveBeenCalledExactlyOnceWith(rendered.settings, scope);
        expect(rendered.host.getMinioJournalSyncClient).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(message, "notice");
    });

    it("does not announce a successful reset if the local write fails", async () => {
        const { replicator } = createJournalReplicator(undefined, true, "failed");
        const rendered = createSyncingPane(replicator);
        await rendered.getSetting("Reset journal sent history").click?.();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Could not clear the local Journal history. Check the log and try again.",
            "notice"
        );
        expect(maintenanceHarness.logger).not.toHaveBeenCalledWith("Journal sent history has been cleared.", "notice");
    });

    it.each([
        ["Rescan local changes and send", "send"],
        ["Rescan remote Journals and receive", "receive"],
    ] as const)("runs the Object Storage maintenance action for %s", async (name, direction) => {
        const { replicator, rescanJournal } = createJournalReplicator(undefined);
        const rendered = createSyncingPane(replicator);
        const action = rendered.getSetting(name);

        expect(action.description).toContain("Object Storage only.");
        expect(action.description).toContain("history is retained");
        if (direction === "send") {
            expect(action.description).toContain("normal receive first");
            expect(action.description).toContain("the local scan does not start");
            expect(action.description).toContain("from the beginning");
        } else {
            expect(action.description).toContain("does not send local changes");
            expect(action.description).toContain("from the beginning");
        }
        expect(action.onUpdate?.().visibility).toBe(true);
        await action.click?.();

        expect(rescanJournal).toHaveBeenCalledExactlyOnceWith(rendered.settings, direction, true);
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            direction === "send"
                ? "The local Journal rescan and send completed."
                : "The remote Journal listing and receive completed.",
            "notice"
        );
    });

    it.each([
        ["busy", "Another Journal operation is already in progress. Try again when it finishes."],
        ["stopped", "The local Journal rescan and send stopped before completion. Run it again when ready."],
        ["failed", "The local Journal rescan and send failed. Check the log for details before retrying."],
    ] as const)("reports a %s Journal rescan result", async (result, message) => {
        const { replicator } = createJournalReplicator(undefined, true, result);
        const rendered = createSyncingPane(replicator);

        await rendered.getSetting("Rescan local changes and send").click?.();

        expect(maintenanceHarness.logger).toHaveBeenCalledWith(message, "notice");
    });

    it("does not start a Journal rescan while another Journal transfer is active", async () => {
        const { replicator, rescanJournal } = createJournalReplicator(undefined, true, "completed", true);
        const rendered = createSyncingPane(replicator);
        const action = rendered.getSetting("Rescan local changes and send");

        expect(action.onUpdate?.().disabled).toBe(true);
        await action.click?.();

        expect(rescanJournal).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Another Journal operation is already in progress. Try again when it finishes.",
            "notice"
        );
    });

    it("does not reset received Journal history while a transfer is active", async () => {
        const { replicator, resetJournalHistory } = createJournalReplicator(undefined, true, "completed", true);
        const rendered = createSyncingPane(replicator);
        const resetReceived = rendered.getSetting("Reset journal received history");

        expect(resetReceived.onUpdate?.().disabled).toBe(true);
        await resetReceived.click?.();

        expect(resetJournalHistory).toHaveBeenCalledExactlyOnceWith(rendered.settings, "receive");
        expect(rendered.host.getMinioJournalSyncClient).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Another Journal operation is already in progress. Try again when it finishes.",
            "notice"
        );
    });

    it("coordinates the full Journal history reset with the active replicator", async () => {
        const { replicator, resetJournalHistory } = createJournalReplicator(undefined);
        const settings = { databaseName: "test-database" };
        const addPanel = vi.fn((_parent: HTMLElement, heading: string) => ({
            then(callback: (paneEl: HTMLElement) => void) {
                if (heading === "Rebuilding Operations (Remote Only)") {
                    callback({} as HTMLElement);
                }
                return Promise.resolve();
            },
        }));
        const host = {
            core: { replicator, settings },
            createEl: vi.fn(),
            onlyOnCouchDB: vi.fn(),
            onlyOnCouchDBOrMinIO: vi.fn(),
            onlyOnMinIO: vi.fn(),
            services: { replication: { markLocked: vi.fn(), markUnlocked: vi.fn() } },
        };
        paneMaintenance.call(host as never, {} as HTMLElement, { addPanel } as never);
        const resetAll = maintenanceHarness.createdSettings.find(({ name }) => name === "Reset all journal counter");

        await resetAll?.click?.();

        expect(resetJournalHistory).toHaveBeenCalledExactlyOnceWith(settings, "both");
    });

    it("asks the user to retry when there is no stopped Journal", async () => {
        const { replicator, getStoppedJournal, skipStoppedJournalAndResume } = createJournalReplicator(undefined);
        const rendered = createSyncingPane(replicator);

        expect(rendered.setting.onUpdate).toBe(rendered.onlyOnMinIO);
        await rendered.click();

        expect(getStoppedJournal).toHaveBeenCalledOnce();
        expect(rendered.askYesNoDialog).not.toHaveBeenCalled();
        expect(skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "No stopped Journal is available. Retry replication to identify the stopped Journal.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });

    it("does not skip the stopped Journal when confirmation is cancelled", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal);
        const rendered = createSyncingPane(replicator);

        await rendered.click();

        expect(rendered.askYesNoDialog).toHaveBeenCalledOnce();
        const call = rendered.askYesNoDialog.mock.calls[0];
        if (!call) {
            throw new Error("Stopped Journal confirmation was not requested");
        }
        const [message, options] = call;
        expect(message).toContain(stoppedJournal.key);
        expect(message).toContain(stoppedJournal.stage);
        expect(options).toEqual({ title: "Skip stopped Journal and resume", defaultOption: "No" });
        expect(skipStoppedJournalAndResume).not.toHaveBeenCalled();
    });

    it("skips and resumes with the exact confirmed stopped Journal snapshot", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal);
        const confirm = vi.fn(async () => "yes" as const);
        const rendered = createSyncingPane(replicator, confirm);

        await rendered.click();

        expect(skipStoppedJournalAndResume).toHaveBeenCalledOnce();
        expect(skipStoppedJournalAndResume.mock.calls[0]?.[0]).toBe(rendered.settings);
        expect(skipStoppedJournalAndResume.mock.calls[0]?.[1]).toBe(stoppedJournal);
    });

    it("does not skip after the active replicator changes during confirmation", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const active = createJournalReplicator(stoppedJournal);
        const replacement = createJournalReplicator(stoppedJournal);
        const confirm = vi.fn(async () => "yes" as const);
        const rendered = createSyncingPane(active.replicator, confirm);
        confirm.mockImplementation(async () => {
            rendered.host.core.replicator = replacement.replicator;
            return "yes";
        });

        await rendered.click();

        expect(active.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(replacement.skipStoppedJournalAndResume).not.toHaveBeenCalled();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "The active replicator changed. Retry replication to identify the stopped Journal.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });

    it("reports when receipt does not complete after skip and resume", async () => {
        const stoppedJournal = { key: "journal/one", stage: "save-records" } as const;
        const { replicator, skipStoppedJournalAndResume } = createJournalReplicator(stoppedJournal, false);
        const rendered = createSyncingPane(replicator, async () => "yes");

        await rendered.click();

        expect(skipStoppedJournalAndResume).toHaveBeenCalledOnce();
        expect(maintenanceHarness.logger).toHaveBeenCalledWith(
            "Journal receipt did not complete after this action. Check the current failure before retrying.",
            "notice"
        );
        expect(maintenanceHarness.notice).not.toHaveBeenCalled();
    });
});
