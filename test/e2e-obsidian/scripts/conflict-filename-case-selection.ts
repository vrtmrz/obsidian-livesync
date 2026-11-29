import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { displayRev } from "@vrtmrz/livesync-commonlib/compat/common/utils";
import type { Locator, Page } from "playwright";
import { waitForLocalDatabaseEntry } from "../runner/liveSyncWorkflow.ts";
import { withObsidianPage } from "../runner/ui.ts";
import type { ObsidianLiveSyncSession } from "../runner/session.ts";
import {
    baseContent,
    conflictDialogue,
    createAndOpenBaseFile,
    createManualConflict,
    readConflictFixture,
    readStoredRevisionPaths,
    uiTimeoutMs,
    waitForConflictChecks,
    waitForConflictCount,
    type ConflictFixture,
    type StoredRevisionPath,
} from "./conflict-dialog-fixture.ts";

type FilenameCaseAction = "keep" | "concat-winner" | "concat-other";

type FilenameCaseSelection = {
    action: FilenameCaseAction;
    narrowScreen: boolean;
    original: string;
    renamed: string;
    renamedText: string;
    fixture: ConflictFixture;
    candidates: StoredRevisionPath[];
    selected: StoredRevisionPath;
};

type FilenameCaseLabels = { selectedLabel: string; filenameLabels: string[] };
type FilenameCaseScreenshotOptions = { path: string; style: string };



async function seedFilenameCaseSelection(
    cliBinary: string,
    session: ObsidianLiveSyncSession,
    vaultPath: string,
    action: FilenameCaseAction,
    narrowScreen: boolean
): Promise<FilenameCaseSelection> {
    const prefix = narrowScreen ? "release-notes-".repeat(12) : "conflict-dialog-";
    const original = prefix + action + "-filename.md";
    const renamed = prefix + action + "-Filename.md";
    const originalText = "Before\nShared line\n";
    const renamedText = "Shared line\nAfter\n";
    await writeFile(join(vaultPath, original), baseContent, { flag: "wx" });
    const base = await waitForLocalDatabaseEntry(cliBinary, session.cliEnv, original);
    const fixture = await createManualConflict(
        cliBinary,
        session.cliEnv,
        base.rev,
        [
            { path: original, content: originalText },
            { path: renamed, content: renamedText },
        ],
        original
    );
    if (fixture.conflicts.length !== 1) {
        throw new Error("Expected exactly two filename-case versions: " + JSON.stringify(fixture));
    }
    const candidates = await readStoredRevisionPaths(cliBinary, session.cliEnv, original, [
        fixture.currentRev,
        ...fixture.conflicts,
    ]);
    const renamedRevision = candidates.find(({ path }) => path === renamed);
    if (!renamedRevision || !candidates.some(({ path }) => path === original)) {
        throw new Error("Could not seed both exact filename spellings: " + JSON.stringify(candidates));
    }
    const selected = {
        keep: renamedRevision,
        "concat-winner": candidates[0],
        "concat-other": candidates[1],
    }[action];
    return {
        action,
        narrowScreen,
        original,
        renamed,
        renamedText,
        fixture,
        candidates,
        selected,
    };
}

async function readFilenameCaseLabels(
    page: Page,
    modal: Locator,
    selection: FilenameCaseSelection
): Promise<FilenameCaseLabels> {
    let selectedLabel = "";
    const filenameLabels: string[] = [];
    for (const candidate of selection.candidates) {
        const version = modal
            .locator(".conflict-version-info")
            .filter({ has: page.getByText(candidate.path, { exact: true }) });
        const label = await version.locator(".conflict-dev-name").innerText({ timeout: uiTimeoutMs });
        if (!label.startsWith("Rev " + displayRev(candidate.rev)) || !candidate.rev.startsWith(label.slice(4))) {
            throw new Error("Unexpected label " + label + " for revision " + candidate.rev + ".");
        }
        await modal.getByRole("button", { name: "Use " + label, exact: true }).waitFor({ timeout: uiTimeoutMs });
        filenameLabels.push(label + " " + basename(candidate.path));
        if (candidate.rev === selection.selected.rev) {
            selectedLabel = label;
        }
    }
    return { selectedLabel, filenameLabels };
}

