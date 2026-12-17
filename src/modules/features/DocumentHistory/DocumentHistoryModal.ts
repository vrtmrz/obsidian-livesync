import { Modal, App, Menu, DIFF_DELETE, DIFF_INSERT, diff_match_patch } from "@/deps.ts";
import { isValidPath } from "@/common/utils.ts";
import { deletedRevisionNotice, isImage, readDocument, renderHistoryPreview } from "./documentHistoryPreview";
import {
    type FilePath,
    type FilePathWithPrefix,
    type LoadedEntry,
    LOG_LEVEL_INFO,
    LOG_LEVEL_NOTICE,
    LOG_LEVEL_VERBOSE,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { Logger } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { isDeletedEntry } from "@vrtmrz/livesync-commonlib/compat/common/utils.doc";
import { isErrorOfMissingDoc } from "@vrtmrz/livesync-commonlib/compat/pouchdb/utils_couchdb";
import { fireAndForget } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { stripPrefix } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/path";
import { scheduleOnceIfDuplicated } from "octagonal-wheels/concurrency/lock";
import { stepCyclicIndex } from "octagonal-wheels/collection";
import { navigateDiffNodes } from "@/common/diffNavigation.ts";
import { compatGlobal } from "@vrtmrz/livesync-commonlib/compat/common/coreEnvFunctions";
import {
    DOCUMENT_HISTORY_PREFERENCE_KEYS,
    loadDocumentHistoryPreference,
    saveDocumentHistoryPreference,
} from "./documentHistoryPreferences.ts";
import type PouchDB from "pouchdb-core";
import type { HistoryBranch } from "./documentHistoryBranches";
import { $msg } from "@/common/translation";
import { parseDocumentPath, splitDocumentPath } from "@vrtmrz/livesync-commonlib/storage";
import type { HistorySelection } from "@/serviceFeatures/documentHistoryState";
import type { DocumentHistoryOperations } from "@/serviceFeatures/documentHistoryOperations";

export class DocumentHistoryModal extends Modal {
    range!: HTMLInputElement;
    contentView!: HTMLDivElement;
    info!: HTMLDivElement;
    fileInfo!: HTMLDivElement;
    showDiff = false;
    diffOnly = false;

    revs_info: PouchDB.Core.RevisionInfo[] = [];
    branches: HistoryBranch[] = [];
    branchSelect!: HTMLSelectElement;
    searchInput!: HTMLInputElement;
    selected?: HistorySelection;
    private viewRequest = 0;
    private searchRequest = 0;
    private treeRequest = 0;
    private acting = false;
    private hasNewData = false;
    private stopWatching?: () => void;
    private copyButton!: HTMLButtonElement;
    private saveButton!: HTMLButtonElement;
    private applyButton!: HTMLButtonElement;
    private recoverButton!: HTMLButtonElement;
    private actionsMenu?: Menu;
    currentDoc?: LoadedEntry;
    currentText = "";
    initialRev?: string;

    // Revision navigation state (◀/▶ beside the range slider)
    revPrevBtn!: HTMLButtonElement;
    revNextBtn!: HTMLButtonElement;
    revNavIndicator!: HTMLSpanElement;

    // Diff navigation state
    currentDiffIndex = -1;
    diffNavContainer!: HTMLDivElement;
    diffNavIndicator!: HTMLSpanElement;
    diffOnlyLabel!: HTMLLabelElement;

    // Search state
    searchKeyword = "";
    searchResults: { rev: string; index: number; matchType: "Content" | "Diff" }[] = [];
    currentSearchIndex = -1;
    searchPrevBtn!: HTMLButtonElement;
    searchNextBtn!: HTMLButtonElement;
    searchResultIndicator!: HTMLSpanElement;
    searchProgressIndicator!: HTMLSpanElement;
    searchTimeout: number | null = null;

    constructor(
        app: App,
        private readonly history: DocumentHistoryOperations,
        readonly file: FilePathWithPrefix,
        revision?: string
    ) {
        super(app);
        this.initialRev = revision;
        if (loadDocumentHistoryPreference(this.app, DOCUMENT_HISTORY_PREFERENCE_KEYS.highlightDiff)) {
            this.showDiff = true;
        }
        if (loadDocumentHistoryPreference(this.app, DOCUMENT_HISTORY_PREFERENCE_KEYS.diffOnly)) {
            this.diffOnly = true;
        }
    }

    /** Capture the available branches once. Later DB changes flag the snapshot until the user reopens it. */
    async loadFile(initialRev?: string) {
        const request = ++this.treeRequest;
        try {
            const branches = await this.history.branches();
            if (request !== this.treeRequest) return;
            this.branches = branches;
            this.branchSelect.empty();
            for (const [i, branch] of branches.entries()) {
                const name = i === 0 ? $msg("Current version") : $msg("Conflict version") + " " + i;
                const date = branch.mtime === undefined ? "" : " · " + new Date(branch.mtime).toLocaleString();
                this.branchSelect.createEl("option", { value: branch.head, text: name + " · " + branch.head + date });
            }
            this.branchSelect.hidden = branches.length <= 1;
            // An exact head identifies its branch. A shared ancestor belongs to several branches,
            // so use their existing order (winner first) when opening a historical revision.
            const initial =
                branches.find((branch) => branch.head === initialRev) ??
                branches.find((branch) => branch.revisions.some((r) => r.rev === initialRev)) ??
                branches[0];
            await this.selectBranch(initial, initialRev);
        } catch (ex) {
            if (request !== this.treeRequest) return;
            if (isErrorOfMissingDoc(ex)) {
                this.range.max = "0";
                this.range.value = "";
                this.range.disabled = true;
                this.contentView.setText(`We don't have any history for this note.`);
                this.updateRevisionNavUI();
            } else {
                this.contentView.setText(`Error while loading file.`);
                Logger(ex, LOG_LEVEL_VERBOSE);
            }
        }
    }
    private async selectBranch(branch: HistoryBranch, initialRev?: string) {
        this.branchSelect.value = branch.head;
        this.revs_info = branch.revisions;
        this.range.max = String(Math.max(this.revs_info.length - 1, 0));
        this.range.value = this.range.max;
        this.range.disabled = this.revs_info.length === 0;
        this.updateFileInfo();
        this.invalidateSelection();
        this.contentView.empty();
        this.info.empty();
        void this.performSearch(this.searchInput.value);
        this.updateRevisionNavUI();
        await this.loadRevs(initialRev);
    }

    private updateFileInfo() {
        const summary = `${this.file} / ${this.revs_info.length} revisions`;
        this.fileInfo.setText(
            this.hasNewData
                ? summary + " · " + $msg("New history data is available. Close and reopen History to view it.")
                : summary
        );
    }

    private markHistoryChanged() {
        if (this.hasNewData) return;
        this.hasNewData = true;
        this.updateFileInfo();
    }

    private invalidateSelection() {
        ++this.viewRequest;
        this.selected = undefined;
        this.currentDoc = undefined;
        this.currentText = "";
        this.updateActions();
    }

    private get sliderRevision() {
        const index = this.revs_info.length - 1 - (Number(this.range.value) || 0);
        return this.revs_info[index]?.rev;
    }

    async loadRevs(initialRev?: string) {
        if (this.revs_info.length == 0) return;
        if (initialRev) {
            const rIndex = this.revs_info.findIndex((e) => e.rev == initialRev);
            if (rIndex >= 0) {
                this.range.value = `${this.revs_info.length - 1 - rIndex}`;
            }
        }
        const rev = this.sliderRevision;
        if (rev) await this.showExactRev(rev);
        this.updateRevisionNavUI();
    }

    navigateVersion(direction: "older" | "newer") {
        const current = Number(this.range.value) || 0;
        const max = Number(this.range.max) || 0;

        if (direction === "older" && current > 0) {
            this.range.value = `${current - 1}`;
        } else if (direction === "newer" && current < max) {
            this.range.value = `${current + 1}`;
        } else {
            return;
        }

        this.updateRevisionNavUI();
        void scheduleOnceIfDuplicated("loadRevs", () => this.loadRevs());
    }

    updateRevisionNavUI() {
        if (!this.revNavIndicator) return;

        const total = this.revs_info.length;
        const max = Number(this.range.max) || 0;
        const current = Number(this.range.value) || 0;

        this.revNavIndicator.setText(total > 0 ? `Rev ${current + 1}/${total}` : "\u2014");

        const disabled = !!this.range.disabled || total <= 1;
        this.revPrevBtn.disabled = disabled || current <= 0;
        this.revNextBtn.disabled = disabled || current >= max;
    }
    private readonly imageURLs = new Map<string, string>();

    async showExactRev(rev: string) {
        this.invalidateSelection();
        // The user can switch revision or close the dialogue while a Chunk read is pending.
        const request = this.viewRequest;
        try {
            await this.renderRevision(rev, request);
        } catch (error) {
            if (request !== this.viewRequest) return;
            this.invalidateSelection();
            this.info.empty();
            this.contentView.setText(`Could not read this revision (${rev})`);
            this.resetDiffNavigation();
            Logger(error, LOG_LEVEL_VERBOSE);
        }
    }

    private async renderRevision(rev: string, request: number) {
        const previous = this.revs_info[this.revs_info.findIndex((entry) => entry.rev === rev) + 1];
        const w = await this.history.read(rev);
        if (request !== this.viewRequest) return;
        const meta = w || (await this.history.readMeta(rev));
        if (request !== this.viewRequest) return;
        this.selected =
            meta && meta._rev === rev ? { revision: rev, deleted: isDeletedEntry(meta) } : undefined;
        this.currentText = "";
        const deleted = this.selected?.deleted ?? false;
        if (!w) {
            this.info.empty();
            this.contentView.empty();
            this.contentView.addClass("op-pre");
            if (deleted) this.contentView.appendText(deletedRevisionNotice + "\n");
            this.contentView.appendText("Could not read this revision");
            this.contentView.createEl("br");
            this.contentView.appendText(`(${rev})`);
        } else {
            const older =
                this.showDiff && previous
                    ? await this.history.read(previous.rev).catch((error: unknown) => {
                          Logger(error, LOG_LEVEL_VERBOSE);
                          return false as const;
                      })
                    : false;
            if (request !== this.viewRequest) return;
            this.currentDoc = w;
            this.info.setText(`Modified:${new Date(w.mtime).toLocaleString()}`);
            this.currentText = renderHistoryPreview(this.contentView, w, older, this.imageURLs, {
                path: this.file,
                keyword: this.searchKeyword,
                diffOnly: this.diffOnly,
                deleted,
            });
        }
        this.updateActions();
        // Reset diff navigation after content changes
        this.resetDiffNavigation();
        if (this.showDiff) {
            this.navigateDiff("next");
        } else if (this.searchKeyword) {
            const firstMark = this.contentView.querySelector("mark");
            if (firstMark) {
                firstMark.scrollIntoView({ behavior: "smooth", block: "center" });
            }
        }
    }

    /**
     * Navigate to the previous or next diff block in the content view.
     * Only effective when diff highlighting is enabled.
     */
    navigateDiff(direction: "prev" | "next") {
        navigateDiffNodes(this.contentView, ".history-added, .history-deleted", this, direction);
    }

    /**
     * Reset the diff navigation index and update the indicator.
     */
    resetDiffNavigation() {
        this.currentDiffIndex = -1;
        if (this.diffNavIndicator) {
            if (this.showDiff) {
                const diffElements = this.contentView.querySelectorAll(".history-added, .history-deleted");
                this.diffNavIndicator.setText(diffElements.length > 0 ? `0/${diffElements.length}` : "\u2014");
            } else {
                this.diffNavIndicator.setText("\u2014");
            }
        }
        this.updateDiffNavVisibility();
    }

    /**
     * Show or hide the diff navigation buttons based on the showDiff state.
     */
    updateDiffNavVisibility() {
        if (this.diffNavContainer) {
            this.diffNavContainer.setCssStyles({ display: this.showDiff ? "flex" : "none" });
        }
        if (this.diffOnlyLabel) {
            this.diffOnlyLabel.setCssStyles({ display: this.showDiff ? "inline-block" : "none" });
        }
    }

    /**
     * Search through the last 100 revisions for the given keyword.
     */
    async performSearch(keyword: string) {
        const request = ++this.searchRequest;
        const revisions = this.revs_info;
        this.searchKeyword = keyword;
        this.searchResults = [];
        this.currentSearchIndex = -1;
        this.updateSearchUI();

        if (!keyword) {
            this.searchResultIndicator.setText("");
            this.searchProgressIndicator.setText("");
            this.updateSearchUI();
            return;
        }

        const limit = 100;
        const totalRevs = revisions.length;
        const end = Math.min(totalRevs, limit);

        this.searchProgressIndicator.setText("Searching...");

        const dmp = new diff_match_patch();

        // 0 is the newest, higher index is older.
        for (let i = 0; i < end; i++) {
            const revInfo = revisions[i];
            const rev = revInfo.rev;

            this.searchProgressIndicator.setText(`Searching ${i + 1}/${end}...`);

            const doc = await this.history.read(rev);
            if (request !== this.searchRequest) return;
            if (doc === false) continue;

            const content = readDocument(doc);
            if (typeof content !== "string") continue;

            const keywordLower = keyword.toLocaleLowerCase();

            // Search in content
            if (content.toLocaleLowerCase().includes(keywordLower)) {
                this.searchResults.push({ rev, index: i, matchType: "Content" });
                this.updateSearchUI();
                continue;
            }

            // Search in diff (from older version to this version)
            // Older version is at i + 1
            if (i < totalRevs - 1) {
                const olderRev = revisions[i + 1].rev;
                const olderDoc = await this.history.read(olderRev);
                if (request !== this.searchRequest) return;
                if (olderDoc !== false) {
                    const olderContent = readDocument(olderDoc);
                    if (typeof olderContent === "string") {
                        const diffs = dmp.diff_main(olderContent, content);
                        let foundInDiff = false;
                        for (const d of diffs) {
                            if (
                                (d[0] === DIFF_INSERT || d[0] === DIFF_DELETE) &&
                                d[1].toLocaleLowerCase().includes(keywordLower)
                            ) {
                                foundInDiff = true;
                                break;
                            }
                        }
                        if (foundInDiff) {
                            this.searchResults.push({ rev, index: i, matchType: "Diff" });
                            this.updateSearchUI();
                        }
                    }
                }
            }
        }

        this.searchProgressIndicator.setText("Done");
        this.updateSearchUI();
    }

    updateSearchUI() {
        if (this.searchResults.length === 0) {
            this.searchResultIndicator.setText(this.searchKeyword ? "No matches found" : "");
        } else {
            const current = this.currentSearchIndex >= 0 ? this.currentSearchIndex + 1 : 0;
            this.searchResultIndicator.setText(`${current}/${this.searchResults.length} matches`);
        }

        const hasResults = this.searchResults.length > 0;
        this.searchPrevBtn.disabled = !hasResults;
        this.searchNextBtn.disabled = !hasResults;
    }

    navigateSearch(direction: "prev" | "next") {
        if (this.searchResults.length === 0) return;

        this.currentSearchIndex = stepCyclicIndex(this.currentSearchIndex, this.searchResults.length, direction);

        const match = this.searchResults[this.currentSearchIndex];
        this.range.value = `${this.revs_info.length - 1 - match.index}`;
        void scheduleOnceIfDuplicated("loadRevs", () => this.loadRevs());
        this.updateSearchUI();

        // If it's a diff match, make sure Highlight diff is on
        if (match.matchType === "Diff" && !this.showDiff) {
            // We could auto-enable it, but maybe just notify the user?
            // For now, let's just let the user toggle it if they want to see the diff.
        }
    }

    override onOpen() {
        const { contentEl } = this;
        this.titleEl.setText("Document History");
        contentEl.addClass("livesync-document-history");
        contentEl.empty();
        this.fileInfo = contentEl.createDiv("");
        this.fileInfo.addClass("op-info");

        const branchRow = contentEl.createDiv({ cls: "history-branch-row" });
        this.branchSelect = branchRow.createEl("select", { attr: { "aria-label": $msg("History branch") } });
        this.branchSelect.hidden = true;
        this.branchSelect.addEventListener("change", () => {
            const branch = this.branches.find((entry) => entry.head === this.branchSelect.value);
            if (branch) void this.selectBranch(branch);
        });

        const more = branchRow.createEl("button", {
            cls: "history-more-actions",
            text: "…",
            attr: { "aria-label": $msg("More actions for ${FILE}", { FILE: this.file }), "aria-haspopup": "menu" },
        });
        more.addEventListener("click", () => this.showActionsMenu(more));

        this.renderSearchRow(contentEl);
        this.renderRevisionNavigation(contentEl);
        this.renderDiffOptions(contentEl);

        this.info = contentEl.createDiv("");
        this.info.addClass("op-info");

        const div = contentEl.createDiv({ text: "Loading old revisions..." });
        this.contentView = div;
        div.addClass("op-scrollable");
        div.addClass("op-pre");
        const buttons = contentEl.createDiv({ cls: "history-actions" });
        this.copyButton = this.addAction(buttons, "Copy to clipboard", async () => {
            await compatGlobal.navigator.clipboard.writeText(this.currentText);
            Logger("Old content copied to clipboard", LOG_LEVEL_NOTICE);
        });
        this.saveButton = this.addAction(buttons, $msg("Save revision copy"), () => this.saveCopy());
        this.applyButton = this.addAction(buttons, $msg("Apply this revision to Vault"), () =>
            this.applySelectedState()
        );
        this.recoverButton = this.addAction(buttons, "Back to this revision", () => this.restoreContent());
        this.updateActions();
        this.stopWatching = this.history.onFileChanged(() => this.markHistoryChanged());
        fireAndForget(() => this.loadFile(this.initialRev));
    }

    private renderSearchRow(contentEl: HTMLElement) {
        const searchRow = contentEl.createDiv("");
        searchRow.addClass("op-info");
        searchRow.addClass("search-row");
        searchRow.addClass("history-search-row");

        const searchInput = searchRow.createEl("input", {
            type: "text",
            placeholder: "Search in history (last 100)...",
        });
        searchInput.addClass("history-search-input");
        this.searchInput = searchInput;
        searchInput.addEventListener("input", () => {
            if (this.searchTimeout) {
                compatGlobal.clearTimeout(this.searchTimeout);
            }
            this.searchTimeout = compatGlobal.setTimeout(() => {
                void this.performSearch(searchInput.value);
            }, 500);
        });

        this.searchPrevBtn = searchRow.createEl("button", { text: "\u25B2" }, (e) => {
            e.title = "Previous match";
            e.disabled = true;
            e.addEventListener("click", () => this.navigateSearch("prev"));
        });
        this.searchNextBtn = searchRow.createEl("button", { text: "\u25BC" }, (e) => {
            e.title = "Next match";
            e.disabled = true;
            e.addEventListener("click", () => this.navigateSearch("next"));
        });

        this.searchResultIndicator = searchRow.createSpan({ text: "" });
        this.searchResultIndicator.addClass("history-search-result-indicator");

        this.searchProgressIndicator = searchRow.createSpan({ text: "" });
        this.searchProgressIndicator.addClass("history-search-progress-indicator");
    }

    private renderRevisionNavigation(contentEl: HTMLElement) {
        const revNavRow = contentEl.createDiv({ cls: "history-rev-nav-row" });

        this.revPrevBtn = revNavRow.createEl("button", { text: "\u25C0" }, (e) => {
            e.addClass("history-rev-nav-btn");
            e.title = "Older revision";
            e.disabled = true;
            e.addEventListener("click", () => this.navigateVersion("older"));
        });

        revNavRow.createEl("input", { type: "range" }, (e) => {
            this.range = e;
            e.addEventListener("change", () => {
                this.updateRevisionNavUI();
                void scheduleOnceIfDuplicated("loadRevs", () => this.loadRevs());
            });
            e.addEventListener("input", () => {
                this.updateRevisionNavUI();
                void scheduleOnceIfDuplicated("loadRevs", () => this.loadRevs());
            });
        });

        this.revNextBtn = revNavRow.createEl("button", { text: "\u25B6" }, (e) => {
            e.addClass("history-rev-nav-btn");
            e.title = "Newer revision";
            e.disabled = true;
            e.addEventListener("click", () => this.navigateVersion("newer"));
        });

        this.revNavIndicator = revNavRow.createSpan({ text: "\u2014" }, (e) => {
            e.addClass("history-rev-indicator");
        });
    }

    private renderDiffOptions(contentEl: HTMLElement) {
        const diffOptionsRow = contentEl.createDiv("");
        diffOptionsRow.addClass("op-info");
        diffOptionsRow.addClass("diff-options-row");
        diffOptionsRow.addClass("history-diff-options-row");

        const highlightDiffContainer = diffOptionsRow.createDiv("");
        highlightDiffContainer.addClass("history-highlight-diff-container");

        highlightDiffContainer.createEl("label", {}, (label) => {
            label.addClass("history-highlight-diff-label");
            label.createEl("input", { type: "checkbox" }, (checkbox) => {
                if (this.showDiff) {
                    checkbox.checked = true;
                }
                checkbox.addEventListener("input", (evt: Event) => {
                    this.showDiff = checkbox.checked;
                    saveDocumentHistoryPreference(
                        this.app,
                        DOCUMENT_HISTORY_PREFERENCE_KEYS.highlightDiff,
                        this.showDiff
                    );
                    this.updateDiffNavVisibility();
                    void scheduleOnceIfDuplicated("loadRevs", () => this.loadRevs());
                });
            });
            label.appendText("Highlight diff");
        });

        const diffOnlyLabel = diffOptionsRow.createEl("label", {});
        diffOnlyLabel.createEl("input", { type: "checkbox" }, (checkbox) => {
            if (this.diffOnly) {
                checkbox.checked = true;
            }
            checkbox.addEventListener("input", (evt: Event) => {
                this.diffOnly = checkbox.checked;
                saveDocumentHistoryPreference(this.app, DOCUMENT_HISTORY_PREFERENCE_KEYS.diffOnly, this.diffOnly);
                void scheduleOnceIfDuplicated("loadRevs", () => this.loadRevs());
            });
        });
        diffOnlyLabel.appendText("Diff only");
        diffOnlyLabel.addClass("diff-only-label");
        diffOnlyLabel.setCssStyles({ display: this.showDiff ? "inline-block" : "none" });
        this.diffOnlyLabel = diffOnlyLabel;

        // Diff navigation buttons
        this.diffNavContainer = diffOptionsRow.createDiv("");
        this.diffNavContainer.addClass("diff-nav");
        this.diffNavContainer.setCssStyles({ display: this.showDiff ? "flex" : "none" });

        this.diffNavContainer.createEl("button", { text: "\u25B2 Prev" }, (e) => {
            e.addClass("diff-nav-btn");
            e.addEventListener("click", () => {
                this.navigateDiff("prev");
            });
        });
        this.diffNavContainer.createEl("button", { text: "\u25BC Next" }, (e) => {
            e.addClass("diff-nav-btn");
            e.addEventListener("click", () => {
                this.navigateDiff("next");
            });
        });
        this.diffNavIndicator = this.diffNavContainer.createSpan({ text: "\u2014" });
        this.diffNavIndicator.addClass("diff-nav-indicator");
    }

    private showActionsMenu(trigger: HTMLButtonElement) {
        this.actionsMenu?.hide();
        const menu = new Menu();
        this.actionsMenu = menu;
        for (const button of [this.copyButton, this.saveButton, this.applyButton, this.recoverButton]) {
            if (button.hidden) continue;
            menu.addItem((item) => {
                item.setTitle(button.textContent ?? "")
                    .setDisabled(button.disabled)
                    .onClick(() => button.click());
            });
        }
        menu.onHide(() => {
            if (this.actionsMenu !== menu) return;
            this.actionsMenu = undefined;
        });
        const { right, bottom } = trigger.getBoundingClientRect();
        menu.showAtPosition({ x: right, y: bottom }, trigger.ownerDocument);
    }

    private addAction(container: HTMLElement, text: string, action: () => Promise<void>) {
        const button = container.createEl("button", { text });
        button.addEventListener("click", () => {
            if (button.hidden || button.disabled) return;
            fireAndForget(() => this.runSelectedAction(action));
        });
        return button;
    }

    private async runSelectedAction(action: () => Promise<void>) {
        if (this.acting) return;
        if (!this.selected || this.selected.revision !== this.sliderRevision) return;
        this.acting = true;
        this.updateActions();
        try {
            await action();
        } catch (error) {
            Logger($msg("History action failed. Reopen History to check the current revisions."), LOG_LEVEL_NOTICE);
            Logger(error, LOG_LEVEL_VERBOSE);
        } finally {
            this.acting = false;
            this.updateActions();
        }
    }

    private updateActions() {
        if (!this.recoverButton) return;
        const selected = this.selected;
        const hasBody = !!this.currentDoc;
        const head = selected && this.branches.some((branch) => branch.head === selected.revision);
        this.copyButton.disabled = this.acting || !hasBody || isImage(this.file);
        this.saveButton.disabled =
            this.acting || !this.currentDoc || !!splitDocumentPath(parseDocumentPath(this.currentDoc.path)).prefix;
        this.applyButton.hidden = !selected || (!head && !selected.deleted);
        this.applyButton.disabled = this.acting || !selected || (!selected.deleted && !hasBody);
        this.applyButton.setText(
            selected?.deleted
                ? head
                    ? $msg("Apply logical deletion to Vault")
                    : $msg("Restore deletion on the current winner")
                : $msg("Apply this revision to Vault")
        );
        this.recoverButton.hidden = !selected || (!!head && !selected.deleted);
        this.recoverButton.disabled = this.acting || !hasBody;
        this.recoverButton.setText(
            selected?.deleted
                ? $msg("Restore retained content as a new revision")
                : $msg("Restore content on the current winner")
        );
    }

    private async saveCopy() {
        const doc = this.currentDoc;
        if (!doc?._rev) return;
        const path = await this.history.saveCopy(doc);
        Logger($msg("Saved revision to ${FILE}", { FILE: path }), LOG_LEVEL_NOTICE);
    }

    private async applySelectedState() {
        const selected = this.selected;
        if (!selected) return;
        const head = this.branches.some((branch) => branch.head === selected.revision);
        const confirm = async (path: FilePath) => {
            if (this.selected !== selected) return false;
            const message = selected.deleted
                ? $msg("Apply logical deletion ${REVISION} to ${FILE}? The current Vault file will be removed.", {
                      REVISION: selected.revision,
                      FILE: path,
                  })
                : $msg("Apply database revision ${REVISION} to ${FILE}? The current Vault file will be overwritten.", {
                      REVISION: selected.revision,
                      FILE: path,
                  });
            const detail = head ? message : message + " " + $msg("This creates a new revision on the current winner.");
            const answer = await this.history.confirm(detail);
            return answer === "yes" && this.selected === selected;
        };
        const result = head
            ? await this.history.applyLeaf(selected, confirm)
            : await this.history.restoreDeletion(selected.revision, confirm);
        if (result.status === "cancelled") return;
        if (result.status === "folder") {
            Logger($msg("History.TargetIsFolder", { FILE: result.path }), LOG_LEVEL_NOTICE);
            return;
        }
        if (result.status === "applied") {
            Logger($msg("Applied revision ${REVISION} to the Vault.", { REVISION: result.revision }), LOG_LEVEL_NOTICE);
            this.close();
        } else if (result.status === "unconfirmed") {
            Logger(
                $msg(
                    "Could not confirm the Vault state and provenance for ${REVISION}. Inspect the file before retrying.",
                    { REVISION: result.revision }
                ),
                LOG_LEVEL_NOTICE
            );
            if ("cause" in result) Logger(result.cause, LOG_LEVEL_VERBOSE);
            this.close();
        } else {
            Logger($msg("The selected revision cannot be applied. Reopen History."), LOG_LEVEL_NOTICE);
        }
    }

    private async restoreContent() {
        const focusFile = async (path: string) => {
            const targetFile = this.app.vault.getFileByPath(path);
            if (targetFile) {
                const leaf = this.app.workspace.getLeaf(false);
                await leaf.openFile(targetFile);
            } else {
                Logger("Unable to display the file in the editor", LOG_LEVEL_NOTICE);
            }
        };
        const pathToWrite = stripPrefix(this.file);
        if (!isValidPath(pathToWrite)) {
            Logger("Path is not valid to write content.", LOG_LEVEL_INFO);
            return;
        }
        if (!this.currentDoc) {
            Logger("No active file loaded.", LOG_LEVEL_INFO);
            return;
        }
        const sourceRevision = this.currentDoc._rev;
        if (!sourceRevision) {
            Logger("The selected revision does not have a revision identifier.", LOG_LEVEL_NOTICE);
            return;
        }

        let result: Awaited<ReturnType<DocumentHistoryOperations["restoreContent"]>>;
        try {
            result = await this.history.restoreContent(sourceRevision);
        } catch (ex) {
            Logger(
                "Restoring the selected revision failed before Vault reflection completed. Review the file with 'Inspect conflicts and file/database differences' before retrying.",
                LOG_LEVEL_NOTICE
            );
            Logger(ex, LOG_LEVEL_VERBOSE);
            return;
        }

        if (result.status === "source-unavailable") {
            Logger(
                "The selected revision could not be restored because its content is no longer available.",
                LOG_LEVEL_NOTICE
            );
            return;
        }
        if (result.status === "current-unavailable") {
            Logger("The current database revision could not be read. The Vault was not changed.", LOG_LEVEL_NOTICE);
            return;
        }
        if (result.status === "unsupported-path") {
            Logger("Only an ordinary valid Vault path can be restored from Document History.", LOG_LEVEL_NOTICE);
            return;
        }
        if (result.status === "database-write-refused") {
            Logger(
                "The restored revision could not be created. The file may have changed during the operation, and the Vault was not changed.",
                LOG_LEVEL_NOTICE
            );
            return;
        }
        if (result.status === "stored-not-reflected") {
            Logger(
                "The restored revision was saved in the local database, but it could not be reflected to the Vault. Use 'Inspect conflicts and file/database differences' to review and apply it.",
                LOG_LEVEL_NOTICE
            );
            if (result.cause) {
                Logger(result.cause, LOG_LEVEL_VERBOSE);
            }
            this.close();
            return;
        }

        if (result.status === "unconfirmed") {
            if ("cause" in result) Logger(result.cause, LOG_LEVEL_VERBOSE);
            Logger(
                $msg(
                    "Could not confirm the Vault state and provenance for ${REVISION}. Inspect the file before retrying.",
                    { REVISION: result.revision }
                ),
                LOG_LEVEL_NOTICE
            );
            this.close();
            return;
        }
        if (result.conflictCheckError) {
            Logger(result.conflictCheckError, LOG_LEVEL_VERBOSE);
        }
        if (result.conflictsRemain === true) {
            Logger(
                "The selected content was restored as a new revision. Other versions remain unresolved; use 'Inspect conflicts and file/database differences' to review them.",
                LOG_LEVEL_NOTICE
            );
        } else if (result.conflictsRemain === false) {
            Logger("The selected content was restored as a new revision.", LOG_LEVEL_NOTICE);
        } else {
            Logger(
                "The selected content was restored as a new revision. LiveSync could not confirm whether other versions remain; use 'Inspect conflicts and file/database differences' to review the file.",
                LOG_LEVEL_NOTICE
            );
        }
        try {
            await focusFile(result.path);
        } catch (ex) {
            Logger("The restored file could not be opened in the editor.", LOG_LEVEL_NOTICE);
            Logger(ex, LOG_LEVEL_VERBOSE);
        }
        this.close();
    }
    override onClose() {
        const { contentEl } = this;
        ++this.treeRequest;
        this.actionsMenu?.hide();
        this.stopWatching?.();
        this.stopWatching = undefined;
        this.invalidateSelection();
        ++this.searchRequest;
        if (this.searchTimeout !== null) compatGlobal.clearTimeout(this.searchTimeout);
        contentEl.empty();
        for (const url of this.imageURLs.values()) URL.revokeObjectURL(url);
        this.imageURLs.clear();
    }
}
