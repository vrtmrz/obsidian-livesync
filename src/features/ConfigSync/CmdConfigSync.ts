import { writable } from "svelte/store";
import type PouchDB from "pouchdb-core";
import {
    type PluginManifest,
    parseYaml,
    type ListedFiles,
    diff_match_patch,
    Platform,
    addIcon,
} from "@/deps.ts";

import type {
    EntryDoc,
    LoadedEntry,
    InternalFileEntry,
    FilePathWithPrefix,
    FilePath,
    AnyEntry,
    SavingEntry,
    diff_result,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import {
    LOG_LEVEL_DEBUG,
    LOG_LEVEL_INFO,
    LOG_LEVEL_NOTICE,
    LOG_LEVEL_VERBOSE,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { ICXHeader, PERIODIC_PLUGIN_SWEEP } from "@/common/types.ts";
import {
    createBlob,
    createSavingEntryFromLoadedEntry,
    createTextBlob,
    delay,
    fireAndForget,
    getDocData,
    getDocDataAsArray,
    isDocContentSame,
    isLoadedEntry,
    isObjectDifferent,
} from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { digestHash } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/hash";
import {
    arrayBufferToBase64,
    decodeBinary,
    readString,
} from "@vrtmrz/livesync-commonlib/compat/string_and_binary/convert";
import { withLock, shareRunningResult, skipIfDuplicated } from "octagonal-wheels/concurrency/lock";
import { LiveSyncCommands } from "@/features/LiveSyncCommands.ts";
import { stripAllPrefixes } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import { cancelTask, EVEN, isCustomisationSyncMetadata, isPluginMetadata, scheduleTask } from "@/common/utils.ts";
import { PeriodicProcessor } from "@/common/PeriodicProcessor.ts";
import { JsonResolveModal } from "@/features/HiddenFileCommon/JsonResolveModal.ts";
import { pluginScanningCount } from "@vrtmrz/livesync-commonlib/compat/mock_and_interop/stores";
import { base64ToArrayBuffer, base64ToString } from "octagonal-wheels/binary/base64";
import { ConflictResolveModal } from "@/modules/features/InteractiveConflictResolving/ConflictResolveModal.ts";
import { forEachInScope } from "octagonal-wheels/concurrency/scoped.iteration";
import { withScope } from "octagonal-wheels/resource/scope";
import {
    EVENT_COLLECT_CHANGES_FOR_CONTINUOUS,
    EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG,
    eventHub,
} from "@/common/events.ts";
import { PluginDialogModal } from "./PluginDialogModal.ts";
import { $msg } from "@/common/translation";
import type { InjectableServiceHub } from "@vrtmrz/livesync-commonlib/compat/services/implements/injectable/InjectableServiceHub";
import type { LiveSyncCore } from "@/main.ts";
import { LiveSyncError } from "@vrtmrz/livesync-commonlib/compat/common/LSError";
import type { OptionalSyncFeatureMode } from "@/features/optionalSyncFeatures.ts";
import { getObsidianCommunityPluginManager } from "@/features/HiddenFileCommon/obsidianCommunityPlugins.ts";
import {
    categoryToFolder,
    classifyCustomisationFile,
    extractCustomisationItemKeyFromUnifiedPath,
    isCaseInsensitiveSelection,
    isCustomisationItemExcludedFromConfigSync,
    pathWithinConfigDirectory,
    PLUGIN_MAIN_FILES,
    THEME_FILES,
    selectCustomisationOwner,
} from "@/features/HiddenFileCommon/optionalFileSyncSelection.ts";
import { createModificationHandler } from "octagonal-wheels/modification";

import type { HandlerOutcome } from "@vrtmrz/livesync-commonlib/compat/services/lib/HandlerUtils";
import type { OptionalFileEventOptions } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { PendingConfigSaves } from "./PendingConfigSaves";
import { ConfigScanQueue } from "./ConfigScanQueue";

const d = "\u200b";
const d2 = "\n";
const UPDATED_CONFIGURATION_NOTICE_KEY = "config-sync:updated-configuration";

function serialize(data: PluginDataEx): string {
    // For higher performance, create custom plug-in data strings.
    // Self-hosted LiveSync uses `\n` to split chunks. Therefore, grouping together those with similar entropy would work nicely.
    let ret = "";
    ret += ":";
    ret += data.category + d + data.name + d + data.term + d2;
    ret += (data.version ?? "") + d2;
    ret += data.mtime + d2;
    for (const file of data.files) {
        ret += file.filename + d + (file.displayName ?? "") + d + (file.version ?? "") + d2;
        const hash = digestHash(file.data ?? []);
        ret += file.mtime + d + file.size + d + hash + d2;
        for (const data of file.data ?? []) {
            ret += data + d;
        }
        ret += d2;
    }
    return ret;
}
const DUMMY_HEAD = serialize({
    category: "CONFIG",
    name: "migrated",
    files: [],
    mtime: 0,
    term: "-",
    displayName: `MIRAGED`,
});
const DUMMY_END = d + d2 + "\u200c";
function splitWithDelimiters(sources: string[]): string[] {
    const result: string[] = [];
    for (const str of sources) {
        let startIndex = 0;
        const maxLen = str.length;
        let i = -1;
        let i1;
        let i2;
        do {
            i1 = str.indexOf(d, startIndex);
            i2 = str.indexOf(d2, startIndex);
            if (i1 == -1 && i2 == -1) {
                break;
            }
            if (i1 == -1) {
                i = i2;
            } else if (i2 == -1) {
                i = i1;
            } else {
                i = i1 < i2 ? i1 : i2;
            }
            result.push(str.slice(startIndex, i + 1));
            startIndex = i + 1;
        } while (i < maxLen);
        if (startIndex < maxLen) {
            result.push(str.slice(startIndex));
        }
    }

    // To keep compatibilities
    if (sources[sources.length - 1] == "") {
        result.push("");
    }

    return result;
}

function getTokenizer(source: string[]) {
    const sources = splitWithDelimiters(source);
    sources[0] = sources[0].substring(1);
    let pos = 0;
    let lineRunOut = false;
    const t = {
        next(): string {
            if (lineRunOut) {
                return "";
            }
            if (pos >= sources.length) {
                return "";
            }
            const item = sources[pos];
            if (!item.endsWith(d2)) {
                pos++;
            } else {
                lineRunOut = true;
            }
            if (item.endsWith(d) || item.endsWith(d2)) {
                return item.substring(0, item.length - 1);
            } else {
                return item + this.next();
            }
        },
        nextLine() {
            if (lineRunOut) {
                pos++;
            } else {
                while (!sources[pos].endsWith(d2)) {
                    pos++;
                    if (pos >= sources.length) break;
                }
                pos++;
            }
            lineRunOut = false;
        },
    };
    return t;
}

function deserialize2(str: string[]): PluginDataEx {
    const tokens = getTokenizer(str);
    const ret = {} as PluginDataEx;
    const category = tokens.next();
    const name = tokens.next();
    const term = tokens.next();
    tokens.nextLine();
    const version = tokens.next();
    tokens.nextLine();
    const mtime = Number(tokens.next());
    tokens.nextLine();
    const result: PluginDataEx = Object.assign(ret, {
        category,
        name,
        term,
        version,
        mtime,
        files: [] as PluginDataExFile[],
    });
    let filename = "";
    do {
        filename = tokens.next();
        if (!filename) break;
        const displayName = tokens.next();
        const version = tokens.next();
        tokens.nextLine();
        const mtime = Number(tokens.next());
        const size = Number(tokens.next());
        const hash = tokens.next();
        tokens.nextLine();
        const data = [] as string[];
        let piece = "";
        do {
            piece = tokens.next();
            if (piece == "") break;
            data.push(piece);
        } while (piece != "");
        result.files.push({
            filename,
            displayName,
            version,
            mtime,
            size,
            data,
            hash,
        });
        tokens.nextLine();
    } while (filename);
    return result;
}

function deserialize<T>(str: string[], def: T) {
    try {
        if (str[0][0] == ":") {
            const o = deserialize2(str);
            return o;
        }
        return JSON.parse(str.join("")) as T;
    } catch {
        try {
            const parsed: unknown = parseYaml(str.join(""));
            return parsed as T;
        } catch {
            return def;
        }
    }
}

export const pluginList = writable([] as PluginDataExDisplay[]);
export const pluginIsEnumerating = writable(false);
export const pluginV2Progress = writable(0);

export type PluginDataExFile = {
    filename: string;
    data: string[];
    mtime: number;
    size: number;
    version?: string;
    hash?: string;
    displayName?: string;
};
export interface IPluginDataExDisplay {
    documentPath: FilePathWithPrefix;
    category: string;
    name: string;
    term: string;
    displayName?: string;
    files: (LoadedEntryPluginDataExFile | PluginDataExFile)[];
    version?: string;
    mtime: number;
}
export type PluginDataExDisplay = {
    documentPath: FilePathWithPrefix;
    category: string;
    name: string;
    term: string;
    displayName?: string;
    files: PluginDataExFile[];
    version?: string;
    mtime: number;
};
type LoadedEntryPluginDataExFile = LoadedEntry & PluginDataExFile;
type ComparedFile = { filename: string; content?: string | ArrayBuffer };

function customisationFileContent(file: LoadedEntryPluginDataExFile): string | ArrayBuffer {
    return file.datatype === "plain" ? getDocData(file.data) : decodeBinary(file.data);
}

function isCustomisationSet(category: string) {
    return category === "THEME" || category === "PLUGIN_MAIN" || category === "PLUGIN_ETC";
}

function comparableFilename(item: Pick<IPluginDataExDisplay, "category" | "files">) {
    // A partly loaded theme or plug-in set can appear to have only one file.
    // Picking that member on its own could mix a script or stylesheet with a different version's manifest.
    if (item.files.length === 1 && ["CONFIG", "SNIPPET", "PLUGIN_DATA"].includes(item.category)) {
        return item.files[0].filename;
    }
}

export function canCompareCustomisationItems(local: IPluginDataExDisplay, remote: IPluginDataExDisplay): boolean {
    const filename = comparableFilename(local);
    return filename !== undefined && local.category === remote.category && filename === comparableFilename(remote);
}

type ConfigFileApplicationTarget = {
    readonly path: FilePath;
    readonly stat: { readonly mtime: number; readonly ctime: number };
};


export const pluginManifests = new Map<string, PluginManifest>();
export const pluginManifestStore = writable(pluginManifests);

function setManifest(key: string, manifest: PluginManifest) {
    const old = pluginManifests.get(key);
    if (old && !isObjectDifferent(manifest, old)) {
        return;
    }
    pluginManifests.set(key, manifest);
    pluginManifestStore.set(pluginManifests);
}

export class PluginDataExDisplayV2 {
    documentPath: FilePathWithPrefix;
    category: string;

    term: string;

    files = [] as LoadedEntryPluginDataExFile[];

    name: string;
    confKey: string;
    constructor(data: IPluginDataExDisplay) {
        this.documentPath = `${data.documentPath}` as FilePathWithPrefix;
        this.category = `${data.category}`;
        this.name = `${data.name}`;
        this.term = `${data.term}`;
        this.files = [...(data.files as LoadedEntryPluginDataExFile[])];
        this.confKey = `${categoryToFolder(this.category, this.term)}${this.name}`;
        this.applyLoadedManifest();
    }
    async setFile(file: LoadedEntryPluginDataExFile) {
        const old = this.files.find((e) => e.filename == file.filename);
        if (old) {
            if (old.mtime == file.mtime && (await isDocContentSame(old.data, file.data))) return;
            this.files = this.files.filter((e) => e.filename != file.filename);
        }
        this.files.push(file);
        if (file.filename == "manifest.json") {
            this.applyLoadedManifest();
        }
    }
    deleteFile(filename: string) {
        this.files = this.files.filter((e) => e.filename != filename);
    }

    _displayName: string | undefined;
    _version: string | undefined;

    applyLoadedManifest() {
        const manifest = pluginManifests.get(this.confKey);
        if (manifest) {
            this._displayName = manifest.name;
            if (this.category == "PLUGIN_MAIN" || this.category == "THEME") {
                this._version = manifest?.version;
            }
        }
    }
    get displayName(): string {
        // if (this._displayNameBuffer !== symbolUnInitialised) return this._displayNameBuffer;
        // return this._bufferManifest().displayName;
        return this._displayName || this.name;
    }
    get version(): string | undefined {
        return this._version;
    }
    get mtime(): number {
        // Millisecond timestamps exceed 32 bits, so `~~` would wrap them.
        return Math.floor(this.files.reduce((a, b) => a + b.mtime, 0) / this.files.length);
    }
}
export type PluginDataEx = {
    documentPath?: FilePathWithPrefix;
    category: string;
    name: string;
    displayName?: string;
    term: string;
    files: PluginDataExFile[];
    version?: string;
    mtime: number;
};

export class ConfigSync extends LiveSyncCommands {
    get configDir() {
        return this.core.services.API.getSystemConfigDir();
    }
    get kvDB() {
        return this.core.kvDB;
    }

    get useV2() {
        return this.core.settings.usePluginSyncV2;
    }
    get useSyncPluginEtc() {
        return this.core.settings.usePluginEtc;
    }
    isThisModuleEnabled() {
        return this.core.settings.usePluginSync;
    }

    pluginDialog?: PluginDialogModal = undefined;
    periodicPluginSweepProcessor = new PeriodicProcessor(this.core, async () => await this.scanAllConfigFiles(false));

    pluginList: IPluginDataExDisplay[] = [];
    private pluginListGeneration = 0;
    private unloaded = false;
    showPluginSyncModal() {
        if (!this.isThisModuleEnabled()) {
            return;
        }
        if (this.pluginDialog) {
            this.pluginDialog.open();
        } else {
            this.pluginDialog = new PluginDialogModal(this.app, this.services.context.liveSyncPlugin);
            this.pluginDialog.open();
        }
    }

    hidePluginSyncModal() {
        if (this.pluginDialog != null) {
            this.pluginDialog.close();
            this.pluginDialog = undefined;
        }
    }
    onunload(): Promise<void> {
        this.unloaded = true;
        this.resetPluginList();
        const stopped = this.pluginScanProcessor.stop();
        pluginScanningCount.value = 0;
        pluginIsEnumerating.set(false);
        cancelTask("updatePluginListV2");
        cancelTask(UPDATED_CONFIGURATION_NOTICE_KEY);
        this.hidePluginSyncModal();
        this.periodicPluginSweepProcessor?.disable();
        this.services.context.notices.hide(UPDATED_CONFIGURATION_NOTICE_KEY);
        return stopped;
    }
    addRibbonIcon = this.services.API.addRibbonIcon.bind(this.services.API);
    onload() {
        addIcon(
            "custom-sync",
            `<g transform="rotate(-90 75 218)"  fill="currentColor" fill-rule="evenodd">
            <path d="m272 166-9.38 9.38 9.38 9.38 9.38-9.38c1.96-1.93 5.11-1.9 7.03 0.058 1.91 1.94 1.91 5.04 0 6.98l-9.38 9.38 5.86 5.86-11.7 11.7c-8.34 8.35-21.4 9.68-31.3 3.19l-3.84 3.98c-8.45 8.7-20.1 13.6-32.2 13.6h-5.55v-9.95h5.55c9.43-0.0182 18.5-3.84 25-10.6l3.95-4.09c-6.54-9.86-5.23-23 3.14-31.3l11.7-11.7 5.86 5.86 9.38-9.38c1.96-1.93 5.11-1.9 7.03 0.0564 1.91 1.93 1.91 5.04 2e-3 6.98z"/>
        </g>`
        );
        this.services.API.addCommand({
            id: "livesync-plugin-dialog-ex",
            name: "Show customization sync dialog",
            checkCallback: (checking) => {
                if (!this.isThisModuleEnabled()) {
                    return false;
                }
                if (!checking) {
                    this.showPluginSyncModal();
                }
                return true;
            },
        });
        this.addRibbonIcon("custom-sync", $msg("cmdConfigSync.showCustomizationSync"), () => {
            this.showPluginSyncModal();
        }).addClass("livesync-ribbon-showcustom");
        eventHub.onEvent(EVENT_REQUEST_OPEN_PLUGIN_SYNC_DIALOG, () => this.showPluginSyncModal());
        // Run the scan which the skipped one-shot would have run before replicating.
        eventHub.onEvent(EVENT_COLLECT_CHANGES_FOR_CONTINUOUS, () => {
            fireAndForget(() => this._everyBeforeReplicate(false));
        });
    }

    private isStorageInsensitive(): boolean {
        return isCaseInsensitiveSelection(this.settings, this.services?.vault);
    }

    getFileCategory(
        filePath: string,
        includePluginEtc = this.useV2 && this.useSyncPluginEtc
    ): "CONFIG" | "THEME" | "SNIPPET" | "PLUGIN_MAIN" | "PLUGIN_ETC" | "PLUGIN_DATA" | "" {
        return (
            classifyCustomisationFile(filePath, {
                configDir: this.configDir,
                useV2: this.useV2,
                usePluginEtc: this.useSyncPluginEtc,
                includePluginEtc,
                insensitive: this.isStorageInsensitive(),
            })?.category ?? ""
        );
    }
    isTargetPath(filePath: string): boolean {
        // Idea non-filter option?
        return this.getFileCategory(filePath) != "";
    }
    isOwnedByConfigSync(path: string): boolean {
        return (
            this.isThisModuleEnabled() &&
            selectCustomisationOwner(path, {
                configDir: this.configDir,
                settings: this.settings,
                insensitive: this.isStorageInsensitive(),
            }) === "config"
        );
    }
    private async _everyOnDatabaseInitialized(showNotice: boolean) {
        if (!this.isThisModuleEnabled()) return true;
        try {
            this._log("Scanning customizations...");
            await this.scanAllConfigFiles(showNotice);
            this._log("Scanning customizations : done");
        } catch (ex) {
            this._log("Scanning customizations : failed");
            this._log(ex, LOG_LEVEL_VERBOSE);
        }
        return true;
    }
    async _everyBeforeReplicate(showNotice: boolean) {
        if (!this.isThisModuleEnabled()) return true;
        if (this.settings.autoSweepPlugins) {
            await this.scanAllConfigFiles(showNotice);
            return true;
        }
        return true;
    }
    async _everyOnResumeProcess(): Promise<boolean> {
        if (!this.isThisModuleEnabled()) return true;
        if (this._isMainSuspended()) {
            return true;
        }
        if (this.settings.autoSweepPlugins) {
            await this.scanAllConfigFiles(false);
        }
        this.periodicPluginSweepProcessor.enable(
            this.settings.autoSweepPluginsPeriodic && !this.settings.watchInternalFileChanges
                ? PERIODIC_PLUGIN_SWEEP * 1000
                : 0
        );
        return true;
    }
    _everyAfterResumeProcess(): Promise<boolean> {
        const q = activeDocument.querySelector(`.livesync-ribbon-showcustom`);
        q?.toggleClass("sls-hidden", !this.isThisModuleEnabled());
        return Promise.resolve(true);
    }
    private isCurrentPluginList(generation: number): boolean {
        return !this.unloaded && generation === this.pluginListGeneration && this.isThisModuleEnabled();
    }

    private resetPluginList(): void {
        this.pluginListGeneration++;
        this.pluginScanProcessor.clearPending();
        this.pluginList = [];
        this.loadedManifest_mTime.clear();
        pluginList.set(this.pluginList);
    }

    async reloadPluginList(showMessage: boolean) {
        if (this.unloaded) return;
        this.resetPluginList();
        await this.updatePluginList(showMessage);
    }
    async loadPluginData(path: FilePathWithPrefix): Promise<PluginDataExDisplay | false> {
        const wx = await this.localDatabase.getDBEntry(path, undefined, false, false);
        if (wx) {
            const data = deserialize(getDocDataAsArray(wx.data), {}) as PluginDataEx;
            const xFiles = [] as PluginDataExFile[];
            let missingHash = false;
            for (const file of data.files) {
                const work = { ...file, data: [] as string[] };
                if (!file.hash) {
                    // debugger;
                    const tempStr = getDocDataAsArray(work.data);
                    const hash = digestHash(tempStr);
                    file.hash = hash;
                    missingHash = true;
                }
                work.data = [file.hash];
                xFiles.push(work);
            }
            // Avoid writing back missing digests for excluded (`Ignore` or `Automatic`) V1 binders.
            if (missingHash && !this.isDatabaseEntryExcludedFromConfigSync(path)) {
                this._log(`Digest created for ${path} to improve checking`, LOG_LEVEL_VERBOSE);
                wx.data = serialize(data);
                fireAndForget(() => this.localDatabase.putDBEntry(createSavingEntryFromLoadedEntry(wx)));
            }
            return {
                ...data,
                documentPath: this.getPath(wx),
                files: xFiles,
            } satisfies PluginDataExDisplay;
        }
        return false;
    }

    pluginScanProcessor = new ConfigScanQueue<{ entry: AnyEntry; generation: number }>({
        process: async ({ entry: plugin, generation }) => {
            if (!this.isCurrentPluginList(generation)) return;
            try {
                if (this.useV2) {
                    if (!this.isDatabaseEntryExcludedFromConfigSync(plugin.path)) {
                        await this.migrateV1ToV2(false, plugin);
                    }
                    return;
                }
                const path = plugin.path || this.getPath(plugin);
                const oldEntry = this.pluginList.find((entry) => entry.documentPath == path);
                if (oldEntry && oldEntry.mtime == plugin.mtime) return;
                const pluginData = await this.loadPluginData(path);
                if (!this.isCurrentPluginList(generation)) return;
                if (pluginData) {
                    const newList = this.pluginList.filter((entry) => entry.documentPath != pluginData.documentPath);
                    newList.push(pluginData);
                    this.pluginList = newList;
                    pluginList.set(newList);
                }
            } catch (ex) {
                this._log(`Something happened at enumerating customization :${plugin.path}`, LOG_LEVEL_NOTICE);
                this._log(ex, LOG_LEVEL_VERBOSE);
            }
        },
        onProgress: (remaining) => {
            if (this.unloaded) return;
            pluginScanningCount.value = remaining;
            pluginIsEnumerating.set(remaining !== 0);
        },
    });

    filenameToUnifiedKey(path: string, termOverRide?: string, category = this.getFileCategory(path)) {
        const term = termOverRide || this.services.setting.getDeviceAndVaultName();
        const name =
            category == "CONFIG" || category == "SNIPPET"
                ? path.split("/").slice(-1)[0]
                : category == "PLUGIN_ETC"
                  ? path.split("/").slice(-2).join("/")
                  : path.split("/").slice(-2)[0];
        return `${ICXHeader}${term}/${category}/${name}.md` as FilePathWithPrefix;
    }

    filenameWithUnifiedKey(path: string, termOverRide?: string, category = this.getFileCategory(path)) {
        const term = termOverRide || this.services.setting.getDeviceAndVaultName();
        const relativePath = pathWithinConfigDirectory(path, this.configDir, this.isStorageInsensitive()) ?? path;
        const [folderOrFilename, item, member] = relativePath.split("/");
        const name = category === "CONFIG" ? folderOrFilename : item;
        const baseName = category === "CONFIG" || category === "SNIPPET" ? name : member;
        return `${ICXHeader}${term}/${category}/${name}%${baseName}` as FilePathWithPrefix;
    }

    unifiedKeyPrefixOfTerminal(termOverRide?: string) {
        const term = termOverRide || this.services.setting.getDeviceAndVaultName();
        return `${ICXHeader}${term}/` as FilePathWithPrefix;
    }

    parseUnifiedPath(unifiedPath: FilePathWithPrefix): {
        category: string;
        device: string;
        key: string;
        filename: string;
        pathV1: FilePathWithPrefix;
    } {
        const [device, category, ...rest] = stripAllPrefixes(unifiedPath).split("/");
        const relativePath = rest.join("/");
        const [key, filename] = relativePath.split("%");
        const pathV1 = (unifiedPath.split("%")[0] + ".md") as FilePathWithPrefix;
        return { device, category, key, filename, pathV1 };
    }

    loadedManifest_mTime = new Map<string, number>();

    async createPluginDataExFileV2(
        unifiedPathV2: FilePathWithPrefix,
        loaded?: LoadedEntry
    ): Promise<false | LoadedEntryPluginDataExFile> {
        const { category, key, filename, device } = this.parseUnifiedPath(unifiedPathV2);
        if (!loaded) {
            const d = await this.localDatabase.getDBEntry(unifiedPathV2);
            if (!d) {
                this._log(`The file ${unifiedPathV2} is not found`, LOG_LEVEL_VERBOSE);
                return false;
            }
            if (!isLoadedEntry(d)) {
                this._log(`The file ${unifiedPathV2} is not a note`, LOG_LEVEL_VERBOSE);
                return false;
            }
            loaded = d;
        }
        const confKey = `${categoryToFolder(category, device)}${key}`;
        const relativeFilename =
            `${categoryToFolder(category, "")}${category == "CONFIG" || category == "SNIPPET" ? "" : key + "/"}${filename}`.substring(
                1
            );
        const dataSrc = getDocData(loaded.data);
        const dataStart = dataSrc.indexOf(DUMMY_END);
        const memberBase64 = dataSrc.substring(dataStart + DUMMY_END.length);
        const file: LoadedEntryPluginDataExFile = {
            ...loaded,
            hash: "",
            // The V2 document is plain text. After its header, even a CSS or JSON member is stored as base64.
            // 'newnote' tells the comparison and apply paths to decode the original file bytes.
            datatype: "newnote",
            data: [memberBase64],
            filename: relativeFilename,
            displayName: filename,
        };
        if (filename == "manifest.json") {
            // Same as previously loaded
            if (this.loadedManifest_mTime.get(confKey) != file.mtime && pluginManifests.get(confKey) == undefined) {
                try {
                    const parsedManifest = JSON.parse(base64ToString(memberBase64)) as PluginManifest;
                    setManifest(confKey, parsedManifest);
                    this.pluginList
                        .filter((e) => e instanceof PluginDataExDisplayV2 && e.confKey == confKey)
                        .forEach((e) => (e as PluginDataExDisplayV2).applyLoadedManifest());
                    pluginList.set(this.pluginList);
                } catch (ex) {
                    this._log(
                        `The file ${loaded.path} seems to manifest, but could not be decoded as JSON`,
                        LOG_LEVEL_VERBOSE
                    );
                    this._log(ex, LOG_LEVEL_VERBOSE);
                }
                this.loadedManifest_mTime.set(confKey, file.mtime);
            } else {
                this.pluginList
                    .filter((e) => e instanceof PluginDataExDisplayV2 && e.confKey == confKey)
                    .forEach((e) => (e as PluginDataExDisplayV2).applyLoadedManifest());
                pluginList.set(this.pluginList);
            }
            // }
        }
        return file;
    }
    createPluginDataFromV2(unifiedPathV2: FilePathWithPrefix) {
        const { category, device, key, pathV1 } = this.parseUnifiedPath(unifiedPathV2);
        if (category == "") return;

        const ret: PluginDataExDisplayV2 = new PluginDataExDisplayV2({
            documentPath: pathV1,
            category: category,
            name: key,
            term: `${device}`,
            files: [],
            mtime: 0,
        });
        return ret;
    }

    updatingV2Count = 0;

    async updatePluginListV2(showMessage: boolean, unifiedFilenameWithKey: FilePathWithPrefix): Promise<void> {
        const generation = this.pluginListGeneration;
        const isCurrent = () => this.isCurrentPluginList(generation);
        try {
            this.updatingV2Count++;
            pluginV2Progress.set(this.updatingV2Count);
            // const unifiedFilenameWithKey = this.filenameWithUnifiedKey(updatedDocumentPath);
            const { pathV1 } = this.parseUnifiedPath(unifiedFilenameWithKey);

            await withLock(`config:catalogue:${pathV1}`, async () => {
                if (!isCurrent()) return;
                const oldEntry = this.pluginList.find((e) => e.documentPath == pathV1);
                let entry: PluginDataExDisplayV2 | undefined = undefined;

                if (!oldEntry || !(oldEntry instanceof PluginDataExDisplayV2)) {
                    const newEntry = this.createPluginDataFromV2(unifiedFilenameWithKey);
                    if (newEntry) {
                        entry = newEntry;
                    }
                } else if (oldEntry instanceof PluginDataExDisplayV2) {
                    entry = oldEntry;
                }
                if (!entry) return;
                const file = await this.createPluginDataExFileV2(unifiedFilenameWithKey);
                if (!isCurrent()) return;
                if (file) {
                    await entry.setFile(file);
                } else {
                    entry.deleteFile(unifiedFilenameWithKey);
                    if (entry.files.length == 0) {
                        this.pluginList = this.pluginList.filter((e) => e.documentPath != pathV1);
                    }
                }
                if (!isCurrent()) return;
                const newList = this.pluginList.filter((e) => e.documentPath != entry.documentPath);
                newList.push(entry);
                this.pluginList = newList;

                scheduleTask("updatePluginListV2", 100, () => {
                    pluginList.set(this.pluginList);
                });
            });
        } finally {
            this.updatingV2Count--;
            pluginV2Progress.set(this.updatingV2Count);
        }
    }

    async migrateV1ToV2(showMessage: boolean, entry: AnyEntry): Promise<void> {
        const v1Path = entry.path;
        if (this.isDatabaseEntryExcludedFromConfigSync(v1Path)) return;
        this._log(`Migrating ${entry.path} to V2`, showMessage ? LOG_LEVEL_NOTICE : LOG_LEVEL_INFO);
        if (entry.deleted) {
            this._log(`The entry ${v1Path} is already deleted`, LOG_LEVEL_VERBOSE);
            return;
        }
        if (!v1Path.endsWith(".md") && !v1Path.startsWith(ICXHeader)) {
            this._log(`The entry ${v1Path} is not a customisation sync binder`, LOG_LEVEL_VERBOSE);
            return;
        }
        if (v1Path.indexOf("%") !== -1) {
            this._log(`The entry ${v1Path} is already migrated`, LOG_LEVEL_VERBOSE);
            return;
        }
        const loadedEntry = await this.localDatabase.getDBEntry(v1Path);
        if (!loadedEntry) {
            this._log(`The entry ${v1Path} is not found`, LOG_LEVEL_VERBOSE);
            return;
        }

        const pluginData = deserialize(getDocDataAsArray(loadedEntry.data), {}) as PluginDataEx;
        const prefixPath = v1Path.slice(0, -".md".length) + "%";
        const category = pluginData.category;

        // Recheck enablement and exclusion before each V2 write so disabling Customisation Sync or changing
        // the item's mode mid-read stops migration before creating new V2 records.
        const canMigrate = () => this.isThisModuleEnabled() && !this.isDatabaseEntryExcludedFromConfigSync(v1Path);
        for (const f of pluginData.files) {
            const stripTable: Record<string, number> = {
                CONFIG: 0,
                THEME: 2,
                SNIPPET: 1,
                PLUGIN_MAIN: 2,
                PLUGIN_DATA: 2,
                PLUGIN_ETC: 2,
            };
            const deletePrefixCount = stripTable?.[category] ?? 1;
            const relativeFilename = f.filename.split("/").slice(deletePrefixCount).join("/");
            const v2Path = (prefixPath + relativeFilename) as FilePathWithPrefix;
            // console.warn(`Migrating ${v1Path} / ${relativeFilename} to ${v2Path}`);
            this._log(`Migrating ${v1Path} / ${relativeFilename} to ${v2Path}`, LOG_LEVEL_VERBOSE);
            const newId = await this.services.path.path2id(v2Path);
            // const buf =

            const data = createBlob([DUMMY_HEAD, DUMMY_END, ...getDocDataAsArray(f.data)]);

            const saving: SavingEntry = {
                ...loadedEntry,
                _rev: undefined,
                _id: newId,
                path: v2Path,
                data: data,
                datatype: "plain",
                type: "plain",
                children: [],
                eden: {},
            };
            if (!canMigrate()) {
                return;
            }
            const r = await this.core.localDatabase.putDBEntry(saving);
            if (!r || !r.ok) {
                return;
            }
            this._log(`Migrated ${v1Path} / ${f.filename} to ${v2Path}`, LOG_LEVEL_INFO);
        }
        if (pluginData.files.length === 0 || this.isDatabaseEntryExcludedFromConfigSync(v1Path)) {
            return;
        }
        // All V2 members were already written above; finish removing the legacy V1 binder unless the item became excluded.
        const deleted = await this.deleteConfigOnDatabaseCore(
            v1Path,
            false,
            (canonicalPath = v1Path) => !this.isDatabaseEntryExcludedFromConfigSync(canonicalPath)
        );
        if (deleted) {
            this._log(`Deleted ${v1Path} successfully`, LOG_LEVEL_INFO);
        } else if (!this.isDatabaseEntryExcludedFromConfigSync(v1Path)) {
            this._log(`Failed to delete ${v1Path}`, LOG_LEVEL_NOTICE);
        }
    }

    async updatePluginList(showMessage: boolean, updatedDocumentPath?: FilePathWithPrefix): Promise<void> {
        if (this.unloaded) return;
        if (!this.isThisModuleEnabled()) {
            this.resetPluginList();
            return;
        }
        const generation = this.pluginListGeneration;
        try {
            this.updatingV2Count++;
            pluginV2Progress.set(this.updatingV2Count);
            const updatedDocumentId = updatedDocumentPath ? await this.path2id(updatedDocumentPath) : "";
            const plugins = updatedDocumentPath
                ? this.localDatabase.findEntries(updatedDocumentId, updatedDocumentId + "\u{10ffff}", {
                      include_docs: true,
                      key: updatedDocumentId,
                      limit: 1,
                  })
                : this.localDatabase.findEntries(ICXHeader + "", `${ICXHeader}\u{10ffff}`, { include_docs: true });
            for await (const v of plugins) {
                if (!this.isCurrentPluginList(generation)) return;
                if (v.deleted || v._deleted) continue;
                if (v.path.indexOf("%") !== -1) {
                    fireAndForget(() => this.updatePluginListV2(showMessage, v.path));
                    continue;
                }

                const path = v.path || this.getPath(v);
                if (updatedDocumentPath && updatedDocumentPath != path) continue;
                if (this.useV2 && this.isDatabaseEntryExcludedFromConfigSync(path)) continue;
                this.pluginScanProcessor.enqueue({ entry: v, generation });
            }
        } finally {
            pluginIsEnumerating.set(false);
            this.updatingV2Count--;
            pluginV2Progress.set(this.updatingV2Count);
        }
        pluginIsEnumerating.set(false);
        // return entries;
    }
    async compareUsingDisplayData(dataA: IPluginDataExDisplay, dataB: IPluginDataExDisplay) {
        if (!canCompareCustomisationItems(dataA, dataB)) return false;
        const filename = dataA.files[0].filename;
        const loadFile = async (data: IPluginDataExDisplay) => {
            if (data instanceof PluginDataExDisplayV2) {
                return data.files[0];
            }
            // The legacy catalogue stores a hash in place of each file's contents. Recheck the filename in the binder.
            const loadDoc = await this.localDatabase.getDBEntry(data.documentPath);
            if (!loadDoc) return false;
            const pluginData = deserialize(getDocDataAsArray(loadDoc.data), {}) as PluginDataEx;
            if (comparableFilename(pluginData) !== filename) return false;
            const file = pluginData.files[0];
            const doc = { ...loadDoc, ...file, datatype: "newnote" } as LoadedEntryPluginDataExFile;
            return doc;
        };
        const fileA = await loadFile(dataA);
        const fileB = await loadFile(dataB);
        this._log(`Comparing: ${dataA.documentPath} <-> ${dataB.documentPath}`, LOG_LEVEL_VERBOSE);
        if (!fileA || !fileB || fileA.filename !== filename || fileB.filename !== filename) {
            this._log(
                `Could not load ${dataA.name} for comparison: ${!fileA ? dataA.term : ""}${!fileB ? dataB.term : ""}`,
                LOG_LEVEL_NOTICE
            );
            return false;
        }
        // parseUnifiedPath has already split the V2 key at '%'. Use the member's basename for the dialogue
        // and keep its full config-relative filename for the write.
        const displayFilename = filename.split("/").pop() as FilePath;
        if (filename.toLowerCase().endsWith(".json")) {
            return withLock(
                "config:merge-data",
                () =>
                    new Promise<boolean>((res) => {
                        this._log("Opening data-merging dialog", LOG_LEVEL_VERBOSE);
                        // const docs = [docA, docB];
                        const modal = new JsonResolveModal(
                            this.app,
                            displayFilename,
                            [fileA, fileB],
                            async (keep, result) => {
                                if (result == null) return res(false);
                                try {
                                    // An empty JSON result reapplies the local member, as in the original merge dialogue.
                                    res(await this.applyData(dataA, { filename, content: result || undefined }));
                                } catch (ex) {
                                    this._log("Could not apply merged file");
                                    this._log(ex, LOG_LEVEL_VERBOSE);
                                    res(false);
                                }
                            },
                            "Local",
                            `${dataB.term}`,
                            "B",
                            true,
                            true,
                            "Difference between local and remote"
                        );
                        modal.open();
                    })
            );
        } else {
            const dmp = new diff_match_patch();
            let docAData = getDocData(fileA.data);
            let docBData = getDocData(fileB.data);
            if (fileA?.datatype != "plain") {
                docAData = base64ToString(docAData);
            }
            if (fileB?.datatype != "plain") {
                docBData = base64ToString(docBData);
            }
            const diffMap = dmp.diff_linesToChars_(docAData, docBData);

            const diff = dmp.diff_main(diffMap.chars1, diffMap.chars2, false);
            dmp.diff_charsToLines_(diff, diffMap.lineArray);
            dmp.diff_cleanupSemantic(diff);
            const diffResult: diff_result = {
                left: { ...fileA, rev: "A", data: docAData },
                right: { ...fileB, rev: "B", data: docBData },
                diff: diff,
            };
            const modal = new ConflictResolveModal(this.app, displayFilename, diffResult, true, dataB.term);
            modal.open();
            // The shared conflict dialogue returns the revision to discard. 'Use Local' returns the peer revision.
            const discardedRev = await modal.waitForResult();
            let selected;
            if (discardedRev === diffResult.right.rev) {
                selected = fileA;
            } else if (discardedRev === diffResult.left.rev) {
                selected = fileB;
            } else {
                return false;
            }
            // The diff is rendered as text. Save the selected member's original contents, including an empty file.
            return await this.applyData(dataA, { filename, content: customisationFileContent(selected) });
        }
    }
    private async writeCustomisationFile(
        path: FilePath,
        content: string | ArrayBuffer,
        stat?: ConfigFileApplicationTarget["stat"]
    ) {
        if (!(await this.core.storageAccess.writeHiddenFileAuto(path, content, stat))) {
            throw new LiveSyncError(`Could not write customisation file: ${path}`);
        }
    }

    private async loadSetFiles(data: PluginDataExDisplayV2): Promise<LoadedEntryPluginDataExFile[]> {
        const prefix = data.documentPath.slice(0, -".md".length) + "%";
        const files: LoadedEntryPluginDataExFile[] = [];
        // The catalogue can still be loading when the user applies a set. Read all saved members before writing.
        // Member document IDs may be obfuscated. Match the selected device and item by their stored paths.
        const entries = this.localDatabase.findEntries(ICXHeader, `${ICXHeader}\u{10ffff}`, { include_docs: true });
        for await (const entry of entries) {
            if (entry.deleted || entry._deleted || !entry.path.startsWith(prefix)) continue;
            // Another separator makes the boundary between the set name and the filename ambiguous.
            if (entry.path.includes("%", prefix.length)) {
                continue;
            }
            const loaded = await this.localDatabase.getDBEntryFromMeta(entry);
            // A V1 binder such as Slate%Night.md shares its path shape with a V2 Markdown member.
            if (loaded && entry.path.endsWith(".md") && !getDocData(loaded.data).includes(DUMMY_END)) {
                continue;
            }
            const file = loaded && (await this.createPluginDataExFileV2(entry.path, loaded));
            if (!file) throw new LiveSyncError(`Could not load customisation file: ${entry.path}`);
            files.push(file);
        }
        return files;
    }

    private getSetApplicationLockKey(data: Pick<IPluginDataExDisplay, "category" | "name">): string {
        // Different source devices can write to the same receiving set. Identify the lock by its destination.
        const name = this.isStorageInsensitive() ? data.name.toLowerCase() : data.name;
        return `config:apply:${this.services.API.getAppID()}:${data.category}/${name}`;
    }

    private async applyUnlessSetBusy(data: IPluginDataExDisplay, apply: () => Promise<boolean>): Promise<boolean> {
        if (!isCustomisationSet(data.category)) {
            return apply();
        }
        return (await skipIfDuplicated(this.getSetApplicationLockKey(data), apply)) ?? false;
    }

    applyDataV2(data: PluginDataExDisplayV2): Promise<boolean> {
        return this.applyUnlessSetBusy(data, () => this.applyFilesV2(data));
    }

    private async applyFilesV2(data: PluginDataExDisplayV2): Promise<boolean> {
        const baseDir = this.configDir;
        try {
            const files = isCustomisationSet(data.category) ? await this.loadSetFiles(data) : [...data.files];
            if (files.length === 0) return false;
            const applyContent = createModificationHandler<
                ConfigFileApplicationTarget,
                LoadedEntryPluginDataExFile,
                string | ArrayBuffer | undefined,
                string | ArrayBuffer
            >({
                read: (target, file) =>
                    file.datatype === "plain"
                        ? this.core.storageAccess.readHiddenFileText(target.path)
                        : this.core.storageAccess.readHiddenFileBinary(target.path),
                onReadError: (ex, _path, file) => {
                    this._log(`Could not read the file ${file.filename}`, LOG_LEVEL_VERBOSE);
                    this._log(ex, LOG_LEVEL_VERBOSE);
                    return undefined;
                },
                decode: customisationFileContent,
                isSame: (oldData, content) => oldData !== undefined && isDocContentSame(oldData, content),
                write: (target, content) => this.writeCustomisationFile(target.path, content, target.stat),
            });
            for (const f of files) {
                const path = `${baseDir}/${f.filename}` as FilePath;
                const target: ConfigFileApplicationTarget = {
                    path,
                    stat: { mtime: f.mtime, ctime: f.ctime },
                };
                this._log(`Applying ${f.filename} of ${data.displayName || data.name}..`);
                await this.core.storageAccess.ensureDir(path);

                const result = await applyContent(target, f);
                if (result === "unchanged") {
                    this._log(`The file ${f.filename} is already up-to-date`, LOG_LEVEL_VERBOSE);
                    continue;
                }
                this._log(`Applied ${f.filename} of ${data.displayName || data.name}..`);
                await this.storeCustomisationFileV2(path, this.services.setting.getDeviceAndVaultName());
            }
        } catch (ex) {
            this._log(`Applying ${data.displayName || data.name}.. Failed`, LOG_LEVEL_NOTICE);
            this._log(ex, LOG_LEVEL_VERBOSE);
            return false;
        }
        return true;
    }
    applyData(data: IPluginDataExDisplay, compared?: ComparedFile): Promise<boolean> {
        return this.applyUnlessSetBusy(data, () => this.applySelectedFiles(data, compared));
    }

    private async applySelectedFiles(data: IPluginDataExDisplay, compared?: ComparedFile): Promise<boolean> {
        this._log(`Applying ${data.displayName || data.name}..`);
        const baseDir = this.configDir;
        try {
            // A catalogue refresh while the dialogue is open can change the selected item's members.
            if (compared && comparableFilename(data) !== compared.filename) return false;
            if (data instanceof PluginDataExDisplayV2) {
                if (compared?.content === undefined) return await this.applyFilesV2(data);
                const path = `${baseDir}/${compared.filename}` as FilePath;
                await this.core.storageAccess.ensureDir(path);
                await this.writeCustomisationFile(path, compared.content);
                await this.storeCustomisationFileV2(path, this.services.setting.getDeviceAndVaultName());
                return true;
            }
            if (!data.documentPath) throw new LiveSyncError("InternalError: Document path not exist");
            const dx = await this.localDatabase.getDBEntry(data.documentPath);
            if (dx == false) {
                throw new LiveSyncError("Not found on database");
            }
            const loadedData = deserialize(getDocDataAsArray(dx.data), {}) as PluginDataEx;
            if (!loadedData.files.length || (compared && comparableFilename(loadedData) !== compared.filename)) {
                return false;
            }
            for (const f of loadedData.files) {
                const path = `${baseDir}/${f.filename}` as FilePath;
                await this.core.storageAccess.ensureDir(path);
                await this.writeCustomisationFile(path, compared?.content ?? decodeBinary(f.data));
                this._log(`Applied ${f.filename} of ${data.displayName || data.name}`, LOG_LEVEL_VERBOSE);
            }
            const uPath = `${baseDir}/${loadedData.files[0].filename}` as FilePath;
            await this.storeCustomizationFiles(uPath);
            await this.updatePluginList(true, uPath);
            await delay(100);
            this._log(`Config ${data.displayName || data.name} has been applied`, LOG_LEVEL_NOTICE);
            if (data.category == "PLUGIN_DATA" || data.category == "PLUGIN_MAIN") {
                const pluginManager = getObsidianCommunityPluginManager(this.app);
                const pluginManifest = pluginManager.manifests.find(
                    (manifest) =>
                        pluginManager.enabledPlugins.has(manifest.id) &&
                        manifest.dir == `${baseDir}/plugins/${data.name}`
                );
                if (pluginManifest) {
                    this._log(
                        `Unloading plugin: ${pluginManifest.name}`,
                        LOG_LEVEL_NOTICE,
                        "plugin-reload-" + pluginManifest.id
                    );
                    await pluginManager.unloadPlugin(pluginManifest.id);
                    await pluginManager.loadPlugin(pluginManifest.id);
                    this._log(
                        `Plugin reloaded: ${pluginManifest.name}`,
                        LOG_LEVEL_NOTICE,
                        "plugin-reload-" + pluginManifest.id
                    );
                }
            } else if (data.category == "CONFIG") {
                this.services.appLifecycle.askRestart();
            }
            return true;
        } catch (ex) {
            this._log(`Applying ${data.displayName || data.name}.. Failed`);
            this._log(ex, LOG_LEVEL_VERBOSE);
            return false;
        }
    }
    async deleteData(data: PluginDataEx): Promise<boolean> {
        try {
            if (data.documentPath) {
                const delList = [];
                if (this.useV2) {
                    const deleteList = this.pluginList
                        .filter((e) => e.documentPath == data.documentPath)
                        .filter((e) => e instanceof PluginDataExDisplayV2)
                        .map((e) => e.files)
                        .flat();
                    for (const e of deleteList) {
                        delList.push(e.path);
                    }
                }
                delList.push(data.documentPath);
                const p = delList.map(async (e) => {
                    await this.deleteConfigOnDatabaseCore(e, false);
                    await this.updatePluginList(false, e);
                });
                await Promise.allSettled(p);
                // await this.deleteConfigOnDatabase(data.documentPath);
                // await this.updatePluginList(false, data.documentPath);
                this._log(
                    `Deleted: ${data.category}/${data.name} of ${data.category} (${delList.length} items)`,
                    LOG_LEVEL_NOTICE
                );
            }
            return true;
        } catch (ex) {
            this._log(`Failed to delete: ${data.documentPath}`, LOG_LEVEL_NOTICE);
            this._log(ex, LOG_LEVEL_VERBOSE);
            return false;
        }
    }
    async _anyModuleParsedReplicationResultItem(docs: PouchDB.Core.ExistingDocument<EntryDoc>) {
        if (!docs._id.startsWith(ICXHeader)) return false;
        if (this.isThisModuleEnabled()) {
            await this.updatePluginList(
                false,
                (docs as AnyEntry).path ? (docs as AnyEntry).path : this.getPath(docs as AnyEntry)
            );
        }
        if (this.isThisModuleEnabled() && this.core.settings.notifyPluginOrSettingUpdated) {
            if (!this.pluginDialog || (this.pluginDialog && !this.pluginDialog.isOpened())) {
                const fragment = createFragment((doc) => {
                    doc.createSpan(undefined, (a) => {
                        a.appendText(`Some configuration has been arrived, Press `);
                        a.appendChild(
                            a.createEl("a", undefined, (anchor) => {
                                anchor.text = "HERE";
                                anchor.addEventListener("click", () => {
                                    this.showPluginSyncModal();
                                });
                            })
                        );

                        a.appendText(` to open the config sync dialog , or press elsewhere to dismiss this message.`);
                    });
                });

                scheduleTask(UPDATED_CONFIGURATION_NOTICE_KEY, 1000, () => {
                    this.services.context.notices.show(UPDATED_CONFIGURATION_NOTICE_KEY, fragment, {
                        durationMs: 20_000,
                    });
                });
            }
        }
        return true;
    }
    _everyRealizeSettingSyncMode(): Promise<boolean> {
        if (!this.isThisModuleEnabled()) this.resetPluginList();
        // applySettings calls onResuming after this handler when synchronisation is active.
        // That handler scans and restarts the sweep; doing so here would scan twice.
        this.periodicPluginSweepProcessor?.disable();
        return Promise.resolve(true);
    }

    recentProcessedInternalFiles = [] as string[];
    async makeEntryFromFile(path: FilePath, requireCompletion = false): Promise<false | PluginDataExFile> {
        const stat = await this.core.storageAccess.statHidden(path);
        let version: string | undefined;
        let displayName: string | undefined;
        if (!stat) {
            return false;
        }
        const contentBin = await this.core.storageAccess.readHiddenFileBinary(path);
        let content: string[];
        try {
            content = await arrayBufferToBase64(contentBin);
            if (path.toLowerCase().endsWith("/manifest.json")) {
                const v = readString(new Uint8Array(contentBin));
                try {
                    const json: unknown = JSON.parse(v);
                    if (typeof json === "object" && json !== null) {
                        if ("version" in json) {
                            version = String(json.version);
                        }
                        if ("name" in json) {
                            displayName = String(json.name);
                        }
                    }
                } catch (ex) {
                    this._log(
                        `Configuration sync data: ${path} looks like manifest, but could not read the version`,
                        LOG_LEVEL_INFO
                    );
                    this._log(ex, LOG_LEVEL_VERBOSE);
                }
            }
        } catch (ex) {
            this._log(`The file ${path} could not be encoded`);
            this._log(ex, LOG_LEVEL_VERBOSE);
            if (requireCompletion) throw ex;
            return false;
        }
        const mtime = stat.mtime;
        return {
            filename: path.substring(this.configDir.length + 1),
            data: content,
            mtime,
            size: stat.size,
            version,
            displayName: displayName,
        };
    }

    async storeCustomisationFileV2(path: FilePath, term: string, _force = false) {
        return await this.storeCustomisationFileV2Core(path, term, false);
    }

    private async storeCustomisationFileV2Core(
        path: FilePath,
        term: string,
        requireCompletion: boolean
    ) {
        const vf = this.filenameWithUnifiedKey(path, term);
        const canSave = () => this.isOwnedByConfigSync(path);
        return await withLock(`plugin-${vf}`, async () => {
            if (!canSave()) return false;
            const prefixedFileName = vf;

            const id = await this.path2id(prefixedFileName);
            const stat = await this.core.storageAccess.statHidden(path);
            if (!stat) {
                if (!canSave() || !requireCompletion) return false;
                return await this.deleteConfigOnDatabaseCore(vf, true, canSave);
            }
            const mtime = stat.mtime;
            const content = await this.core.storageAccess.readHiddenFileBinary(path);
            const contentBlob = createBlob([DUMMY_HEAD, DUMMY_END, ...(await arrayBufferToBase64(content))]);
            // const contentBlob = createBlob(content);
            try {
                const old = await this.localDatabase.getDBEntryMeta(prefixedFileName, undefined, false);
                let saveData: SavingEntry;
                if (old === false) {
                    saveData = {
                        _id: id,
                        path: prefixedFileName,
                        data: contentBlob,
                        mtime,
                        ctime: mtime,
                        datatype: "plain",
                        size: contentBlob.size,
                        children: [],
                        deleted: false,
                        type: "plain",
                        eden: {},
                    };
                } else {
                    if (
                        !requireCompletion &&
                        this.services.path.isMarkedAsSameChanges(prefixedFileName, [old.mtime, mtime + 1]) == EVEN
                    ) {
                        this._log(
                            `STORAGE --> DB:${prefixedFileName}: (config) Skipped (Already checked the same)`,
                            LOG_LEVEL_DEBUG
                        );
                        return;
                    }
                    const docXDoc = await this.localDatabase.getDBEntryFromMeta(old, false, false);
                    if (docXDoc == false) {
                        throw new LiveSyncError("Could not load the document");
                    }
                    const dataSrc = getDocData(docXDoc.data);
                    const dataStart = dataSrc.indexOf(DUMMY_END);
                    const oldContent = dataSrc.substring(dataStart + DUMMY_END.length);
                    const oldContentArray = base64ToArrayBuffer(oldContent);
                    if (!old.deleted && (await isDocContentSame(oldContentArray, content))) {
                        if (!canSave()) return false;
                        this._log(
                            `STORAGE --> DB:${prefixedFileName}: (config) Skipped (the same content)`,
                            LOG_LEVEL_VERBOSE
                        );
                        this.services.path.markChangesAreSame(prefixedFileName, old.mtime, mtime + 1);
                        return true;
                    }
                    saveData = {
                        ...old,
                        data: contentBlob,
                        mtime,
                        size: contentBlob.size,
                        datatype: "plain",
                        children: [],
                        deleted: false,
                        type: "plain",
                    };
                }
                if (!canSave()) return false;
                const ret = await this.localDatabase.putDBEntry(saveData);
                if (requireCompletion && (!ret || !ret.ok))
                    throw new LiveSyncError(`Could not save customisation: ${path}`);
                this._log(`STORAGE --> DB:${prefixedFileName}: (config) Done`);
                fireAndForget(() => this.updatePluginListV2(false, this.filenameWithUnifiedKey(path)));
                return ret;
            } catch (ex) {
                this._log(`STORAGE --> DB:${prefixedFileName}: (config) Failed`);
                this._log(ex, LOG_LEVEL_VERBOSE);
                if (requireCompletion) throw ex;
                return false;
            }
        });
    }
    /**
     * Resolves V1 fixed plug-in/theme member paths using on-disk casing when case-insensitive matching
     * is active, so uppercase filenames (for example, `MAIN.JS`) on case-sensitive storage are not missed.
     */
    private async resolveV1FixedMemberTargets(
        parentPath: string,
        members: readonly string[],
        triggerPath: FilePath
    ): Promise<FilePath[]> {
        const insensitive = isCaseInsensitiveSelection(this.settings, this.services?.vault);
        if (!insensitive) {
            return members.map((member) => `${parentPath}/${member}` as FilePath);
        }
        const diskByLower = new Map<string, FilePath>();
        const triggerBasename = triggerPath.split("/").slice(-1)[0] ?? "";
        if (triggerBasename) {
            diskByLower.set(triggerBasename.toLowerCase(), triggerPath);
        }
        if (typeof this.app?.vault?.adapter?.list === "function") {
            const listed = await this.getFiles(parentPath, 0);
            for (const candidate of listed) {
                const candidateName = candidate.split("/").slice(-1)[0] ?? "";
                const lowered = candidateName.toLowerCase();
                if (lowered && !diskByLower.has(lowered)) {
                    diskByLower.set(lowered, candidate as FilePath);
                }
            }
        }
        return members.map((member) => diskByLower.get(member.toLowerCase()) ?? (`${parentPath}/${member}` as FilePath));
    }

    async storeCustomizationFiles(path: FilePath, termOverRide?: string) {
        return await this.storeCustomizationFilesCore(path, termOverRide, false);
    }

    private async storeCustomizationFilesCore(
        path: FilePath,
        termOverRide: string | undefined,
        requireCompletion: boolean
    ) {
        const term = termOverRide || this.services.setting.getDeviceAndVaultName();
        if (term == "") {
            this._log($msg("We have to configure the device name"), LOG_LEVEL_NOTICE);
            if (requireCompletion) throw new LiveSyncError("The device name is not configured");
            return;
        }
        if (this.useV2) {
            return await this.storeCustomisationFileV2Core(path, term, requireCompletion);
        }
        const vf = this.filenameToUnifiedKey(path, term);
        const canSave = () => this.isOwnedByConfigSync(path);

        return await withLock(`plugin-${vf}`, async () => {
            if (!canSave()) return false;
            const category = this.getFileCategory(path);
            let mtime = 0;
            let fileTargets = [] as FilePath[];
            // let savePath = "";
            const name =
                category == "CONFIG" || category == "SNIPPET"
                    ? path.split("/").reverse()[0]
                    : path.split("/").reverse()[1];
            const parentPath = path.split("/").slice(0, -1).join("/");
            const prefixedFileName = this.filenameToUnifiedKey(path, term);
            const id = await this.path2id(prefixedFileName);
            const dt: PluginDataEx = {
                category: category,
                files: [],
                name: name,
                mtime: 0,
                term: term,
            };
            // let scheduleKey = "";
            if (
                category == "CONFIG" ||
                category == "SNIPPET" ||
                category == "PLUGIN_ETC" ||
                category == "PLUGIN_DATA"
            ) {
                fileTargets = [path];
                if (category == "PLUGIN_ETC") {
                    dt.displayName = path.split("/").slice(-1).join("/");
                }
            } else if (category == "PLUGIN_MAIN") {
                fileTargets = await this.resolveV1FixedMemberTargets(parentPath, PLUGIN_MAIN_FILES, path);
            } else if (category == "THEME") {
                fileTargets = await this.resolveV1FixedMemberTargets(parentPath, THEME_FILES, path);
            }
            for (const target of fileTargets) {
                const data = await this.makeEntryFromFile(target, requireCompletion);
                if (data == false) {
                    this._log(`Config: skipped (Possibly is not exist): ${target} `, LOG_LEVEL_VERBOSE);
                    continue;
                }
                if (data.version) {
                    dt.version = data.version;
                }
                if (data.displayName) {
                    dt.displayName = data.displayName;
                }
                // Use average for total modified time.
                mtime = mtime == 0 ? data.mtime : (data.mtime + mtime) / 2;
                dt.files.push(data);
            }
            dt.mtime = mtime;

            // this._log(`Configuration saving: ${prefixedFileName}`);
            if (dt.files.length == 0) {
                this._log(`Nothing left: deleting.. ${path}`);
                if (!canSave()) return false;
                const deleted = await this.deleteConfigOnDatabaseCore(prefixedFileName, requireCompletion, canSave);
                if (!deleted) return false;
                await this.updatePluginList(false, prefixedFileName);
                return requireCompletion ? deleted : undefined;
            }

            const content = createTextBlob(serialize(dt));
            try {
                const old = await this.localDatabase.getDBEntryMeta(prefixedFileName, undefined, false);
                let saveData: SavingEntry;
                if (old === false) {
                    saveData = {
                        _id: id,
                        path: prefixedFileName,
                        data: content,
                        mtime,
                        ctime: mtime,
                        datatype: "newnote",
                        size: content.size,
                        children: [],
                        deleted: false,
                        type: "newnote",
                        eden: {},
                    };
                } else {
                    if (!requireCompletion && old.mtime == mtime) {
                        // this._log(`STORAGE --> DB:${prefixedFileName}: (config) Skipped (Same time)`, LOG_LEVEL_VERBOSE);
                        return true;
                    }
                    const oldC = await this.localDatabase.getDBEntryFromMeta(old, false, false);
                    if (oldC) {
                        const d = deserialize(getDocDataAsArray(oldC.data), {}) as PluginDataEx;
                        if (d.files.length == dt.files.length) {
                            const diffs = d.files
                                .map((previous) => ({
                                    prev: previous,
                                    curr: dt.files.find((e) => e.filename == previous.filename),
                                }))
                                .map(async (e) => {
                                    try {
                                        return await isDocContentSame(e.curr?.data ?? [], e.prev.data);
                                    } catch {
                                        return false;
                                    }
                                });
                            const isSame = (await Promise.all(diffs)).every((e) => e == true);
                            if (isSame && !old.deleted) {
                                if (!canSave()) return false;
                                this._log(
                                    `STORAGE --> DB:${prefixedFileName}: (config) Skipped (Same content)`,
                                    LOG_LEVEL_VERBOSE
                                );
                                return true;
                            }
                        }
                    }
                    saveData = {
                        ...old,
                        data: content,
                        mtime,
                        size: content.size,
                        datatype: "newnote",
                        children: [],
                        deleted: false,
                        type: "newnote",
                    };
                }
                if (!canSave()) return false;
                const ret = await this.localDatabase.putDBEntry(saveData);
                if (requireCompletion && (!ret || !ret.ok))
                    throw new LiveSyncError(`Could not save customisation: ${path}`);
                await this.updatePluginList(false, saveData.path);
                this._log(`STORAGE --> DB:${prefixedFileName}: (config) Done`);
                return ret;
            } catch (ex) {
                this._log(`STORAGE --> DB:${prefixedFileName}: (config) Failed`);
                this._log(ex, LOG_LEVEL_VERBOSE);
                if (requireCompletion) throw ex;
                return false;
            }
        });
    }
    private pendingOptionalSaves?: PendingConfigSaves<boolean>;

    private isFileExcludedFromConfigSync(path: string): boolean {
        const insensitive = this.isStorageInsensitive();
        const classification = classifyCustomisationFile(path, {
            configDir: this.configDir,
            useV2: this.useV2,
            usePluginEtc: this.useSyncPluginEtc,
            insensitive,
        });
        if (!classification) {
            return false;
        }
        return isCustomisationItemExcludedFromConfigSync(
            classification.key,
            this.settings.pluginSyncExtendedSetting,
            insensitive
        );
    }

    private isDatabaseEntryExcludedFromConfigSync(unifiedPath: FilePathWithPrefix): boolean {
        const itemKey = extractCustomisationItemKeyFromUnifiedPath(unifiedPath);
        if (!itemKey) {
            return false;
        }
        return isCustomisationItemExcludedFromConfigSync(
            itemKey,
            this.settings.pluginSyncExtendedSetting,
            this.isStorageInsensitive()
        );
    }

    async _processOptionalFileEventWithResult(
        path: FilePath,
        options?: OptionalFileEventOptions
    ): Promise<HandlerOutcome<void, string>> {
        if (!this.isOwnedByConfigSync(path)) return { kind: "not-applicable" };
        if (!this._isDatabaseReady()) return { kind: "veto", value: "database-not-ready" };
        const term = this.services.setting.getDeviceAndVaultName();
        if (!term) return { kind: "veto", value: "device-name-not-configured" };
        const stat = await this.core.storageAccess.statHidden(path);
        if (stat && stat.type !== "file") return { kind: "not-applicable" };

        // V1 saves a complete file group; V2 persists each file separately.
        const key = this.useV2 ? this.filenameWithUnifiedKey(path, term) : this.filenameToUnifiedKey(path, term);
        this.pendingOptionalSaves ??= new PendingConfigSaves();
        const saved = await this.pendingOptionalSaves.enqueue(
            key,
            async () => (await this.storeCustomizationFilesCore(path, term, true)) !== false,
            options?.whenFlushRequested
        );
        if (!saved || !this.isOwnedByConfigSync(path)) {
            return { kind: "not-applicable" };
        }
        return { kind: "completed" };
    }

    async _anyProcessOptionalFileEvent(path: FilePath): Promise<boolean> {
        return await this.watchVaultRawEventsAsync(path);
    }

    async watchVaultRawEventsAsync(path: FilePath) {
        if (!this._isMainReady()) return false;
        if (this._isMainSuspended()) return false;
        if (!this.isOwnedByConfigSync(path)) {
            if (this.isThisModuleEnabled()) {
                this._log(`Customization file skipped: ${path}`, LOG_LEVEL_VERBOSE);
            }
            // This file could be handled by the other module.
            return false;
        }
        const stat = await this.core.storageAccess.statHidden(path);
        // Make sure that target is a file.
        if (stat && stat.type != "file") return false;
        // this._log(`Customization file detected: ${path}`, LOG_LEVEL_VERBOSE);
        const storageMTime = ~~(((stat && stat.mtime) || 0) / 1000);
        const key = `${path}-${storageMTime}`;
        if (this.recentProcessedInternalFiles.contains(key)) {
            // If recently processed, it may caused by self.
            // return true to prevent pass the event to the next.
            return true;
        }
        this.recentProcessedInternalFiles = [key, ...this.recentProcessedInternalFiles].slice(0, 100);
        // To prevent saving half-collected file sets.
        const keySchedule = this.filenameToUnifiedKey(path);
        scheduleTask(keySchedule, 100, async () => {
            if (!this.isOwnedByConfigSync(path)) return;
            await this.storeCustomizationFiles(path);
        });
        // Okay, it may handled after 100ms.
        // This was my own job.
        return true;
    }

    async scanAllConfigFiles(showMessage: boolean) {
        await shareRunningResult("scanAllConfigFiles", async () => {
            const logLevel = showMessage ? LOG_LEVEL_NOTICE : LOG_LEVEL_INFO;
            this._log("Scanning customizing files.", logLevel, "scan-all-config");
            const term = this.services.setting.getDeviceAndVaultName();
            if (term == "") {
                this._log($msg("We have to configure the device name"), LOG_LEVEL_NOTICE);
                return;
            }
            const filesAll = await this.scanInternalFiles();
            if (this.useV2) {
                const filesAllUnified = filesAll
                    .filter((e) => this.isTargetPath(e))
                    .map((e) => [this.filenameWithUnifiedKey(e, term), e] as [FilePathWithPrefix, FilePath]);
                const localFileMap = new Map(filesAllUnified.map((e) => [e[0], e[1]]));
                const prefix = this.unifiedKeyPrefixOfTerminal(term);
                const entries = this.localDatabase.findEntries(prefix + "", `${prefix}\u{10ffff}`, {
                    include_docs: true,
                });
                const databaseEntries: { _id: string; path: FilePathWithPrefix }[] = [];
                for await (const item of entries) {
                    if (item.path.indexOf("%") === -1 && !this.isDatabaseEntryExcludedFromConfigSync(item.path)) {
                        databaseEntries.push(item);
                    }
                }
                await withScope({ term, localFileMap }, async (scope) => {
                    await forEachInScope(scope, databaseEntries, { concurrency: 10 }, async (item, ctx) => {
                        try {
                            const unifiedFilenameWithKey = `${item._id}` as FilePathWithPrefix;
                            const localPath = ctx.value.localFileMap.get(unifiedFilenameWithKey);
                            if (localPath) {
                                if (!this.isFileExcludedFromConfigSync(localPath)) {
                                    await this.storeCustomisationFileV2(localPath, ctx.value.term);
                                }
                                ctx.value.localFileMap.delete(unifiedFilenameWithKey);
                            } else if (!this.isDatabaseEntryExcludedFromConfigSync(item.path)) {
                                await this.deleteConfigOnDatabase(unifiedFilenameWithKey);
                            }
                        } catch (ex) {
                            this._log(`scanAllConfigFiles - Error: ${item._id}`, LOG_LEVEL_VERBOSE);
                            this._log(ex, LOG_LEVEL_VERBOSE);
                        }
                    });
                    await forEachInScope(scope, localFileMap.values(), { concurrency: 10 }, async (filePath, ctx) => {
                        if (this.isFileExcludedFromConfigSync(filePath)) {
                            return;
                        }
                        try {
                            await this.storeCustomisationFileV2(filePath, ctx.value.term);
                        } catch (ex) {
                            this._log(`scanAllConfigFiles - Error: ${filePath}`, LOG_LEVEL_VERBOSE);
                            this._log(ex, LOG_LEVEL_VERBOSE);
                        }
                    });
                });
                fireAndForget(() => this.updatePluginList(false));
            } else {
                const files = filesAll
                    .filter((e) => this.isTargetPath(e))
                    .map((e) => ({ key: this.filenameToUnifiedKey(e), file: e }));
                const virtualPathsOfLocalFiles = [...new Set(files.map((e) => e.key))];
                const filesOnDB = (
                    (
                        await this.localDatabase.allDocsRaw({
                            startkey: ICXHeader + "",
                            endkey: `${ICXHeader}\u{10ffff}`,
                            include_docs: true,
                        })
                    ).rows.map((e) => e.doc) as InternalFileEntry[]
                ).filter((e) => !e.deleted);
                let deleteCandidate = filesOnDB
                    .map((e) => this.getPath(e))
                    .filter((e) => e.startsWith(`${ICXHeader}${term}/`) && !this.isDatabaseEntryExcludedFromConfigSync(e));
                for (const vp of virtualPathsOfLocalFiles) {
                    const p = files.find((e) => e.key == vp)?.file;
                    if (!p) {
                        this._log(`scanAllConfigFiles - File not found: ${vp}`, LOG_LEVEL_VERBOSE);
                        continue;
                    }
                    if (!this.isFileExcludedFromConfigSync(p)) {
                        await this.storeCustomizationFiles(p);
                    }
                    deleteCandidate = deleteCandidate.filter((e) => e != vp);
                }
                for (const vp of deleteCandidate) {
                    if (this.isDatabaseEntryExcludedFromConfigSync(vp)) {
                        continue;
                    }
                    await this.deleteConfigOnDatabase(vp);
                }
                fireAndForget(() => this.updatePluginList(false));
            }
        });
    }

    async deleteConfigOnDatabase(prefixedFileName: FilePathWithPrefix, _forceWrite = false) {
        return await this.deleteConfigOnDatabaseCore(
            prefixedFileName,
            false,
            (canonicalPath = prefixedFileName) =>
                this.isThisModuleEnabled() && !this.isDatabaseEntryExcludedFromConfigSync(canonicalPath)
        );
    }

    private async deleteConfigOnDatabaseCore(
        prefixedFileName: FilePathWithPrefix,
        requireCompletion: boolean,
        canDelete?: (canonicalPath?: FilePathWithPrefix) => boolean
    ) {
        // const id = await this.path2id(prefixedFileName);
        const mtime = new Date().getTime();
        return await withLock("file-x-" + prefixedFileName, async () => {
            try {
                if (canDelete && !canDelete(prefixedFileName)) {
                    return false;
                }
                const old = (await this.localDatabase.getDBEntryMeta(prefixedFileName, undefined, false)) as
                    | InternalFileEntry
                    | false;
                // Recheck against the stored canonical path after reading metadata: callers such as V2 scans
                // may pass a case-folded `_id`, and item mode or enablement can change during the async read.
                const resolvedPath = old !== false ? (old.path || this.getPath(old)) : prefixedFileName;
                if (canDelete && !canDelete(resolvedPath)) {
                    return false;
                }
                let saveData: InternalFileEntry;
                if (old === false) {
                    this._log(`STORAGE -x> DB:${prefixedFileName}: (config) already deleted (Not found on database)`);
                    return true;
                } else {
                    if (old.deleted) {
                        this._log(`STORAGE -x> DB:${prefixedFileName}: (config) already deleted`);
                        return true;
                    }
                    saveData = {
                        ...old,
                        mtime,
                        size: 0,
                        children: [],
                        deleted: true,
                        type: "newnote",
                    };
                }
                const result = await this.localDatabase.putRaw(saveData);
                if (!result.ok) throw new LiveSyncError(`Could not delete customisation: ${prefixedFileName}`);
                await this.updatePluginList(false, prefixedFileName);
                this._log(`STORAGE -x> DB:${prefixedFileName}: (config) Done`);
                return true;
            } catch (ex) {
                this._log(`STORAGE -x> DB:${prefixedFileName}: (config) Failed`);
                this._log(ex, LOG_LEVEL_VERBOSE);
                if (requireCompletion) throw ex;
                return false;
            }
        });
    }

    async scanInternalFiles(): Promise<FilePath[]> {
        const filenames = (await this.getFiles(this.configDir, 2))
            .filter((e) => e.startsWith("."))
            .filter((e) => !e.startsWith(".trash"));
        return filenames as FilePath[];
    }

    _anyGetOptionalConflictCheckMethod(path: FilePathWithPrefix): Promise<boolean | "newer"> {
        if (isPluginMetadata(path)) {
            return Promise.resolve("newer");
        }
        if (isCustomisationSyncMetadata(path)) {
            return Promise.resolve("newer");
        }
        return Promise.resolve(false);
    }

    private _allSuspendExtraSync(): Promise<boolean> {
        if (this.core.settings.usePluginSync || this.core.settings.autoSweepPlugins) {
            this._log(
                "Customisation sync have been temporarily disabled. Please enable them after the fetching, if you need them.",
                LOG_LEVEL_NOTICE
            );
            this.core.settings.usePluginSync = false;
            this.core.settings.autoSweepPlugins = false;
        }
        this.resetPluginList();
        return Promise.resolve(true);
    }

    private async _allConfigureOptionalSyncFeature(mode: OptionalSyncFeatureMode) {
        await this.configureHiddenFileSync(mode);
        return true;
    }
    async configureHiddenFileSync(mode: OptionalSyncFeatureMode) {
        if (mode == "DISABLE") {
            await this.core.services.setting.applyPartial(
                {
                    usePluginSync: false,
                },
                true
            );
            return;
        }

        if (mode == "CUSTOMIZE") {
            if (!this.services.setting.getDeviceAndVaultName()) {
                let name = await this.core.confirm.askString(
                    $msg("Device name"),
                    $msg("Please set this device name"),
                    `desktop`
                );
                if (!name) {
                    if (Platform.isAndroidApp) {
                        name = "android-app";
                    } else if (Platform.isIosApp) {
                        name = "ios";
                    } else if (Platform.isMacOS) {
                        name = "macos";
                    } else if (Platform.isMobileApp) {
                        name = "mobile-app";
                    } else if (Platform.isMobile) {
                        name = "mobile";
                    } else if (Platform.isSafari) {
                        name = "safari";
                    } else if (Platform.isDesktop) {
                        name = "desktop";
                    } else if (Platform.isDesktopApp) {
                        name = "desktop-app";
                    } else {
                        name = "unknown";
                    }
                    name = name + Math.random().toString(36).slice(-4);
                }
                this.services.setting.setDeviceAndVaultName(name);
            }
            await this.core.services.setting.applyPartial(
                {
                    usePluginSync: true,
                    useAdvancedMode: true,
                },
                true
            );
            await this.scanAllConfigFiles(true);
        }
    }

    async getFiles(path: string, lastDepth: number) {
        if (lastDepth == -1) return [];
        let w: ListedFiles;
        try {
            w = await this.app.vault.adapter.list(path);
        } catch (ex) {
            this._log(`Could not traverse(ConfigSync):${path}`, LOG_LEVEL_INFO);
            this._log(ex, LOG_LEVEL_VERBOSE);
            return [];
        }
        let files = [...w.files];
        for (const v of w.folders) {
            files = files.concat(await this.getFiles(v, lastDepth - 1));
        }
        return files;
    }
    override onBindFunction(core: LiveSyncCore, services: InjectableServiceHub): void {
        services.fileProcessing.processOptionalFileEvent.addHandler(this._anyProcessOptionalFileEvent.bind(this));
        services.fileProcessing.processOptionalFileEventWithResult?.addHandler(
            this._processOptionalFileEventWithResult.bind(this)
        );
        services.conflict.getOptionalConflictCheckMethod.addHandler(this._anyGetOptionalConflictCheckMethod.bind(this));
        services.replication.processVirtualDocument.addHandler(this._anyModuleParsedReplicationResultItem.bind(this));
        services.setting.onRealiseSetting.addHandler(this._everyRealizeSettingSyncMode.bind(this));
        services.appLifecycle.onResuming.addHandler(this._everyOnResumeProcess.bind(this));
        services.appLifecycle.onResumed.addHandler(this._everyAfterResumeProcess.bind(this));
        services.replication.onBeforeReplicate.addHandler(this._everyBeforeReplicate.bind(this));
        services.databaseEvents.onDatabaseInitialised.addHandler(this._everyOnDatabaseInitialized.bind(this));
        services.setting.suspendExtraSync.addHandler(this._allSuspendExtraSync.bind(this));
        services.setting.enableOptionalFeature.addHandler(this._allConfigureOptionalSyncFeature.bind(this));
        services.vault?.isTargetFileInExtra?.addHandler((file) =>
            Promise.resolve(this.isOwnedByConfigSync(typeof file === "string" ? file : stripAllPrefixes(file.path)))
        );
    }
}
