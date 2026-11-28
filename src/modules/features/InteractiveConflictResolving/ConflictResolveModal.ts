import { App, Menu, Modal, Platform } from "@/deps.ts";
import { DIFF_DELETE, DIFF_EQUAL, DIFF_INSERT } from "diff-match-patch";
import {
    getPathNormalizationVersion,
    type PathIdentitySettings,
    type PathNormalizationVersion,
} from "@vrtmrz/livesync-commonlib/settings";
import { hasFilenameCaseConflict, haveMatchingRevisionPaths } from "@vrtmrz/livesync-commonlib/conflicts";
import { displayRev } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import {
    CANCELLED,
    LEAVE_TO_SUBSEQUENT,
    type diff_result,
    type FilePathWithPrefix,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { EVENT_CONFLICT_CANCELLED, EVENT_PLUGIN_UNLOADED, eventHub } from "@/common/events.ts";
import { navigateDiffNodes } from "@/common/diffNavigation.ts";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import {
    canConcatFilenameConflict,
    POSTPONED,
    type MergeDialogResult,
} from "@/serviceFeatures/interactiveConflictResolution/types";

export { POSTPONED, type MergeDialogResult };

const ordinaryRevisionPattern = /^[1-9]\d*-[A-Za-z0-9]+$/;

function revisionNames(leftRevision: string, rightRevision: string): [string, string] {
    const leftDisplay = ordinaryRevisionPattern.test(leftRevision) ? displayRev(leftRevision) : leftRevision;
    const rightDisplay = ordinaryRevisionPattern.test(rightRevision) ? displayRev(rightRevision) : rightRevision;
    const labelsCollide = leftRevision !== rightRevision && leftDisplay === rightDisplay;
    return [`Rev ${labelsCollide ? leftRevision : leftDisplay}`, `Rev ${labelsCollide ? rightRevision : rightDisplay}`];
}

export type ConflictResolveModalOptions = Partial<PathIdentitySettings> & {
    readOnly?: boolean;
    title?: string;
    localName?: string;
    remoteName?: string;
};

export class ConflictResolveModal extends Modal {
    result: diff_result;
    filename: FilePathWithPrefix;

    response: MergeDialogResult = CANCELLED;
    isClosed = false;
    consumed = false;
    private readonly resultPromise = promiseWithResolvers<MergeDialogResult>();

    title: string = "Conflicting changes";

    pluginPickMode: boolean = false;
    readOnly: boolean = false;
    localName: string = "Base";
    remoteName: string = "Conflicted";
    private readonly pathNormalizationVersion: PathNormalizationVersion;
    private eventSubscriptions?: AbortController;
    private concatFilenameMenu?: Menu;
    currentDiffIndex = -1;
    diffView!: HTMLDivElement;
    diffNavIndicator!: HTMLSpanElement;

    constructor(
        app: App,
        filename: FilePathWithPrefix,
        diff: diff_result,
        pluginPickMode?: boolean,
        remoteName?: string,
        options?: ConflictResolveModalOptions
    ) {
        super(app);
        this.result = diff;
        this.filename = filename;
        this.pathNormalizationVersion = getPathNormalizationVersion(options ?? {});
        this.pluginPickMode = pluginPickMode || false;
        this.readOnly = options?.readOnly ?? false;
        if (this.pluginPickMode) {
            this.title = "Pick a version";
            this.remoteName = `${remoteName || "Remote"}`;
            this.localName = "Local";
        } else if (this.readOnly) {
            this.title = options?.title ?? "Vault and database revision";
            this.localName = options?.localName ?? "Vault file";
            this.remoteName = options?.remoteName ?? "Database revision";
        }
    }

    appendDiffFragment(container: HTMLDivElement, text: string, cls: string) {
        const lines = text.split("\n");
        lines.forEach((line, index) => {
            const span = container.createSpan({ cls });
            span.setText(line);
            if (index < lines.length - 1) {
                container.createSpan({ cls: "ls-mark-cr" });
                container.createEl("br");
            }
        });
    }

    appendVersionInfo(container: HTMLDivElement, cls: string, name: string, date: string, path?: FilePathWithPrefix) {
        const line = path
            ? container.createDiv({ cls: [cls, "conflict-version-info"] })
            : container.createSpan({ cls });
        line.createSpan({ text: name, cls: "conflict-dev-name" });
        if (path) {
            const pathElement = line.createSpan({ text: path, cls: "conflict-version-path" });
            if (Platform.isMobile) pathElement.setAttribute("tabindex", "0");
            line.createDiv({ text: date, cls: "conflict-version-date" });
        } else {
            line.appendText(`: ${date}`);
            container.createEl("br");
        }
    }

    navigateDiff(direction: "prev" | "next") {
        navigateDiffNodes(this.diffView, ".added, .deleted", this, direction);
    }

    resetDiffNavigation() {
        this.currentDiffIndex = -1;
        const diffElements = this.diffView.querySelectorAll(".added, .deleted");
        this.diffNavIndicator.setText(diffElements.length > 0 ? `0/${diffElements.length}` : "\u2014");
    }

    override onOpen() {
        const { contentEl } = this;
        this.eventSubscriptions?.abort();
        const eventSubscriptions = new AbortController();
        this.eventSubscriptions = eventSubscriptions;
        eventHub.onceEvent(
            EVENT_PLUGIN_UNLOADED,
            () => {
                this.sendResponse(CANCELLED);
            },
            { signal: eventSubscriptions.signal }
        );
        if (!this.readOnly) {
            // Cancel an older dialogue for this path before subscribing this
            // instance. Emitting after subscription would close the replacement
            // itself; the instance-owned result promise then completes the older
            // caller even when it only begins waiting after this event.
            eventHub.emitEvent(EVENT_CONFLICT_CANCELLED, this.filename);
            eventHub.onEvent(
                EVENT_CONFLICT_CANCELLED,
                (path) => {
                    if (path === this.filename) {
                        this.sendResponse(CANCELLED);
                    }
                },
                { signal: eventSubscriptions.signal }
            );
        }
        this.titleEl.setText(this.title);
        contentEl.empty();
        const { left, right } = this.result;
        const ordinaryManualMode = !this.pluginPickMode && !this.readOnly;
        const matchingPaths = haveMatchingRevisionPaths(left.path, right.path, this.pathNormalizationVersion);
        const showRevisionPaths = ordinaryManualMode && !matchingPaths;
        const hasCaseConflict =
            ordinaryManualMode && hasFilenameCaseConflict(left.path, right.path, this.pathNormalizationVersion);
        const [leftRevisionName, rightRevisionName]: [string, string] = ordinaryManualMode
            ? revisionNames(left.rev, right.rev)
            : [this.localName, this.remoteName];
        const canConcatFilenameCaseConflict =
            ordinaryManualMode && canConcatFilenameConflict(this.result, this.pathNormalizationVersion);
        const diffOptionsRow = contentEl.createDiv("");
        diffOptionsRow.addClass("diff-options-row");
        diffOptionsRow.createSpan({ text: hasCaseConflict ? "Filename case differs" : this.filename });

        const diffNavContainer = diffOptionsRow.createDiv("");
        diffNavContainer.addClass("diff-nav");
        diffNavContainer.createEl("button", { text: "\u25B2 Prev" }, (e) => {
            e.addClass("diff-nav-btn");
            e.addEventListener("click", () => this.navigateDiff("prev"));
        });
        diffNavContainer.createEl("button", { text: "\u25BC Next" }, (e) => {
            e.addClass("diff-nav-btn");
            e.addEventListener("click", () => this.navigateDiff("next"));
        });
        this.diffNavIndicator = diffNavContainer.createSpan({ text: "\u2014" });
        this.diffNavIndicator.addClass("diff-nav-indicator");

        this.diffView = contentEl.createDiv({ cls: ["op-scrollable", "ls-dialog", "conflict-diff"] });
        let diffLength = 0;
        for (const v of this.result.diff) {
            const x1 = v[0];
            const x2 = v[1];
            diffLength += x2.length;
            if (diffLength > 100 * 1024) {
                continue;
            }
            if (x1 == DIFF_DELETE) {
                this.appendDiffFragment(this.diffView, x2, "deleted");
            } else if (x1 == DIFF_EQUAL) {
                this.appendDiffFragment(this.diffView, x2, "normal");
            } else if (x1 == DIFF_INSERT) {
                this.appendDiffFragment(this.diffView, x2, "added");
            }
        }

        const div2 = contentEl.createDiv("");
        div2.addClass("ls-dialog");
        const date1 = new Date(left.mtime).toLocaleString() + (left.deleted ? " (Deleted)" : "");
        const date2 = new Date(right.mtime).toLocaleString() + (right.deleted ? " (Deleted)" : "");
        this.appendVersionInfo(div2, "deleted", leftRevisionName, date1, showRevisionPaths ? left.path : undefined);
        this.appendVersionInfo(div2, "added", rightRevisionName, date2, showRevisionPaths ? right.path : undefined);
        const actionContainer = contentEl.createDiv("conflict-action-container");
        if (this.readOnly) {
            actionContainer.createEl("button", { text: "Close" }, (e) => {
                e.addClass("conflict-action-button");
                e.addEventListener("click", () => this.sendResponse(CANCELLED));
            });
        } else {
            actionContainer.createEl("button", { text: `Use ${leftRevisionName}` }, (e) => {
                e.addClass("conflict-action-button");
                e.addEventListener("click", () => this.sendResponse(right.rev));
            });
            actionContainer.createEl("button", { text: `Use ${rightRevisionName}` }, (e) => {
                e.addClass("conflict-action-button");
                e.addEventListener("click", () => this.sendResponse(left.rev));
            });
            if (ordinaryManualMode && matchingPaths) {
                actionContainer.createEl("button", { text: "Concat both" }, (e) => {
                    e.addClass("conflict-action-button");
                    e.addEventListener("click", () => this.sendResponse(LEAVE_TO_SUBSEQUENT));
                });
            }
            if (canConcatFilenameCaseConflict) {
                actionContainer.createEl("button", { text: "Concat both as…" }, (button) => {
                    button.addClass("conflict-action-button");
                    button.setAttribute("aria-haspopup", "menu");
                    button.addEventListener("click", () => {
                        this.showFilenameConcatMenu(button, leftRevisionName, rightRevisionName);
                    });
                });
            }
            actionContainer.createEl("button", { text: !this.pluginPickMode ? "Not now" : "Cancel" }, (e) => {
                e.addClass("conflict-action-button");
                e.addEventListener("click", () => this.sendResponse(this.pluginPickMode ? CANCELLED : POSTPONED));
            });
        }
        if (diffLength > 100 * 1024) {
            this.diffView.empty();
            this.diffView.setText("(Too large diff to display)");
        }
        this.resetDiffNavigation();
        this.navigateDiff("next");
    }

    private showFilenameConcatMenu(button: HTMLButtonElement, leftRevisionName: string, rightRevisionName: string) {
        if (this.isClosed || this.consumed) return;

        const { left, right } = this.result;
        const leftPath = left.path;
        const rightPath = right.path;
        if (!leftPath || !rightPath) return;
        this.concatFilenameMenu?.hide();
        const basename = (path: FilePathWithPrefix) => path.slice(path.lastIndexOf("/") + 1);
        const menuTitle = (path: FilePathWithPrefix, revisionName: string) => {
            const fragment = button.ownerDocument.createDocumentFragment();
            const title = button.ownerDocument.createElement("span");
            title.className = "conflict-filename-menu-title";
            const revision = button.ownerDocument.createElement("span");
            revision.className = "conflict-filename-menu-revision";
            revision.textContent = revisionName;
            const filename = button.ownerDocument.createElement("span");
            filename.className = "conflict-filename-menu-basename";
            filename.textContent = basename(path);
            title.appendChild(revision);
            title.appendChild(button.ownerDocument.createTextNode(" "));
            title.appendChild(filename);
            fragment.appendChild(title);
            return fragment;
        };
        const leftMenuTitle = menuTitle(leftPath, leftRevisionName);
        const rightMenuTitle = menuTitle(rightPath, rightRevisionName);
        const menu = new Menu();
        this.concatFilenameMenu = menu;
        menu.addItem((item) =>
            item.setTitle(leftMenuTitle).onClick(() => this.sendResponse({ concatWithFilenameFrom: left.rev }))
        );
        menu.addItem((item) =>
            item.setTitle(rightMenuTitle).onClick(() => this.sendResponse({ concatWithFilenameFrom: right.rev }))
        );
        menu.onHide(() => {
            if (this.concatFilenameMenu === menu) this.concatFilenameMenu = undefined;
        });
        const buttonRect = button.getBoundingClientRect();
        menu.showAtPosition({ x: buttonRect.left, y: buttonRect.bottom }, button.ownerDocument);
    }

    sendResponse(result: MergeDialogResult) {
        if (this.isClosed || this.consumed) return;
        this.response = result;
        this.close();
    }

    override onClose() {
        const { contentEl } = this;
        this.isClosed = true;
        const concatFilenameMenu = this.concatFilenameMenu;
        this.concatFilenameMenu = undefined;
        concatFilenameMenu?.hide();
        contentEl.empty();
        this.eventSubscriptions?.abort();
        this.eventSubscriptions = undefined;
        if (this.consumed) {
            return;
        }
        this.consumed = true;
        this.resultPromise.resolve(this.response);
    }

    async waitForResult(): Promise<MergeDialogResult> {
        return await this.resultPromise.promise;
    }
}