async function verifyFilenameCaseLayout(modal: Locator, narrowScreen: boolean): Promise<void> {
    if (narrowScreen) {
        const diff = modal.locator(".op-scrollable");
        const height = await diff.evaluate((element) => ({
            visible: element.clientHeight,
            line: element.querySelector(".added")?.getBoundingClientRect().height ?? 0,
        }));
        if (height.line === 0 || height.visible < Math.floor(height.line)) {
            throw new Error("The mobile filename comparison has no readable line of diff: " + JSON.stringify(height));
        }
        const overflows = await modal.locator(".modal-content").evaluate((element) => element.scrollWidth > element.clientWidth);
        if (overflows) {
            throw new Error("The mobile filename comparison requires horizontal scrolling.");
        }
        const versionRowsFit = await modal.locator(".conflict-version-info").evaluateAll((rows) =>
            rows.every((row) => {
                const date = row.querySelector(".conflict-version-date")?.getBoundingClientRect();
                const path = row.querySelector(".conflict-version-path");
                const label = row.querySelector(".conflict-dev-name")?.getBoundingClientRect();
                if (!path || !date || !label) return false;
                const firstPathLine = path.getBoundingClientRect();
                const style = getComputedStyle(path);
                path.scrollLeft = path.scrollWidth;
                const scrolledToEnd =
                    path.scrollLeft > 0 && path.scrollLeft + path.clientWidth >= path.scrollWidth - 1;
                const revAfterScroll = row.querySelector(".conflict-dev-name")!.getBoundingClientRect();
                const dateAfterScroll = row.querySelector(".conflict-version-date")!.getBoundingClientRect();
                path.scrollLeft = 0;
                const bounds = row.getBoundingClientRect();
                return (
                    style.whiteSpace === "nowrap" &&
                    ["auto", "scroll"].includes(style.overflowX) &&
                    scrolledToEnd &&
                    revAfterScroll.left === label.left &&
                    dateAfterScroll.left === date.left &&
                    Math.abs(label.top - firstPathLine.top) <= 2 &&
                    firstPathLine.left >= label.right - 1 &&
                    date.top >= path.getBoundingClientRect().bottom - 1 &&
                    Math.abs(date.left - bounds.left) <= 1 &&
                    Math.abs(date.width - bounds.width) <= 1
                );
            })
        );
        if (!versionRowsFit) {
            throw new Error(
                "Only the filename should scroll on mobile; its revision and modification time must stay in place."
            );
        }
        return;
    }

    const desktopPathWraps = await modal
        .locator(".conflict-version-path")
        .first()
        .evaluate(
            (path) =>
                getComputedStyle(path).whiteSpace !== "nowrap" &&
                !["scroll", "auto"].includes(getComputedStyle(path).overflowX)
        );
    if (!desktopPathWraps) throw new Error("Desktop filenames must retain normal line wrapping.");
}

async function verifyMobileFilenameMenuTitles(menu: Locator): Promise<void> {
    const titlesFit = await menu.locator(".menu-item-title").evaluateAll((titles) =>
        titles.every((title) => {
            const rev = title.querySelector(".conflict-filename-menu-revision");
            const name = title.querySelector(".conflict-filename-menu-basename");
            if (!rev || !name) return false;
            const text = document.createRange();
            text.selectNodeContents(rev);
            const box = title.getBoundingClientRect();
            const nameBox = name.getBoundingClientRect();
            return (
                box.left >= -1 &&
                box.right <= window.innerWidth + 1 &&
                box.top >= -1 &&
                box.bottom <= window.innerHeight + 1 &&
                Array.from(text.getClientRects()).every(
                    (rect) =>
                        rect.left >= box.left - 1 &&
                        rect.right <= nameBox.left + 1 &&
                        rect.top >= box.top - 1 &&
                        rect.bottom <= box.bottom + 1
                ) &&
                nameBox.width > 0 &&
                name.scrollWidth > name.clientWidth &&
                getComputedStyle(name).textOverflow === "ellipsis"
            );
        })
    );
    if (!titlesFit) {
        throw new Error("The mobile menu must show the revision and abbreviate only the long filename.");
    }
}

async function verifyOpenFilenameMenu(
    page: Page,
    menu: Locator,
    filenameChoice: Locator,
    labels: FilenameCaseLabels,
    narrowScreen: boolean,
    screenshotOptions: FilenameCaseScreenshotOptions
): Promise<void> {
    const choiceElement = await filenameChoice.elementHandle({ timeout: uiTimeoutMs });
    if (!choiceElement) throw new Error("The selected filename is missing from the menu.");
    await choiceElement.waitForElementState("stable", { timeout: uiTimeoutMs });
    const menuItems = await menu.locator(".menu-item-title").allTextContents();
    if (menuItems.length !== 2 || !labels.filenameLabels.every((label) => menuItems.includes(label))) {
        throw new Error("Unexpected filenames or revisions in the menu: " + JSON.stringify(menuItems));
    }
    if (narrowScreen) {
        await verifyMobileFilenameMenuTitles(menu);
    }
    await page.screenshot(screenshotOptions);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: uiTimeoutMs });
}

async function verifyUnselectedConflict(
    cliBinary: string,
    env: NodeJS.ProcessEnv,
    vaultPath: string,
    selection: FilenameCaseSelection
): Promise<void> {
    const open = await readConflictFixture(cliBinary, env, selection.original);
    if (
        open.currentRev !== selection.fixture.currentRev ||
        open.conflicts.length !== 1 ||
        open.conflicts[0] !== selection.fixture.conflicts[0]
    ) {
        throw new Error("The revision tree changed before a revision or filename was selected.");
    }
    const names = await readdir(vaultPath);
    if (
        !names.includes(selection.original) ||
        names.includes(selection.renamed) ||
        (await readFile(join(vaultPath, selection.original), "utf8")) !== baseContent
    ) {
        throw new Error("The Vault filename or body changed before a revision or filename was selected.");
    }
}

