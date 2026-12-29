import type { AppLifecycleServiceDependencies } from "@vrtmrz/livesync-commonlib/compat/services/base/AppLifecycleService";
import type { ServiceContext } from "@vrtmrz/livesync-commonlib/context";
import type {
    ComponentHasResult,
    SvelteDialogManager,
} from "@vrtmrz/livesync-commonlib/compat/services/implements/base/SvelteDialog";
import { UIService } from "@vrtmrz/livesync-commonlib/compat/services/implements/base/UIService";
import { InjectableServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableServiceHub";
import { InjectableAppLifecycleService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableAppLifecycleService";
import { InjectableConflictService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableConflictService";
import { InjectableDatabaseEventService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableDatabaseEventService";
import { InjectableFileProcessingService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableFileProcessingService";
import { InjectableSettingService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableSettingService";
import { PathServiceCompat } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectablePathService";
import { InjectableRemoteService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableRemoteService";
import { InjectableReplicationService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableReplicationService";
import { InjectableReplicatorService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableReplicatorService";
import { InjectableTestService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableTestService";
import { InjectableTweakValueService } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableTweakValueService";
import { InjectableVaultServiceCompat } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableVaultService";
import {
    ControlService,
    type StartupScanPolicy,
} from "@vrtmrz/livesync-commonlib/compat/services/base/ControlService";
import { getVaultSyncMode } from "@/apps/cli/commands/vaultSyncModes";
import type { OfflineDeletionLimitReport } from "@vrtmrz/livesync-commonlib/compat/serviceFeatures/offlineScanner";
import { LOG_LEVEL_NOTICE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { HeadlessAPIService } from "@vrtmrz/livesync-commonlib/compat/services/implements/headless/HeadlessAPIService";
import { NODE_KV_STATE_FILE, NodeKeyValueDBService } from "./NodeKeyValueDBService";
import { createNodeLocalStorage } from "./NodeLocalStorage";
import { isStorageCaseInsensitive } from "./storageCaseSensitivity";
import { DatabaseService } from "@vrtmrz/livesync-commonlib/compat/services/base/DatabaseService";
import {
    SETTING_KEY_JOINED_DEVICE_NAME,
    type ObsidianLiveSyncSettings,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { fs, path as nodePath } from "@vrtmrz/livesync-commonlib/node";
import type { KeyValueDBService } from "@vrtmrz/livesync-commonlib/compat/services/base/KeyValueDBService";
import { PouchDB } from "@/apps/cli/lib/pouchdb-node";
import { NodeServiceContext } from "./NodeServiceContext";
import { setLang } from "@/common/translation";
import { runtimeDatabaseDirectory, runtimeScopeDirectory } from "@/apps/cli/runtimeState";
import { createDeletableValueStore } from "@vrtmrz/value-store";
import type { SettingServiceDependencies } from "@vrtmrz/livesync-commonlib/compat/services/base/SettingService";

export { NodeServiceContext } from "./NodeServiceContext";

/** Node start-up policy without durable failure retention. */
class NodeControlService<T extends NodeServiceContext> extends ControlService<T> {
    /** CLI start-up keeps content checks strict and honours the command table. */
    protected override getStartupScanPolicy(): StartupScanPolicy {
        const mode = getVaultSyncMode(this.context.command);
        if (!mode) {
            return super.getStartupScanPolicy();
        }
        return {
            strictContentCheck: true,
            ignoreSuspending: mode.startupDatabaseOptions.ignoreSuspending,
            continueOnFileFailure: mode.startupDatabaseOptions.continueOnFileFailure,
            // The decision belongs to this invocation, and nothing keeps it for a later one.
            ...(this.context.ignoreOfflineDeletionLimit ? { ignoreOfflineDeletionLimit: true } : {}),
        };
    }

    /** The CLI cannot ask, so it stays stopped and says how its operator allows the deletions for one run. */
    protected override reviewOfflineDeletionsAtStartup({ paths, limit }: OfflineDeletionLimitReport): Promise<boolean> {
        this._log(
            `The CLI cannot ask whether these ${paths.length} deletions are intended; at most ${limit} are recorded without confirmation. ` +
                "Check the Vault folder and the paths (--verbose logs every path). If the files were deleted, moved, or renamed on purpose, run this command once with --ignore-offline-deletion-limit.",
            LOG_LEVEL_NOTICE
        );
        return Promise.resolve(false);
    }
}

/** Node replication with immutable reconstruction intent for deferred snapshots. */
class NodeReplicationService<T extends NodeServiceContext> extends InjectableReplicationService<T> {
    // After an interrupted fetch or rebuild, the stored replication result queue still belongs to the database which
    // was being replaced. No command replays or rewrites it; the retried reconstruction discards it once the
    // replacement succeeds.
    override readonly defersSnapshotRestoration =
        this.context.reconstructionIncomplete ||
        getVaultSyncMode(this.context.command)?.startupDatabaseOptions.discardReplicationResultSnapshotOnReset === true;
}

class NodeAppLifecycleService<T extends ServiceContext> extends InjectableAppLifecycleService<T> {
    constructor(context: T, dependencies: AppLifecycleServiceDependencies) {
        super(context, dependencies);
    }
}

class NodeDialogManager<T extends ServiceContext> implements SvelteDialogManager<T> {
    open<TValue, UInitial>(
        _component: ComponentHasResult<TValue, UInitial>,
        _initialData?: UInitial
    ): Promise<TValue | undefined> {
        return Promise.reject(new Error("Interactive dialogues are not available in the CLI."));
    }

    openWithExplicitCancel<TValue, UInitial>(
        _component: ComponentHasResult<TValue, UInitial>,
        _initialData?: UInitial
    ): Promise<TValue> {
        return Promise.reject(new Error("Interactive dialogues are not available in the CLI."));
    }
}

type NodeUIServiceDependencies<T extends ServiceContext = ServiceContext> = {
    APIService: HeadlessAPIService<T>;
};
class NodeDatabaseService<T extends NodeServiceContext> extends DatabaseService<T> {
    protected override modifyDatabaseOptions(
        settings: ObsidianLiveSyncSettings,
        name: string,
        options: PouchDB.Configuration.DatabaseConfiguration
    ): { name: string; options: PouchDB.Configuration.DatabaseConfiguration } {
        const optionPass = {
            ...options,
            prefix: this.context.databasePath + nodePath.sep,
        };
        const passSettings = { ...settings, useIndexedDBAdapter: false };
        return super.modifyDatabaseOptions(passSettings, name, optionPass);
    }
}
class NodeUIService<T extends ServiceContext> extends UIService<T> {
    override get dialogToCopy(): never {
        throw new Error("Method not implemented.");
    }

    constructor(context: T, dependencies: NodeUIServiceDependencies<T>) {
        const dialogManager = new NodeDialogManager<T>();

        super(context, {
            dialogManager,
            APIService: dependencies.APIService,
        });
    }
}

class NodeSettingService<T extends NodeServiceContext> extends InjectableSettingService<T> {
    declare readonly config: InjectableSettingService<T>["config"];

    constructor(context: T, dependencies: SettingServiceDependencies) {
        super(context, dependencies);
        const databaseConfig = this.config;
        const vaultScope = nodePath.basename(runtimeScopeDirectory(context.databasePath, "", context.runtimeVaultPath));
        // The joined-device name describes the device ID, which belongs to the database. A Vault-scoped name could be
        // saved by one command and never found by a daemon which shares that ID but selects another Vault path.
        const scopedKey = (key: string) => (key === SETTING_KEY_JOINED_DEVICE_NAME ? key : `${key}-${vaultScope}`);
        this.config = createDeletableValueStore({
            get: (key) => databaseConfig.getValue(scopedKey(key)),
            set: (key, value) => databaseConfig.setValue(scopedKey(key), value),
            delete: (key) => databaseConfig.delete(scopedKey(key)),
        });
    }
}

/**
 * Remove the runtime state of the selected database: the chosen entries of each Vault scope directory, and the
 * files beside those directories. A scope directory itself stays, because an open key-value database depends on it.
 */
function removeRuntimeDatabaseState(databaseDirectory: string, entriesToRemove: (scopeDirectory: string) => string[]) {
    let entries;
    try {
        entries = fs.readdirSync(databaseDirectory, { withFileTypes: true });
    } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return;
        throw error;
    }
    for (const entry of entries) {
        const entryPath = nodePath.join(databaseDirectory, entry.name);
        if (!entry.isDirectory()) {
            fs.rmSync(entryPath, { force: true });
            continue;
        }
        for (const name of entriesToRemove(entryPath)) {
            fs.rmSync(nodePath.join(entryPath, name), { force: true, recursive: true });
        }
    }
}

export class NodeServiceHub<T extends NodeServiceContext> extends InjectableServiceHub<T> {
    constructor(basePath: string, context: T) {
        const runtimeDir = nodePath.join(basePath, ".livesync", "runtime");
        const localStoragePath = nodePath.join(runtimeDir, "local-storage.json");

        const API = new HeadlessAPIService<T>(context);
        const conflict = new InjectableConflictService(context);
        const fileProcessing = new InjectableFileProcessingService(context);

        const setting = new NodeSettingService<T>(context, {
            APIService: API,
            onDisplayLanguageChanged: setLang,
            deviceValues: createNodeLocalStorage(localStoragePath),
        });

        const appLifecycle = new NodeAppLifecycleService<T>(context, {
            settingService: setting,
        });

        const remote = new InjectableRemoteService(context, {
            pouchDB: PouchDB,
            APIService: API,
            appLifecycle,
            setting,
        });

        const tweakValue = new InjectableTweakValueService(context);
        const vault = new InjectableVaultServiceCompat(context, {
            settingService: setting,
            APIService: API,
        });
        let storageInsensitive: boolean | undefined;
        vault.isStorageInsensitive.setHandler(
            () => (storageInsensitive ??= isStorageCaseInsensitive(context.runtimeVaultPath))
        );
        const scopeDirectory = () => runtimeScopeDirectory(basePath, vault.getVaultName(), context.runtimeVaultPath);
        const test = new InjectableTestService(context);
        const databaseEvents = new InjectableDatabaseEventService(context);
        // The runtime state of every Vault scope of the selected database goes when its reset starts, except the
        // key-value state: each scope's database, or its JSON file which has not been imported yet, holds a
        // replication result queue, which belongs to the old database until its replacement has succeeded.
        databaseEvents.onResetDatabase.addHandler(async () => {
            removeRuntimeDatabaseState(runtimeDatabaseDirectory(basePath, vault.getVaultName()), (scope) =>
                fs.readdirSync(scope).filter((name) => !NODE_KV_STATE_FILE.test(name))
            );
            return true;
        });
        const path = new PathServiceCompat(context, {
            settingService: setting,
        });

        const config = setting.config;

        const replicator = new InjectableReplicatorService(context, {
            settingService: setting,
            appLifecycleService: appLifecycle,
            databaseEventService: databaseEvents,
        });

        const database = new NodeDatabaseService<T>(context, {
            pouchDB: PouchDB,
            API: API,
            path,
            vault,
            setting,
            databaseEvents,
            replicator,
        });

        // Once the replacement has succeeded, the other Vault scopes' queues are retired with the rest of their
        // state. The selected scope's database stays open: the reset emptied it, and the result processor discards
        // its queue.
        database.onDatabaseReset.addHandler(async () => {
            const selected = scopeDirectory();
            removeRuntimeDatabaseState(runtimeDatabaseDirectory(basePath, vault.getVaultName()), (scope) =>
                scope === selected ? [] : fs.readdirSync(scope)
            );
            return true;
        });

        const replication = new NodeReplicationService(context, {
            APIService: API,
            appLifecycleService: appLifecycle,
            replicatorService: replicator,
            settingService: setting,
            fileProcessingService: fileProcessing,
            databaseService: database,
        });

        const keyValueDB = new NodeKeyValueDBService(
            context,
            {
                appLifecycle,
                databaseEvents,
                vault,
            },
            () => nodePath.join(scopeDirectory(), "keyvalue-db.json")
        );

        const control = new NodeControlService(context, {
            appLifecycleService: appLifecycle,
            settingService: setting,
            databaseService: database,
            fileProcessingService: fileProcessing,
            APIService: API,
            replicatorService: replicator,
            databaseEventService: databaseEvents,
        });

        const ui = new NodeUIService<T>(context, {
            APIService: API,
        });

        const serviceInstancesToInit = {
            appLifecycle,
            conflict,
            database,
            databaseEvents,
            fileProcessing,
            replication,
            replicator,
            remote,
            setting,
            tweakValue,
            vault,
            test,
            ui,
            path,
            API,
            config,
            keyValueDB: keyValueDB as unknown as KeyValueDBService<T>,
            control,
        };
        super(context, serviceInstancesToInit);
    }
}
