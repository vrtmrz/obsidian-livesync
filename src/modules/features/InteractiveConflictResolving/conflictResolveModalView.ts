import { Platform } from "@/deps.ts";
import { DIFF_DELETE, DIFF_EQUAL, DIFF_INSERT } from "diff-match-patch";
import type { diff_result, FilePathWithPrefix } from "@vrtmrz/livesync-commonlib/compat/common/types";

/** Labels and actions for the displayed revision pair, using the path identity captured when the dialogue was created. */
export type ConflictResolveModalPresentation = {
    ordinaryManualMode: boolean;
    matchingPaths: boolean;
    showRevisionPaths: boolean;
    /** The recorded paths differ only in case, including any parent directories. */
    hasPathCaseDifference: boolean;
    leftRevisionName: string;
    rightRevisionName: string;
    /** Filename selection requires two live text revisions with different content in the same directory. */
    canConcatFilenameCaseConflict: boolean;
};

function appendDiffFragment(container: HTMLDivElement, text: string, cls: string): void {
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

function appendVersionInfo(
    container: HTMLDivElement,
    cls: string,
    name: string,
    date: string,
    path?: FilePathWithPrefix
): void {
    const line = path
        ? container.createDiv({ cls: [cls, "conflict-version-info"] })
        : container.createSpan({ cls });
    line.createSpan({ text: name, cls: "conflict-dev-name" });
    if (path) {
        const pathElement = line.createSpan({ text: path, cls: "conflict-version-path" });
        if (Platform.isMobile) pathElement.setAttribute("tabindex", "0");
        line.createDiv({ text: date, cls: "conflict-version-date" });
    } else {
        line.appendText(": " + date);
        container.createEl("br");
    }
}

/** Add the conflict heading and navigation controls. Return the indicator updated when a difference is selected. */
export function renderHeader(
    contentEl: HTMLElement,
    filename: FilePathWithPrefix,
    hasPathCaseDifference: boolean,
    navigateDiff: (direction: "prev" | "next") => void
): HTMLSpanElement {
    const diffOptionsRow = contentEl.createDiv("");
    diffOptionsRow.addClass("diff-options-row");
    diffOptionsRow.createSpan({ text: hasPathCaseDifference ? "Path case differs" : filename });

    const diffNavContainer = diffOptionsRow.createDiv("");
    diffNavContainer.addClass("diff-nav");
    diffNavContainer.createEl("button", { text: "\u25B2 Prev" }, (button) => {
        button.addClass("diff-nav-btn");
        button.addEventListener("click", () => navigateDiff("prev"));
    });
    diffNavContainer.createEl("button", { text: "\u25BC Next" }, (button) => {
        button.addClass("diff-nav-btn");
        button.addEventListener("click", () => navigateDiff("next"));
    });
    const diffNavIndicator = diffNavContainer.createSpan({ text: "\u2014" });
    diffNavIndicator.addClass("diff-nav-indicator");
    return diffNavIndicator;
}

/** Render the text differences, or show the size-limit message when the comparison is too large to display. */
export function renderDiff(contentEl: HTMLElement, result: diff_result): HTMLDivElement {
    const diffView = contentEl.createDiv({ cls: ["op-scrollable", "ls-dialog", "conflict-diff"] });
    let diffLength = 0;
    for (const [operation, text] of result.diff) {
        diffLength += text.length;
        if (diffLength > 100 * 1024) {
            continue;
        }
        if (operation == DIFF_DELETE) {
            appendDiffFragment(diffView, text, "deleted");
        } else if (operation == DIFF_EQUAL) {
            appendDiffFragment(diffView, text, "normal");
        } else if (operation == DIFF_INSERT) {
            appendDiffFragment(diffView, text, "added");
        }
    }

    if (diffLength > 100 * 1024) {
        diffView.empty();
        diffView.setText("(Too large diff to display)");
    }
    return diffView;
}

/** Label each revision with its modification time, deletion state, and recorded path when shown. */
export function renderRevisionInfo(
    contentEl: HTMLElement,
    result: diff_result,
    presentation: ConflictResolveModalPresentation
): void {
    const revisionInfo = contentEl.createDiv("");
    revisionInfo.addClass("ls-dialog");
    const leftDate = new Date(result.left.mtime).toLocaleString() + (result.left.deleted ? " (Deleted)" : "");
    const rightDate = new Date(result.right.mtime).toLocaleString() + (result.right.deleted ? " (Deleted)" : "");
    appendVersionInfo(
        revisionInfo,
        "deleted",
        presentation.leftRevisionName,
        leftDate,
        presentation.showRevisionPaths ? result.left.path : undefined
    );
    appendVersionInfo(
        revisionInfo,
        "added",
        presentation.rightRevisionName,
        rightDate,
        presentation.showRevisionPaths ? result.right.path : undefined
    );
}
