import {
    computed,
    reactive,
    reactiveSource,
    type ReactiveSource,
    type ReactiveValue,
} from "octagonal-wheels/dataobject/reactive";
import {
    LOG_LEVEL_DEBUG,
    LOG_LEVEL_INFO,
    LOG_LEVEL_VERBOSE,
    PREFIXMD_LOGFILE,
    REMOTE_P2P,
    type LOG_LEVEL,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { scheduleTask } from "octagonal-wheels/concurrency/task";
import { createOwnedResource, type OwnedResource } from "octagonal-wheels/resource";
import { fireAndForget, isDirty, throttle } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import {
    chunkFetchCounts,
    pluginScanningCount,
    hiddenFilesEventCount,
    hiddenFilesProcessingCount,
    type LogEntry,
    logMessages,
} from "@vrtmrz/livesync-commonlib/compat/mock_and_interop/stores";
import {
    EVENT_FILE_RENAMED,
    EVENT_LAYOUT_READY,
    EVENT_LEAF_ACTIVE_CHANGED,
    EVENT_ON_UNRESOLVED_ERROR,
    eventHub,
} from "@/common/events.ts";
import { AbstractObsidianModule } from "@/modules/AbstractObsidianModule.ts";
import { addIcon, debounce, normalizePath, Notice, stringifyYaml, type WorkspaceLeaf } from "@/deps.ts";
import { LOG_LEVEL_NOTICE, setGlobalLogFunction } from "octagonal-wheels/common/logger";
import { LogPaneView, VIEW_TYPE_LOG } from "./Log/LogPaneView.ts";
import { withLock } from "octagonal-wheels/concurrency/lock";
import { $msg } from "@/common/translation";
import { P2PLogCollector } from "@vrtmrz/livesync-commonlib/compat/replication/trystero/P2PLogCollector";
import { EVENT_P2P_DIAGNOSTIC, type P2PDiagnosticEvent } from "@vrtmrz/livesync-commonlib/p2p";
import { formatP2PDiagnosticLog, P2P_DIAGNOSTIC_LOG_KEY } from "./P2PDiagnosticDisplay.ts";
import { EVENT_SETTING_SAVED } from "@vrtmrz/livesync-commonlib/compat/events/coreEvents";
import { REMOTE_REQUEST_ACTIVITY_MINIMUM_VISIBLE_MS, getTrackedRequestCount } from "./RemoteActivityStatus.ts";
import {
    createChunkFetchCounterLabel,
    createMinimumVisibleActivityCount,
    createPaddedCounterLabel,
} from "./StatusBarDisplay.ts";
import { createFastForwardCheckedChangesDisplay, projectReplicationStatusLabel } from "./ReplicationStatusLabel.ts";
import { createP2PProgressDisplay, selectReplicationStatus } from "./P2PStatusLabel.ts";
import {
    createStatusBarRenderer,
    createStatusLineRenderer,
    type StatusBarPart,
    type StatusBarRenderer,
} from "./StatusBarRenderer.ts";
import {
    CONFLICT_PRESENT_ICON,
    FILE_BATCHED_ICON,
    FILE_COMPATIBILITY_WARNING_ICON,
    FILE_EXCLUDED_ICON,
    FILE_PENDING_ICON,
    FILE_PROCESSING_ICON,
    MESSAGE_WARNING_ICON,
    NETWORK_ERROR_ICON,
    QUEUE_CHUNK_INITIAL_ICON,
    QUEUE_CHUNK_RETRYING_ICON,
    QUEUE_CONFLICT_PROCESSING_ICON,
    QUEUE_DATABASE_ICON,
    QUEUE_HIDDEN_FILES_ICON,
    QUEUE_PLUGIN_SCAN_ICON,
    QUEUE_REPLICATION_ICON,
    QUEUE_STORAGE_ICON,
    FILE_PLATFORM_WINDOWS_ICON,
    FILE_PLATFORM_DARWIN_ICON,
    FILE_PLATFORM_ANDROID_ICON,
} from "./statusIcons.ts";
import { projectSyncModeLabel } from "./syncModeLabel.ts";
import { projectOutgoingStatusPart } from "./outgoingStatusLabel.ts";
import type { LiveSyncCore } from "@/main.ts";
import { LiveSyncError } from "@vrtmrz/livesync-commonlib/compat/common/LSError";
import { isValidPath } from "@/common/utils.ts";
import {
    isValidFilenameInAndroid,
    isValidFilenameInDarwin,
    isValidFilenameInWidows,
} from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import {
    MARK_LOG_NETWORK_ERROR,
    MARK_LOG_SEPARATOR,
    type LogFunction,
} from "@vrtmrz/livesync-commonlib/compat/services/lib/logUtils";
import { NetworkWarningStyles } from "@vrtmrz/livesync-commonlib/compat/common/models/setting.const";
import { compatGlobal } from "@vrtmrz/livesync-commonlib/compat/common/coreEnvFunctions";
import { generateReport } from "./ModuleLog/diagnostics/reportTool.ts";
import {
    ANDROID_LINUX_PATH_COMPONENT_UTF8_WARNING_BOUNDARY,
    findPathComponentsExceedingUtf8Limit,
} from "./ModuleLog/diagnostics/pathCompatibility.ts";

// This module cannot be a core module because it depends on the Obsidian UI.

function createBufferedLog(entries: ReactiveSource<LogEntry[]>) {
    return (message: unknown, level?: number, key?: string) => {
        const messageX =
            message instanceof Error
                ? new LiveSyncError("[Error Logged]: " + message.message, { cause: message })
                : typeof message === "string"
                  ? message
                  : JSON.stringify(message);
        const entry = { message: messageX, level, key } as LogEntry;
        entries.value = [...entries.value, entry];
    };
}

// Not called during normal operation; retained as a fallback for logs emitted after the plug-in unloads.
function logToConsole(message: unknown, level?: number, key?: string) {
    console.debug({ message, level, key });
}

// Legacy Logger calls use this shared buffer; service logs use their owner's buffer.
const recentGlobalLogEntries = reactiveSource<LogEntry[]>([]);
setGlobalLogFunction(createBufferedLog(recentGlobalLogEntries));
// Keep the recent logs in memory for display, but also keep a longer history in logForDump for when the user wants to see more logs.
// logForDump is not reactive and is only used for dumping logs when requested, while recentLogs is reactive and is used for displaying logs in the UI.
const logForDump = [] as string[];

function addLog(log: string) {
    logForDump.push(log);
    while (logForDump.length > 1000) {
        logForDump.shift();
    }
}

// Display log is kept separate from the full log history to optimize performance and memory usage.
// And debounce the updates to the display log to avoid excessive UI updates when there are many log entries in a short time.
const logForDisplay = [] as string[];

const updateLogMessage = debounce(() => {
    logMessages.value = [...logForDisplay];
}, 25);
function addDisplayLog(log: string) {
    logForDisplay.push(log);
    while (logForDisplay.length > 200) {
        logForDisplay.shift();
    }
    updateLogMessage();
}

const redactPatterns = [/PBKDF2 salt \(Security Seed\):.*$/];
function redactLog(log: string) {
    let redactedLog = log;
    for (const pattern of redactPatterns) {
        redactedLog = redactedLog.replace(pattern, (match) => {
            return match.split(":")[0] + ": [REDACTED]";
        });
    }
    return redactedLog;
}

// logStore.intercept(e => e.slice(Math.min(e.length - 200, 0)));

const showDebugLog = false;
export const MARK_DONE = "\u{2009}\u{2009}";

type ActiveFileStatus = { kind: "none"; message: "" } | { kind: "excluded" | "warning"; message: string };

export class ModuleLog extends AbstractObsidianModule {
    /** The host releases log display subscriptions after the complete asynchronous unload. */
    logResource!: OwnedResource<LogFunction>;
    private readonly recentLogEntries = reactiveSource<LogEntry[]>([]);
    private readonly displayLogEntries = () => {
        if (this.recentLogEntries.value.length === 0) return;
        const entries = [...this.recentLogEntries.value];
        this.recentLogEntries.value = [];
        entries.forEach((entry) => this.__addLog(entry.message, entry.level, entry.key));
    };

    statusBar?: HTMLElement;

    statusDiv?: HTMLElement;
    statusLine?: HTMLDivElement;
    logMessage?: HTMLDivElement;
    logHistory?: HTMLDivElement;
    messageArea?: HTMLDivElement;

    statusBarRenderer?: StatusBarRenderer;
    statusLineRenderer?: StatusBarRenderer;
    statusBarLabels!: ReactiveValue<{
        message: string;
        status: string;
        parts: readonly StatusBarPart[];
        statusBarParts: readonly StatusBarPart[];
    }>;
    statusLog = reactiveSource("");
    activeFileStatus = reactiveSource<ActiveFileStatus>({ kind: "none", message: "" });
    private readonly hideFileWarningNoticeSetting = reactiveSource(false);
    notifies: { [key: string]: { count: number } } = {};
    p2pLogCollector = new P2PLogCollector(this.services.context.events);

    observeForLogs() {
        const registerDisplay = <T extends { dispose(): void }>(display: T): T => {
            this.services.API.registerCleanup(() => display.dispose());
            return display;
        };
        const labelReplication = registerDisplay(
            createPaddedCounterLabel(this.services.replication.replicationResultCount, QUEUE_REPLICATION_ICON)
        );
        const labelDBCount = registerDisplay(
            createPaddedCounterLabel(this.services.replication.databaseQueueCount, QUEUE_DATABASE_ICON)
        );
        const labelStorageCount = registerDisplay(
            createPaddedCounterLabel(this.services.replication.storageApplyingCount, QUEUE_STORAGE_ICON)
        );
        const labelChunkCount = registerDisplay(createChunkFetchCounterLabel(chunkFetchCounts));
        const labelPluginScanCount = registerDisplay(
            createPaddedCounterLabel(pluginScanningCount, QUEUE_PLUGIN_SCAN_ICON)
        );
        const labelConflictProcessCount = registerDisplay(
            createPaddedCounterLabel(this.services.conflict.conflictProcessQueueCount, QUEUE_CONFLICT_PROCESSING_ICON)
        );
        const hiddenFilesCount = reactive(() => hiddenFilesEventCount.value - hiddenFilesProcessingCount.value);
        const labelHiddenFilesCount = registerDisplay(
            createPaddedCounterLabel(hiddenFilesCount, QUEUE_HIDDEN_FILES_ICON)
        );
        const queueCountLabelX = reactive(() => {
            return `${labelReplication.value}${labelDBCount.value}${labelStorageCount.value}${labelChunkCount.value}${labelPluginScanCount.value}${labelHiddenFilesCount.value}${labelConflictProcessCount.value}`;
        });
        const queueCountLabel = () => queueCountLabelX.value;

        const trackedRequestCount = reactive(() => {
            return getTrackedRequestCount(this.services.API.requestCount.value, this.services.API.responseCount.value);
        });
        const displayedTrackedRequestCount = registerDisplay(
            createMinimumVisibleActivityCount(trackedRequestCount, REMOTE_REQUEST_ACTIVITY_MINIMUM_VISIBLE_MS)
        );

        const requestingStatLabel = computed(() => {
            return {
                remoteOperationCount: Math.max(0, this.services.replicator.boundedRemoteActivityCount.value),
                trackedRequestCount: displayedTrackedRequestCount.value,
            };
        });

        const fastForwardCount = registerDisplay(
            createFastForwardCheckedChangesDisplay(this.services.replicator.replicationStatics)
        );
        const p2pProgress = registerDisplay(createP2PProgressDisplay(this.p2pLogCollector.p2pReplicationStats));
        const p2pIsPrimary = reactiveSource(this.settings.remoteType === REMOTE_P2P);
        const syncModeLabel = reactiveSource(projectSyncModeLabel(this.settings));
        const hideFileWarningNotice = this.hideFileWarningNoticeSetting;
        hideFileWarningNotice.value = this.settings.hideFileWarningNotice;
        hideFileWarningNotice.onChanged(() => this.updateMessageArea());
        this.services.API.registerCleanup(
            this.services.context.events.onEvent(EVENT_SETTING_SAVED, (settings) => {
                p2pIsPrimary.value = settings.remoteType === REMOTE_P2P;
                syncModeLabel.value = projectSyncModeLabel(settings);
                hideFileWarningNotice.value = settings.hideFileWarningNotice;
            })
        );
        this.services.API.registerCleanup(() => this.p2pLogCollector.dispose());
        const replicationStatLabel = computed(() =>
            projectReplicationStatusLabel(
                this.services.replicator.replicationStatics.value,
                requestingStatLabel(),
                fastForwardCount.value
            )
        );
        const labelProc = registerDisplay(
            createPaddedCounterLabel(this.services.fileProcessing.processing, FILE_PROCESSING_ICON)
        );
        const labelPend = registerDisplay(
            createPaddedCounterLabel(this.services.fileProcessing.pendingFiles, FILE_PENDING_ICON)
        );
        const labelInBatchDelay = registerDisplay(
            createPaddedCounterLabel(this.services.fileProcessing.batched, FILE_BATCHED_ICON)
        );
        const waitingLabel = computed(() => {
            return `${labelProc.value}${labelPend.value}${labelInBatchDelay.value}`;
        });
        const counterPart = (key: string, mark: string, value: number | undefined): StatusBarPart[] =>
            value === undefined ? [] : [{ key, text: " " + mark, value }];
        const unresolvedConflicts = this.services.conflict.unresolvedConflictCount;
        const statusLineLabel = computed(() => {
            const { primary: replication, auxiliary: p2p } = selectReplicationStatus(
                replicationStatLabel(),
                p2pProgress.value,
                p2pIsPrimary.value
            );
            const queued = queueCountLabel();
            const waiting = waitingLabel();
            const syncMode = syncModeLabel.value;
            const outgoing = projectOutgoingStatusPart({
                hasSyncModeBadge: syncMode !== undefined,
                state: this.services.replicator.outgoingStatus.value,
                processing: this.services.fileProcessing.processing.value,
                totalQueued: this.services.fileProcessing.totalQueued.value,
                batched: this.services.fileProcessing.batched.value,
            });
            const conflictCount = unresolvedConflicts.value;
            const conflicts =
                conflictCount !== undefined && conflictCount > 0
                    ? {
                          key: "conflicts",
                          text: CONFLICT_PRESENT_ICON,
                          value: conflictCount,
                      }
                    : undefined;
            const firstLineParts = [
                ...(syncMode ? [syncMode] : []),
                ...(outgoing ? [outgoing] : []),
                ...(conflicts ? [conflicts] : []),
                ...replication.parts,
                ...counterPart("file-processing", FILE_PROCESSING_ICON, labelProc.count.value),
                ...counterPart("file-pending", FILE_PENDING_ICON, labelPend.count.value),
                ...counterPart("file-batched", FILE_BATCHED_ICON, labelInBatchDelay.count.value),
                ...counterPart("queue-replication", QUEUE_REPLICATION_ICON, labelReplication.count.value),
                ...counterPart("queue-database", QUEUE_DATABASE_ICON, labelDBCount.count.value),
                ...counterPart("queue-storage", QUEUE_STORAGE_ICON, labelStorageCount.count.value),
                ...counterPart("queue-chunk-initial", QUEUE_CHUNK_INITIAL_ICON, labelChunkCount.initialCount.value),
                ...counterPart("queue-chunk-retrying", QUEUE_CHUNK_RETRYING_ICON, labelChunkCount.retryingCount.value),
                ...counterPart("queue-plugin-scan", QUEUE_PLUGIN_SCAN_ICON, labelPluginScanCount.count.value),
                ...counterPart("queue-hidden-files", QUEUE_HIDDEN_FILES_ICON, labelHiddenFilesCount.count.value),
                ...counterPart(
                    "queue-conflicts",
                    QUEUE_CONFLICT_PROCESSING_ICON,
                    labelConflictProcessCount.count.value
                ),
            ];
            return {
                message:
                    (syncMode ? syncMode.text + " " : "") +
                    (outgoing ? outgoing.text + " " : "") +
                    (conflicts ? `${CONFLICT_PRESENT_ICON} ${conflictCount} ` : "") +
                    replication.message +
                    waiting +
                    queued +
                    (p2p.message === "" ? "" : "\n" + p2p.message),
                parts:
                    p2p.message === "" ? firstLineParts : [...firstLineParts, { key: "p2p", text: "\n" }, ...p2p.parts],
                statusBarParts: firstLineParts,
            };
        });

        const statusBarLabels = reactive(() => {
            const scheduleMessage = this.services.appLifecycle.isReloadingScheduled()
                ? `WARNING! RESTARTING OBSIDIAN IS SCHEDULED!\n`
                : "";
            const { message, parts, statusBarParts } = statusLineLabel();
            const fileStatus = this.activeFileStatus.value;
            const hideFileWarningNotice = this.hideFileWarningNoticeSetting.value;
            const status = scheduleMessage + this.statusLog.value;
            let fileStatusIcon = "";
            if (fileStatus.kind !== "none" && hideFileWarningNotice) {
                fileStatusIcon = fileStatus.kind === "excluded" ? FILE_EXCLUDED_ICON : FILE_COMPATIBILITY_WARNING_ICON;
            }
            const skipPart = fileStatusIcon === "" ? [] : [{ key: "file-skip", text: fileStatusIcon }];
            return {
                message: `${message}${fileStatusIcon === "" ? "" : ` ${fileStatusIcon}`}`,
                status,
                parts: [...parts, ...skipPart],
                statusBarParts: [...statusBarParts, ...skipPart],
            };
        });
        this.statusBarLabels = statusBarLabels;

        const applyToDisplay = throttle((label: typeof statusBarLabels.value) => {
            // const v = label;
            this.applyStatusBarText();
        }, 20);
        statusBarLabels.onChanged((label) => applyToDisplay(label.value));
        this.activeFileStatus.onChanged(() => this.updateMessageArea());
    }

    private _everyOnload(): Promise<boolean> {
        eventHub.onEvent(EVENT_LEAF_ACTIVE_CHANGED, () => this.onActiveLeafChange());
        eventHub.onceEvent(EVENT_LAYOUT_READY, () => this.onActiveLeafChange());
        eventHub.onEvent(EVENT_ON_UNRESOLVED_ERROR, () => this.updateMessageArea());

        return Promise.resolve(true);
    }
    adjustStatusDivPosition() {
        const mdv = this.app.workspace.getMostRecentLeaf();
        if (mdv && this.statusDiv) {
            this.statusDiv.remove();
            // this.statusDiv.pa();
            const container = mdv.view.containerEl;
            container.appendChild(this.statusDiv);
        }
    }

    async getActiveFileStatus(): Promise<ActiveFileStatus> {
        const reason = [] as string[];
        const reasonWarn = [] as string[];
        const thisFile = this.app.workspace.getActiveFile();
        if (!thisFile) return { kind: "none", message: "" };
        const validPath = isValidPath(thisFile.path);
        if (!validPath) {
            reason.push("This file has an invalid path under the current settings");
        } else {
            // The most narrow check: Filename validity on Windows
            const validOnWindows = isValidFilenameInWidows(thisFile.name);
            const validOnDarwin = isValidFilenameInDarwin(thisFile.name);
            const validOnAndroid = isValidFilenameInAndroid(thisFile.name);
            const labels = [];
            if (!validOnWindows) labels.push(FILE_PLATFORM_WINDOWS_ICON);
            if (!validOnDarwin) labels.push(FILE_PLATFORM_DARWIN_ICON);
            if (!validOnAndroid) labels.push(FILE_PLATFORM_ANDROID_ICON);
            if (labels.length > 0) {
                reasonWarn.push("Some platforms may be unable to process this file correctly: " + labels.join(" "));
            }
        }
        const oversizedPathComponents = findPathComponentsExceedingUtf8Limit(thisFile.path);
        if (oversizedPathComponents.length > 0) {
            reasonWarn.push(
                $msg("moduleLog.pathComponentTooLong", {
                    maxBytes: `${ANDROID_LINUX_PATH_COMPONENT_UTF8_WARNING_BOUNDARY}`,
                })
            );
        }
        // Case Sensitivity
        if (this.services.vault.shouldCheckCaseInsensitively()) {
            const f = (await this.core.storageAccess.getFiles())
                .map((e) => e.path)
                .filter((e) => e.toLowerCase() == thisFile.path.toLowerCase());
            if (f.length > 1) {
                reason.push("There are multiple files with the same name (case-insensitive match)");
            }
        }
        if (!(await this.services.vault.isTargetFile(thisFile.path))) {
            reason.push("This file is ignored by the ignore rules");
        }
        if (this.services.vault.isFileSizeTooLarge(thisFile.stat.size)) {
            reason.push("This file size exceeds the configured limit");
        }
        const result = reason.length > 0 ? "Not synchronised: " + reason.join(", ") : "";
        const warnResult = reasonWarn.length > 0 ? "Warning: " + reasonWarn.join(", ") : "";
        const message = [result, warnResult].filter((e) => e).join("\n");
        if (reason.length > 0) return { kind: "excluded", message };
        if (reasonWarn.length > 0) return { kind: "warning", message };
        return { kind: "none", message: "" };
    }
    async setFileStatus() {
        const fileStatus = await this.getActiveFileStatus();
        this.activeFileStatus.value = fileStatus;
    }

    async updateMessageArea() {
        if (!this.messageArea) return;

        const showStatusOnEditor = this.settings?.showStatusOnEditor ?? false;
        if (this.statusDiv) {
            this.statusDiv.setCssStyles({ display: showStatusOnEditor ? "" : "none" });
        }
        if (!showStatusOnEditor) {
            this.messageArea.innerText = "";
            return;
        }

        const messageLines = [];
        const fileStatus = this.activeFileStatus.value;
        if (fileStatus.kind !== "none" && !this.hideFileWarningNoticeSetting.value)
            messageLines.push(fileStatus.message);
        const messages = (await this.services.appLifecycle.getUnresolvedMessages()).flat().filter((e) => e);
        const stringMessages = messages.filter((m): m is string => typeof m === "string"); // for 'startsWith'
        const networkMessages = stringMessages.filter((m) => m.startsWith(MARK_LOG_NETWORK_ERROR));
        const otherMessages = stringMessages.filter((m) => !m.startsWith(MARK_LOG_NETWORK_ERROR));

        messageLines.push(...otherMessages);

        if (
            this.settings.networkWarningStyle !== NetworkWarningStyles.ICON &&
            this.settings.networkWarningStyle !== NetworkWarningStyles.HIDDEN
        ) {
            messageLines.push(...networkMessages);
        } else if (this.settings.networkWarningStyle === NetworkWarningStyles.ICON) {
            if (networkMessages.length > 0) messageLines.push(NETWORK_ERROR_ICON);
        }
        this.messageArea.innerText = messageLines.map((e) => `${MESSAGE_WARNING_ICON} ${e}`).join("\n");
    }

    onActiveLeafChange() {
        fireAndForget(async () => {
            this.adjustStatusDivPosition();
            await this.setFileStatus();
        });
    }

    nextFrameQueue: ReturnType<typeof compatGlobal.requestAnimationFrame> | undefined = undefined;
    logLines: { ttl: number; message: string }[] = [];

    applyStatusBarText() {
        if (this.nextFrameQueue) {
            return;
        }
        this.nextFrameQueue = compatGlobal.requestAnimationFrame(() => {
            this.nextFrameQueue = undefined;
            const { message, status } = this.statusBarLabels.value;
            // const recent = logMessages.value;
            const newMsg = message;
            let newLog = this.settings?.showOnlyIconsOnEditor ? "" : status;
            const moduleTagEnd = newLog.indexOf(`]${MARK_LOG_SEPARATOR}`);
            if (moduleTagEnd != -1) {
                newLog = newLog.substring(moduleTagEnd + MARK_LOG_SEPARATOR.length + 1);
            }

            const { parts, statusBarParts } = this.statusBarLabels.value;
            this.statusBarRenderer?.render(statusBarParts);
            if (this.statusDiv) {
                this.statusDiv.setCssStyles({ display: this.settings?.showStatusOnEditor ? "" : "none" });
            }
            if (this.settings?.showStatusOnEditor && this.statusDiv) {
                if (this.settings.showLongerLogInsideEditor) {
                    const now = new Date().getTime();
                    this.logLines = this.logLines.filter((e) => e.ttl > now);
                    const minimumNext = this.logLines.reduce(
                        (a, b) => (a < b.ttl ? a : b.ttl),
                        Number.MAX_SAFE_INTEGER
                    );
                    if (this.logLines.length > 0)
                        compatGlobal.setTimeout(() => this.applyStatusBarText(), minimumNext - now);
                    const recent = this.logLines.map((e) => e.message);
                    const recentLogs = recent.reverse().join("\n");
                    if (isDirty("recentLogs", recentLogs)) this.logHistory!.innerText = recentLogs;
                }
                if (isDirty("newMsg", newMsg)) this.statusLineRenderer?.render(parts);
                if (isDirty("newLog", newLog)) this.logMessage!.innerText = newLog;
            } else {
                // const root = activeDocument.documentElement;
                // root.style.setProperty("--log-text", "'" + (newMsg + "\\A " + newLog) + "'");
            }
        });

        scheduleTask("log-hide", 3000, () => {
            this.statusLog.value = "";
        });
    }

    private _allStartOnUnload(): Promise<boolean> {
        for (const key of Object.keys(this.notifies)) {
            this.services.context.notices.hide(`log:${key}`);
        }
        this.notifies = {};
        if (this.statusDiv) {
            this.statusDiv.remove();
        }
        compatGlobal.document.querySelectorAll(`.livesync-status`)?.forEach((e) => e.remove());
        return Promise.resolve(true);
    }
    _everyOnloadStart(): Promise<boolean> {
        addIcon(
            "view-log",
            `<g transform="matrix(1.28 0 0 1.28 -131 -411)" fill="currentColor" fill-rule="evenodd">
        <path d="m103 330h76v12h-76z"/>
        <path d="m106 346v44h70v-44zm45 16h-20v-8h20z"/>
       </g>`
        );
        this.addRibbonIcon("view-log", $msg("moduleLog.showLog"), () => {
            void this.services.API.showWindow(VIEW_TYPE_LOG);
        }).addClass("livesync-ribbon-showlog");

        this.addCommand({
            id: "view-log",
            name: "Show log",
            callback: () => {
                void this.services.API.showWindow(VIEW_TYPE_LOG);
            },
        });
        this.addCommand({
            id: "dump-debug-info",
            name: "Generate full report for opening the issue with debug info",
            callback: async () => {
                const recentLog = [...logForDump];
                const { setting, vault, database } = this.services;
                const report = await generateReport({ services: { setting, vault, database }, serviceModules: {} });
                const info = {
                    ...report,
                    recentLog: recentLog.map(redactLog),
                };
                const yaml = `\`\`\`\`
# ---- Debug Info Dump ----
${stringifyYaml(info)}
\`\`\`\``;
                if (await this.services.UI.promptCopyToClipboard("Debug info", yaml)) {
                    new Notice(
                        "Debug info copied to clipboard. You can paste it in the issue. Be careful as it may contain sensitive information, review it before sharing."
                    );
                }
            },
        });
        this.registerView(VIEW_TYPE_LOG, (leaf: WorkspaceLeaf) => new LogPaneView(leaf, this.plugin));
        return Promise.resolve(true);
    }
    private _everyOnloadAfterLoadSettings(): Promise<boolean> {
        this.recentLogEntries.onChanged(this.displayLogEntries);
        eventHub.onEvent(EVENT_FILE_RENAMED, (data) => {
            void this.setFileStatus();
        });

        const w = compatGlobal.document.querySelectorAll(`.livesync-status`);
        w.forEach((e) => e.remove());

        this.observeForLogs();

        if (this.settings.showStatusOnEditor) {
            this.statusDiv = this.app.workspace.containerEl.createDiv({ cls: "livesync-status" });
            this.statusLine = this.statusDiv.createDiv({ cls: "livesync-status-statusline" });
            this.messageArea = this.statusDiv.createDiv({ cls: "livesync-status-messagearea" });
            this.logMessage = this.statusDiv.createDiv({ cls: "livesync-status-logmessage" });
            this.logHistory = this.statusDiv.createDiv({ cls: "livesync-status-loghistory" });
            this.statusDiv.setCssStyles({ display: this.settings?.showStatusOnEditor ? "" : "none" });
        }
        eventHub.onEvent(EVENT_LAYOUT_READY, () => this.adjustStatusDivPosition());
        if (this.settings?.showStatusOnStatusbar) {
            this.statusBar = this.services.API.addStatusBarItem();
            this.statusBar?.addClass("syncstatusbar");
        }
        if (this.statusLine) {
            const renderer = createStatusLineRenderer(this.statusLine);
            this.statusLineRenderer = renderer;
            this.services.API.registerCleanup(() => renderer.dispose());
        }
        if (this.statusBar) {
            const renderer = createStatusBarRenderer(this.statusBar);
            this.statusBarRenderer = renderer;
            this.services.API.registerCleanup(() => renderer.dispose());
        }
        this.adjustStatusDivPosition();
        this._log("Log module loaded", LOG_LEVEL_INFO);
        this._log("Verbose log", LOG_LEVEL_VERBOSE);
        return Promise.resolve(true);
    }

    writeLogToTheFile(now: Date, vaultName: string, newMessage: string) {
        fireAndForget(() =>
            withLock("writeLog", async () => {
                const time = now.toISOString().split("T")[0];
                const logDate = `${PREFIXMD_LOGFILE}${time}.md`;
                const file = await this.core.storageAccess.isExists(normalizePath(logDate));
                if (!file) {
                    await this.core.storageAccess.appendHiddenFile(normalizePath(logDate), "```\n");
                }
                await this.core.storageAccess.appendHiddenFile(
                    normalizePath(logDate),
                    vaultName + ":" + newMessage + "\n"
                );
            })
        );
    }
    __addLog(message: unknown, level: LOG_LEVEL = LOG_LEVEL_INFO, key = ""): void {
        if (level == LOG_LEVEL_DEBUG && !showDebugLog) {
            return;
        }
        let memoOnly = false;
        if (level <= LOG_LEVEL_INFO && this.settings && this.settings.lessInformationInLog) {
            memoOnly = true;
        }
        if (this.settings && !this.settings.showVerboseLog && level == LOG_LEVEL_VERBOSE) {
            memoOnly = true;
        }
        const vaultName = this.services.vault.getVaultName();
        const now = new Date();
        const timestamp = now.toLocaleString();
        let errorInfo = "";
        if (message instanceof Error) {
            if (message instanceof LiveSyncError) {
                if (message.cause && message.cause instanceof Error) {
                    const causedError = message.cause;
                    errorInfo = `${causedError?.name}:${causedError?.message}\n[StackTrace]: ${message.stack}\n[CausedBy]: ${causedError?.stack}`;
                } else {
                    errorInfo = `${message.name}:${message.message}\n[StackTrace]: ${message.stack}`;
                }
            } else {
                const thisStack = new Error().stack;
                errorInfo = `${message.name}:${message.message}\n[StackTrace]: ${message.stack}\n[LogCallStack]: ${thisStack}`;
            }
        }
        const messageContent =
            typeof message == "string"
                ? message
                : message instanceof Error
                  ? `${errorInfo}`
                  : JSON.stringify(message, null, 2);
        const newMessage = timestamp + "->" + messageContent;

        if (this.settings?.writeLogToTheFile) {
            this.writeLogToTheFile(now, vaultName, newMessage);
        }
        addLog(newMessage);
        if (key === P2P_DIAGNOSTIC_LOG_KEY) {
            if (this.settings?.P2P_useDiagRTC) addDisplayLog(newMessage);
            return;
        }
        if (memoOnly) {
            return;
        }
        addDisplayLog(newMessage);
        if (!this.settings?.showOnlyIconsOnEditor) {
            this.statusLog.value = messageContent;
        }
        this.logLines.push({ ttl: now.getTime() + 3000, message: newMessage });

        if (level >= LOG_LEVEL_NOTICE) {
            if (!key) key = messageContent;
            if (key in this.notifies) {
                if (key == messageContent) {
                    this.notifies[key].count++;
                }
            } else {
                this.notifies[key] = {
                    count: 0,
                };
            }
            const timeout = 5000;
            const shouldExpire = !key.startsWith("keepalive-") || messageContent.indexOf(MARK_DONE) !== -1;
            const noticeMessage =
                key == messageContent && this.notifies[key].count > 0
                    ? `(${this.notifies[key].count}):${messageContent}`
                    : messageContent;
            this.services.context.notices.show(`log:${key}`, noticeMessage, {
                durationMs: shouldExpire ? timeout : false,
            });
            if (shouldExpire) {
                scheduleTask(`notify-${key}`, timeout, () => {
                    delete this.notifies[key];
                });
            }
        }
    }
    override onBindFunction(core: LiveSyncCore, services: typeof core.services): void {
        const bufferedLog = createBufferedLog(this.recentLogEntries);
        let logTarget: LogFunction = bufferedLog;
        const log: LogFunction = (message, level, key) => logTarget(message, level, key);
        services.API.addLog.setHandler(log);
        const lastDiagnosticState = new Map<P2PDiagnosticEvent["category"], P2PDiagnosticEvent>();
        const unsubscribeDiagnostics = services.context.events.onEvent(EVENT_P2P_DIAGNOSTIC, (event) => {
            try {
                const previous = lastDiagnosticState.get(event.category);
                const repeated =
                    previous?.code === event.code &&
                    previous.peerId === event.peerId &&
                    previous.reason === event.reason;
                lastDiagnosticState.set(event.category, event);
                if (repeated && !/(failed|error|timeout|refused|cancelled)$/.test(event.code)) return;
                services.API.addLog(formatP2PDiagnosticLog(event), LOG_LEVEL_VERBOSE, P2P_DIAGNOSTIC_LOG_KEY);
            } catch {
                // Diagnostic output must not interrupt a transport operation.
            }
        });
        const collectGlobalLogs = () => {
            const entries = recentGlobalLogEntries.value;
            if (entries.length === 0) return;
            recentGlobalLogEntries.value = [];
            this.recentLogEntries.value = [...this.recentLogEntries.value, ...entries];
        };
        this.logResource = createOwnedResource(log, () => {
            unsubscribeDiagnostics();
            lastDiagnosticState.clear();
            logTarget = logToConsole;
            recentGlobalLogEntries.offChanged(collectGlobalLogs);
            this.recentLogEntries.offChanged(this.displayLogEntries);
            this.recentLogEntries.value = [];
        });
        recentGlobalLogEntries.onChanged(collectGlobalLogs);
        collectGlobalLogs();
        services.appLifecycle.onInitialise.addHandler(this._everyOnloadStart.bind(this));
        services.appLifecycle.onSettingLoaded.addHandler(this._everyOnloadAfterLoadSettings.bind(this));
        services.appLifecycle.onLoaded.addHandler(this._everyOnload.bind(this));
        services.appLifecycle.onBeforeUnload.addHandler(this._allStartOnUnload.bind(this));
    }
}
