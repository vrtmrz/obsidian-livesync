import { DIFF_EQUAL, DIFF_DELETE, diff_match_patch } from "@/deps.ts";
import type { LoadedEntry } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { readContent } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import { readString } from "@vrtmrz/livesync-commonlib/compat/string_and_binary/convert";

export const deletedRevisionNotice = "(At this revision, the file has been deleted)";

export function isImage(path: string) {
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    return ["png", "jpg", "jpeg", "gif", "bmp", "webp"].includes(ext);
}

/** Read the loaded representation once. Preserve image bytes and decode other binary-backed previews as UTF-8. */
export function readDocument(entry: LoadedEntry) {
    const content = readContent(entry);
    if (typeof content === "string") return content;
    const bytes = new Uint8Array(content);
    return isImage(entry.path) ? bytes : readString(bytes);
}

function appendHighlightedText(container: HTMLElement, text: string, keyword: string) {
    if (!keyword) {
        container.appendText(text);
        return;
    }
    const escapedKeyword = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escapedKeyword, "gi");
    let lastIndex = 0;
    for (const match of text.matchAll(regex)) {
        const index = match.index ?? 0;
        if (index > lastIndex) {
            container.appendText(text.slice(lastIndex, index));
        }
        container.createEl("mark", { text: match[0] });
        lastIndex = index + match[0].length;
    }
    if (lastIndex < text.length) {
        container.appendText(text.slice(lastIndex));
    }
}

function appendImageDiff(view: HTMLElement, baseSrc: string, overlaySrc?: string) {
    const wrap = view.createDiv({ cls: "ls-imgdiff-wrap" });
    const overlay = wrap.createDiv({ cls: "overlay" });
    overlay.createEl("img", { cls: "img-base" }, (img) => {
        img.src = baseSrc;
    });
    if (overlaySrc) {
        overlay.createEl("img", { cls: "img-overlay" }, (img) => {
            img.src = overlaySrc;
        });
    }
}

function imageURL(urls: Map<string, string>, key: string, data: Uint8Array<ArrayBuffer>) {
    const previous = urls.get(key);
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
    urls.set(key, url);
    return url;
}

/** Render one loaded revision and return the text available to the clipboard action. */
/** Render the selected revision, optionally comparing it with the next available ancestor on this branch. */
export function renderHistoryPreview(
    view: HTMLElement,
    current: LoadedEntry,
    older: LoadedEntry | false,
    urls: Map<string, string>,
    options: { path: string; keyword: string; diffOnly: boolean; deleted: boolean }
): string {
    const content = readDocument(current);
    const image = typeof content !== "string" && isImage(options.path);
    view.empty();
    view.toggleClass("op-pre", !image);
    if (options.deleted) {
        if (image) view.createDiv({ text: deletedRevisionNotice });
        else view.appendText(deletedRevisionNotice + "\n");
    }
    if (typeof content !== "string") {
        if (image) {
            const overlay = older && readDocument(older);
            appendImageDiff(
                view,
                imageURL(urls, "base", content),
                overlay && typeof overlay !== "string" ? imageURL(urls, "overlay", overlay) : undefined
            );
        } else {
            view.appendText("Binary file");
        }
        return "";
    }

    const previous = older && readDocument(older);
    if (typeof previous !== "string") {
        appendHighlightedText(view, content, options.keyword);
        return content;
    }
    const dmp = new diff_match_patch();
    const diff = dmp.diff_main(previous, content);
    dmp.diff_cleanupSemantic(diff);
    let omitted = false;
    for (const [operation, text] of diff) {
        if (operation === DIFF_EQUAL && options.diffOnly) {
            if (!omitted) view.appendText("\n...\n");
            omitted = true;
            continue;
        }
        omitted = false;
        const cls =
            operation === DIFF_EQUAL
                ? "history-normal"
                : operation === DIFF_DELETE
                  ? "history-deleted"
                  : "history-added";
        appendHighlightedText(view.createSpan({ cls }), text, options.keyword);
    }
    return content;
}
