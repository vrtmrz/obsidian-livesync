import { App, Menu, Modal } from "@/deps.ts";
import {
    getPathNormalizationVersion,
    type PathIdentitySettings,
    type PathNormalizationVersion,
} from "@vrtmrz/livesync-commonlib/settings";
import { hasFilenameCaseConflict, haveMatchingRevisionPaths } from "@vrtmrz/livesync-commonlib/conflicts";
import { getConflictFilename } from "@/serviceFeatures/conflictResolution/mergedText";
import {
    renderDiff,
    renderHeader,
    renderRevisionInfo,
    type ConflictResolveModalPresentation,
} from "./conflictResolveModalView.ts";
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

/** Restricts `displayRev` to ordinary generation-hash revision IDs. */
const ordinaryRevisionPattern = /^[1-9]\d*-[A-Za-z0-9]+$/;

function revisionNames(leftRevision: string, rightRevision: string): [string, string] {
    const leftDisplay = ordinaryRevisionPattern.test(leftRevision) ? displayRev(leftRevision) : leftRevision;
    const rightDisplay = ordinaryRevisionPattern.test(rightRevision) ? displayRev(rightRevision) : rightRevision;
    // Distinct revisions with the same short label need their complete IDs to stay distinguishable.
    const labelsCollide = leftRevision !== rightRevision && leftDisplay === rightDisplay;
    return [`Rev ${labelsCollide ? leftRevision : leftDisplay}`, `Rev ${labelsCollide ? rightRevision : rightDisplay}`];
}

/** Presentation overrides for read-only comparisons and customisation pickers, and the path identity for this comparison. */
export type ConflictResolveModalOptions = Partial<PathIdentitySettings> & {
    readOnly?: boolean;
    title?: string;
    localName?: string;
    remoteName?: string;
};

/** Create ordinary conflict modals using the current path identity setting for each new comparison. */
export function createConflictResolveDialogueFactory(
    app: App,
    settingService: { currentSettings(): Pick<PathIdentitySettings, "pathNormalizationVersion"> }
): (filename: FilePathWithPrefix, conflictCheckResult: diff_result) => ConflictResolveModal {
    return (filename, conflictCheckResult) => {
        const { pathNormalizationVersion } = settingService.currentSettings();
        return new ConflictResolveModal(app, filename, conflictCheckResult, undefined, undefined, {
            pathNormalizationVersion,
        });
    };
}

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

        const presentation = this.getPresentation();
        this.diffNavIndicator = renderHeader(
            contentEl,
            this.filename,
            presentation.hasPathCaseDifference,
            (direction) => this.navigateDiff(direction)
        );
        this.diffView = renderDiff(contentEl, this.result);
        renderRevisionInfo(contentEl, this.result, presentation);
        this.renderActions(contentEl, presentation);

        this.resetDiffNavigation();
        this.navigateDiff("next");
    }

    private getPresentation(): ConflictResolveModalPresentation {
        const { left, right } = this.result;
        const ordinaryManualMode = !this.pluginPickMode && !this.readOnly;
        const matchingPaths = haveMatchingRevisionPaths(left.path, right.path, this.pathNormalizationVersion);
        const [leftRevisionName, rightRevisionName] = ordinaryManualMode
            ? revisionNames(left.rev, right.rev)
            : [this.localName, this.remoteName];
        return {
            ordinaryManualMode,
            matchingPaths,
            showRevisionPaths: ordinaryManualMode && !matchingPaths,
            hasPathCaseDifference:
                ordinaryManualMode && hasFilenameCaseConflict(left.path, right.path, this.pathNormalizationVersion),
            leftRevisionName,
            rightRevisionName,
            canConcatFilenameCaseConflict:
                ordinaryManualMode && canConcatFilenameConflict(this.result, this.pathNormalizationVersion),
        };
    }

    private renderActions(contentEl: HTMLElement, presentation: ConflictResolveModalPresentation) {
        const actionContainer = contentEl.createDiv("conflict-action-container");
        if (this.readOnly) {
            this.addActionButton(actionContainer, "Close", () => this.sendResponse(CANCELLED));
            return;
        }

        const { left, right } = this.result;
        this.addActionButton(
            actionContainer,
            "Use " + presentation.leftRevisionName,
            () => this.sendResponse(right.rev)
        );
        this.addActionButton(
            actionContainer,
            "Use " + presentation.rightRevisionName,
            () => this.sendResponse(left.rev)
        );
        if (presentation.ordinaryManualMode && presentation.matchingPaths) {
            this.addActionButton(actionContainer, "Concat both", () => this.sendResponse(LEAVE_TO_SUBSEQUENT));
        }
        if (presentation.canConcatFilenameCaseConflict) {
            this.addActionButton(
                actionContainer,
                "Concat both as\u2026",
                (button) =>
                    this.showFilenameConcatMenu(button, presentation.leftRevisionName, presentation.rightRevisionName),
                (button) => button.setAttribute("aria-haspopup", "menu")
            );
        }
        this.addActionButton(
            actionContainer,
            !this.pluginPickMode ? "Not now" : "Cancel",
            () => this.sendResponse(this.pluginPickMode ? CANCELLED : POSTPONED)
        );
    }

    private addActionButton(
        container: HTMLElement,
        label: string,
        onClick: (button: HTMLButtonElement) => void,
        prepareButton?: (button: HTMLButtonElement) => void
    ) {
        container.createEl("button", { text: label }, (button) => {
            button.addClass("conflict-action-button");
            prepareButton?.(button);
            button.addEventListener("click", () => onClick(button));
        });
    }

    private showFilenameConcatMenu(button: HTMLButtonElement, leftRevisionName: string, rightRevisionName: string) {
        if (this.isClosed || this.consumed) return;

        const { left, right } = this.result;
        const leftPath = left.path;
        const rightPath = right.path;
        if (!leftPath || !rightPath) return;
        this.concatFilenameMenu?.hide();
        const menuTitle = (path: FilePathWithPrefix, revisionName: string) => {
            const fragment = button.ownerDocument.createDocumentFragment();
            const title = button.ownerDocument.createElement("span");
            title.className = "conflict-filename-menu-title";
            const revision = button.ownerDocument.createElement("span");
            revision.className = "conflict-filename-menu-revision";
            revision.textContent = revisionName;
            const filename = button.ownerDocument.createElement("span");
            filename.className = "conflict-filename-menu-basename";
            filename.textContent = getConflictFilename(path);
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