async function resolveFilenameCaseInObsidian(
    cliBinary: string,
    page: Page,
    selection: FilenameCaseSelection,
    session: ObsidianLiveSyncSession,
    vaultPath: string
): Promise<void> {
    if (selection.narrowScreen) {
        await page.setViewportSize({ width: 320, height: 568 });
    }
    // Opening the seeded file schedules the ordinary conflict check.
    await createAndOpenBaseFile(cliBinary, session.cliEnv, selection.original);
    const modal = conflictDialogue(page, selection.original);
    const labels = await readFilenameCaseLabels(page, modal, selection);
    await verifyFilenameCaseLayout(modal, selection.narrowScreen);

    const concat = modal.getByRole("button", { name: "Concat both as\u2026", exact: true });
    await concat.waitFor({ timeout: uiTimeoutMs });
    if (await modal.getByRole("button", { name: "Concat both", exact: true }).count()) {
        throw new Error("A filename-case conflict offered concatenation without selecting a filename.");
    }
    const menu = page.locator(".menu:visible").last();
    const filenameChoice = menu
        .locator(".menu-item")
        .filter({ has: page.getByText(labels.selectedLabel + " " + basename(selection.selected.path), { exact: true }) });
    if (await filenameChoice.isVisible()) {
        throw new Error("The filename choices must stay hidden until Concat both as\u2026 is opened.");
    }
    const diagnostics = process.env.E2E_OBSIDIAN_DIAGNOSTICS_DIR ?? "/tmp/obsidian-livesync-e2e";
    await mkdir(diagnostics, { recursive: true });
    const subject = selection.action === "keep" ? "filename-case-conflict" : "filename-case-concat";
    const screenshotOptions = {
        path: join(diagnostics, subject + (selection.narrowScreen ? "-mobile" : "") + ".png"),
        style: ".notice-container { visibility: hidden !important; }",
    };
    if (selection.action !== "keep") {
        await concat.focus();
        await page.keyboard.press("Enter");
        await verifyOpenFilenameMenu(page, menu, filenameChoice, labels, selection.narrowScreen, screenshotOptions);
    }
    await verifyUnselectedConflict(cliBinary, session.cliEnv, vaultPath, selection);
    if (selection.action === "keep") {
        await modal.locator(".modal").screenshot(screenshotOptions);
        await modal
            .getByRole("button", { name: "Use " + labels.selectedLabel, exact: true })
            .click({ timeout: uiTimeoutMs });
        return;
    }
    await concat.click({ timeout: uiTimeoutMs });
    await filenameChoice.click({ timeout: uiTimeoutMs });
}

async function verifyResolvedFilenameCaseSelection(
    cliBinary: string,
    session: ObsidianLiveSyncSession,
    vaultPath: string,
    selection: FilenameCaseSelection
): Promise<void> {
    const resolved = await waitForConflictCount(cliBinary, session.cliEnv, 0, selection.original);
    await waitForConflictChecks(cliBinary, session.cliEnv);
    const [stored] = await readStoredRevisionPaths(cliBinary, session.cliEnv, selection.original, [resolved.currentRev]);
    const correctRevision =
        selection.action === "keep"
            ? resolved.currentRev === selection.selected.rev
            : resolved.currentParentRev === selection.fixture.currentRev;
    const expectedText =
        selection.action === "keep" ? selection.renamedText : "Before\nShared line\nAfter\n";
    const names = await readdir(vaultPath);
    if (
        !correctRevision ||
        stored.path !== selection.selected.path ||
        !names.includes(selection.selected.path) ||
        names.includes(selection.selected.path === selection.original ? selection.renamed : selection.original) ||
        (await readFile(join(vaultPath, selection.selected.path), "utf8")) !== expectedText
    ) {
        throw new Error(
            "Unexpected revision, filename, or Vault content after " +
                selection.action +
                ": " +
                JSON.stringify({ selected: selection.selected, stored, resolved })
        );
    }
}

export async function verifyFilenameCaseSelection(
    cliBinary: string,
    session: ObsidianLiveSyncSession,
    vaultPath: string,
    action: FilenameCaseAction = "keep",
    narrowScreen = false
): Promise<void> {
    const selection = await seedFilenameCaseSelection(cliBinary, session, vaultPath, action, narrowScreen);
    await withObsidianPage(session.remoteDebuggingPort, async (page) => {
        await resolveFilenameCaseInObsidian(cliBinary, page, selection, session, vaultPath);
    });
    await verifyResolvedFilenameCaseSelection(cliBinary, session, vaultPath, selection);
    console.log(
        "Verified filename-case choice " +
            action +
            ", stored filename, revision ancestry, and Vault content."
    );
}
