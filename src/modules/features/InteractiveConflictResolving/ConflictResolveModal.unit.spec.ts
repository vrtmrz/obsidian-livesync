import { describe, expect, it, vi } from "vitest";
import { POSTPONED, ConflictResolveModal, createConflictResolveDialogueFactory } from "./ConflictResolveModal.ts";
import { App, Menu as ObsidianMenu, Platform as ObsidianPlatform } from "@/deps.ts";
import {
    CANCELLED,
    LEAVE_TO_SUBSEQUENT,
    type diff_result,
    type FilePathWithPrefix,
} from "@vrtmrz/livesync-commonlib/compat/common/types";
import { EVENT_CONFLICT_CANCELLED, EVENT_PLUGIN_UNLOADED, eventHub } from "@/common/events.ts";

type MockMenuItem = {
    title: string;
    parts: Array<{ className: string; textContent: string }>;
    select: () => void;
};
type MockMenu = {
    items: MockMenuItem[];
    showAtPosition: ReturnType<typeof vi.fn>;
    hide: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    dismiss: () => void;
    select: (index: number) => void;
    isShown: boolean;
};

vi.mock("@/deps.ts", () => {
    type MockNode = {
        className: string;
        textContent: string;
        children: MockNode[];
        createSpan: (options: { cls: string; text?: string }) => MockNode;
        appendText: (text: string) => void;
    };
    const createMockNode = (text = "", className = ""): MockNode => ({
        className,
        get textContent() {
            return text + this.children.map((child) => child.textContent).join("");
        },
        children: [],
        createSpan({ cls, text }) {
            const span = createMockNode(text, cls);
            this.children.push(span);
            return span;
        },
        appendText(text) {
            this.children.push(createMockNode(text));
        },
    });
    vi.stubGlobal("createFragment", (build: (container: MockNode) => void) => {
        const fragment = createMockNode();
        build(fragment);
        return fragment;
    });

    return {
        App: class App {},
        Platform: { isMobile: false },
        Modal: class Modal {
            createdButtons: string[] = [];
            readonly buttonClicks = new Map<string, () => void>();
            readonly buttonElements = new Map<string, Record<string, unknown>>();
            readonly createdElements: Array<{
                tag: string;
                cls?: string | string[];
                text?: string;
                element: Record<string, unknown>;
            }> = [];

            private createElement(tag = "div", options?: unknown): Record<string, unknown> {
                const option =
                    typeof options === "object" && options !== null ? (options as Record<string, unknown>) : {};
                const element: Record<string, unknown> = {
                    addClass: vi.fn(),
                    addEventListener: vi.fn(),
                    appendText: vi.fn(),
                    classList: {
                        add: vi.fn(),
                        remove: vi.fn(),
                    },
                    empty: vi.fn(),
                    getBoundingClientRect: vi.fn(() => ({ left: 12, right: 34, top: 56, bottom: 78 })),
                    ownerDocument: {
                        mockDocument: true,
                        adoptNode: vi.fn((node: MockNode) => node),
                    },
                    querySelector: vi.fn(() => null),
                    querySelectorAll: vi.fn(() => []),
                    scrollIntoView: vi.fn(),
                    setAttribute: vi.fn(),
                    setText: vi.fn(),
                };
                element.createDiv = vi.fn((childOptions?: unknown) => this.createElement("div", childOptions));
                element.createEl = vi.fn((_tag: string, _options?: unknown, callback?: (child: unknown) => void) => {
                    const child = this.createElement(_tag, _options);
                    if (_tag === "button" && typeof _options === "object" && _options !== null && "text" in _options) {
                        const label = String((_options as { text: unknown }).text);
                        this.createdButtons.push(label);
                        this.buttonElements.set(label, child);
                        child.addEventListener = vi.fn((event: string, listener: () => void) => {
                            if (event === "click") {
                                this.buttonClicks.set(label, listener);
                            }
                        });
                    }
                    callback?.(child);
                    return child;
                });
                element.createSpan = vi.fn((spanOptions?: unknown) => this.createElement("span", spanOptions));
                this.createdElements.push({
                    tag,
                    cls:
                        (option.cls as string | string[] | undefined) ??
                        (typeof options === "string" ? options : undefined),
                    text: typeof option.text === "string" ? option.text : undefined,
                    element,
                });
                return element;
            }

            contentEl = this.createElement("div");
            titleEl = {
                setText: vi.fn(),
            };

            close() {
                (this as { onClose?: () => void }).onClose?.();
            }
        },
        Menu: class Menu {
            static instances: MockMenu[] = [];

            items: MockMenuItem[] = [];
            isShown = false;
            private hideCallback?: () => void;
            readonly showAtPosition = vi.fn((_position: unknown, _doc?: Document) => {
                this.isShown = true;
                return this;
            });
            readonly hide = vi.fn(() => {
                this.dismiss();
                return this;
            });
            readonly close = vi.fn(() => {
                this.dismiss();
            });

            constructor() {
                Menu.instances.push(this as unknown as MockMenu);
            }

            addItem(
                callback: (item: {
                    setTitle: (title: string) => unknown;
                    onClick: (listener: () => void) => unknown;
                }) => unknown
            ) {
                const entry: MockMenuItem = { title: "", parts: [], select: () => {} };
                const item = {
                    setTitle: (title: string | DocumentFragment) => {
                        entry.title = typeof title === "string" ? title : (title.textContent ?? "");
                        if (typeof title !== "string") {
                            const titleNode = (title as unknown as MockNode).children[0];
                            entry.parts = (titleNode?.children ?? [])
                                .filter((part) => part.className !== "")
                                .map((part) => ({ className: part.className, textContent: part.textContent }));
                        }
                        return item;
                    },
                    onClick: (listener: () => void) => {
                        entry.select = listener;
                        return item;
                    },
                };
                callback(item);
                this.items.push(entry);
                return this;
            }

            onHide(callback: () => void) {
                this.hideCallback = callback;
            }

            dismiss() {
                if (!this.isShown) return;
                this.isShown = false;
                this.hideCallback?.();
            }

            select(index: number) {
                this.dismiss();
                this.items[index].select();
            }
        },
    };
});

const mockMenus = (ObsidianMenu as unknown as { instances: MockMenu[] }).instances;

const conflict: diff_result = {
    left: { rev: "2-left", data: "left", ctime: 1, mtime: 2 },
    right: { rev: "2-right", data: "right", ctime: 1, mtime: 2 },
    diff: [],
};

function ordinaryRevision(generation: number, prefix: string, fill = "0"): string {
    return generation + "-" + prefix.padEnd(32, fill);
}

function filenameConflict(
    options: {
        leftRev?: string;
        rightRev?: string;
        leftPath?: FilePathWithPrefix;
        rightPath?: FilePathWithPrefix;
        leftData?: string;
        rightData?: string;
        leftDeleted?: boolean;
        rightDeleted?: boolean;
        datatype?: "plain" | "newnote";
    } = {}
): diff_result {
    const filename = "notes/Name.md" as FilePathWithPrefix;
    const leftData = options.leftData ?? "left body";
    const rightData = options.rightData ?? "right body";
    const left = {
        ...conflict.left,
        rev: options.leftRev ?? ordinaryRevision(2, "123456"),
        path: options.leftPath ?? filename,
        data: leftData,
        ...(options.leftDeleted ? { deleted: true } : {}),
        ...(options.datatype ? { datatype: options.datatype } : {}),
    };
    const right = {
        ...conflict.right,
        rev: options.rightRev ?? ordinaryRevision(3, "abcdef"),
        path: options.rightPath ?? ("notes/name.md" as FilePathWithPrefix),
        data: rightData,
        ...(options.rightDeleted ? { deleted: true } : {}),
        ...(options.datatype ? { datatype: options.datatype } : {}),
    };
    const diff: diff_result["diff"] =
        leftData === rightData
            ? [[0, leftData]]
            : [
                  [-1, leftData],
                  [1, rightData],
              ];
    return { left, right, diff };
}

type ModalTestUI = {
    createdButtons: string[];
    buttonClicks: Map<string, () => void>;
    buttonElements: Map<string, Record<string, unknown>>;
    createdElements: Array<{
        tag: string;
        cls?: string | string[];
        text?: string;
        element: Record<string, unknown>;
    }>;
};

function modalUI(modal: ConflictResolveModal): ModalTestUI {
    return modal as unknown as ModalTestUI;
}

function hasClass(cls: string | string[] | undefined, expected: string): boolean {
    return Array.isArray(cls) ? cls.includes(expected) : cls === expected;
}

describe("ConflictResolveModal result lifecycle", () => {
    it("returns a response which closes the dialogue before the caller begins waiting", async () => {
        const modal = new ConflictResolveModal({} as never, "early-response.md" as FilePathWithPrefix, conflict);

        modal.sendResponse(POSTPONED);
        const result = await Promise.race([
            modal.waitForResult(),
            new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 250)),
        ]);

        expect(result).toBe(POSTPONED);
    });

    it("cancels the previous same-path dialogue without cancelling the replacement", async () => {
        const filename = "same-path.md" as FilePathWithPrefix;
        const result = filenameConflict({ datatype: "plain" });
        const previous = new ConflictResolveModal({} as never, filename, result);
        const replacement = new ConflictResolveModal({} as never, filename, result);
        previous.onOpen();
        const ui = modalUI(previous);
        const menuIndex = mockMenus.length;
        ui.buttonClicks.get("Concat both as…")!();
        const menu = mockMenus[menuIndex]!;

        replacement.onOpen();
        const previousResult = await Promise.race([
            previous.waitForResult(),
            new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 250)),
        ]);
        const replacementState = await Promise.race([
            replacement.waitForResult(),
            new Promise<"still-open">((resolve) => setTimeout(() => resolve("still-open"), 25)),
        ]);

        menu.select(0);
        replacement.sendResponse(CANCELLED);

        expect(menu.hide).toHaveBeenCalled();
        expect(menu.isShown).toBe(false);
        expect(previous.response).toBe(CANCELLED);
        expect(previousResult).toBe(CANCELLED);
        expect(replacementState).toBe("still-open");
    });

    it("closes for an external resolution of the same file and ignores other files", async () => {
        const filename = "resolved-elsewhere.md" as FilePathWithPrefix;
        const modal = new ConflictResolveModal({} as never, filename, conflict);
        modal.onOpen();

        eventHub.emitEvent(EVENT_CONFLICT_CANCELLED, "other.md" as FilePathWithPrefix);
        const stateAfterOtherFile = await Promise.race([
            modal.waitForResult(),
            new Promise<"still-open">((resolve) => setTimeout(() => resolve("still-open"), 25)),
        ]);
        eventHub.emitEvent(EVENT_CONFLICT_CANCELLED, filename);

        await expect(modal.waitForResult()).resolves.toBe(CANCELLED);
        expect(stateAfterOtherFile).toBe("still-open");
    });

    it("closes and completes its result when the plug-in unloads", async () => {
        const modal = new ConflictResolveModal({} as never, "open-during-unload.md" as FilePathWithPrefix, conflict);
        modal.onOpen();

        eventHub.emitEvent(EVENT_PLUGIN_UNLOADED);
        const result = await Promise.race([
            modal.waitForResult(),
            new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 25)),
        ]);
        modal.sendResponse(CANCELLED);

        expect(result).toBe(CANCELLED);
    });

    it.each([
        ["Use Rev 2-123456", ordinaryRevision(3, "abcdef")],
        ["Use Rev 3-abcdef", ordinaryRevision(2, "123456")],
    ])(
        "uses the selected short revision label for an equal-content filename conflict: %s",
        async (choice, deletedRevision) => {
            const result = filenameConflict({ leftData: "Matching content", rightData: "Matching content" });
            const modal = new ConflictResolveModal({} as never, result.left.path!, result);
            const ui = modalUI(modal);

            modal.onOpen();

            expect(ui.createdButtons).toContain("Use Rev 2-123456");
            expect(ui.createdButtons).toContain("Use Rev 3-abcdef");
            expect(ui.createdButtons).not.toContain("Concat both as…");
            expect(
                ui.createdElements.some(
                    (node) => hasClass(node.cls, "conflict-version-path") && node.text === result.left.path
                )
            ).toBe(true);
            expect(
                ui.createdElements.some(
                    (node) => hasClass(node.cls, "conflict-version-path") && node.text === result.right.path
                )
            ).toBe(true);
            expect(ui.createdElements.filter((node) => hasClass(node.cls, "conflict-version-date"))).toHaveLength(2);

            ui.buttonClicks.get(choice)!();
            await expect(modal.waitForResult()).resolves.toBe(deletedRevision);
        }
    );

    it.each([0, 1] as const)("offers the filename choice according to path identity version %s", (version) => {
        const result = filenameConflict({
            leftPath: "K.md" as FilePathWithPrefix,
            rightPath: "\u212a.md" as FilePathWithPrefix,
            datatype: "plain",
        });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result, undefined, undefined, {
            pathNormalizationVersion: version,
        });

        modal.onOpen();

        expect(modalUI(modal).createdButtons).toContain(version === 0 ? "Concat both as…" : "Concat both");
        modal.sendResponse(CANCELLED);
    });

    it("reads current path identity settings when each dialogue is created", () => {
        const settingService = {
            pathNormalizationVersion: 0 as 0 | 1,
            currentSettings() {
                return { pathNormalizationVersion: this.pathNormalizationVersion };
            },
        };
        const readSettings = vi.spyOn(settingService, "currentSettings");
        const createDialogue = createConflictResolveDialogueFactory(new App(), settingService);
        const result = filenameConflict({
            leftPath: "K.md" as FilePathWithPrefix,
            rightPath: "\u212a.md" as FilePathWithPrefix,
            datatype: "plain",
        });
        const firstDialogue = createDialogue("first-dialogue.md" as FilePathWithPrefix, result);
        settingService.pathNormalizationVersion = 1;
        const secondDialogue = createDialogue("second-dialogue.md" as FilePathWithPrefix, result);

        expect(readSettings).toHaveBeenCalledTimes(2);

        firstDialogue.onOpen();
        secondDialogue.onOpen();

        expect(modalUI(firstDialogue).createdButtons).toContain("Concat both as…");
        expect(modalUI(secondDialogue).createdButtons).toContain("Concat both");

        firstDialogue.close();
        secondDialogue.close();
    });

    it("uses full revisions when the six-character labels collide", async () => {
        const leftRev = ordinaryRevision(2, "abcdef", "1");
        const rightRev = ordinaryRevision(2, "abcdef", "2");
        const result = filenameConflict({
            leftRev,
            rightRev,
            leftPath: "notes/same.md" as FilePathWithPrefix,
            rightPath: "notes/same.md" as FilePathWithPrefix,
        });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);
        const ui = modalUI(modal);

        modal.onOpen();

        expect(ui.createdButtons).toContain("Use Rev " + leftRev);
        expect(ui.createdButtons).toContain("Use Rev " + rightRev);
        ui.buttonClicks.get("Use Rev " + rightRev)!();
        await expect(modal.waitForResult()).resolves.toBe(leftRev);
    });

    it("makes the filename comparison path keyboard-scrollable on mobile only", () => {
        const platform = ObsidianPlatform as unknown as { isMobile: boolean };
        const originalIsMobile = platform.isMobile;
        const result = filenameConflict();
        try {
            platform.isMobile = true;
            const mobileModal = new ConflictResolveModal({} as never, result.left.path!, result);
            mobileModal.onOpen();
            const mobilePath = modalUI(mobileModal).createdElements.find(
                (node) => hasClass(node.cls, "conflict-version-path") && node.text === result.left.path
            )!;
            expect(mobilePath.element.setAttribute).toHaveBeenCalledWith("tabindex", "0");
            mobileModal.close();

            platform.isMobile = false;
            const desktopModal = new ConflictResolveModal({} as never, result.left.path!, result);
            desktopModal.onOpen();
            const desktopPath = modalUI(desktopModal).createdElements.find(
                (node) => hasClass(node.cls, "conflict-version-path") && node.text === result.left.path
            )!;
            expect(desktopPath.element.setAttribute).not.toHaveBeenCalledWith("tabindex", "0");
            desktopModal.close();
        } finally {
            platform.isMobile = originalIsMobile;
        }
    });

    it("uses full revision IDs in native menu labels when short names collide", async () => {
        const leftRev = ordinaryRevision(2, "abcdef", "1");
        const rightRev = ordinaryRevision(2, "abcdef", "2");
        const result = filenameConflict({ leftRev, rightRev, datatype: "plain" });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);
        const ui = modalUI(modal);
        const menuIndex = mockMenus.length;

        modal.onOpen();
        expect(ui.createdButtons).toContain("Use Rev " + leftRev);
        expect(ui.createdButtons).toContain("Use Rev " + rightRev);
        ui.buttonClicks.get("Concat both as…")!();
        const menu = mockMenus[menuIndex]!;

        expect(menu.items.map((item) => item.title)).toEqual([
            "Rev " + leftRev + " Name.md",
            "Rev " + rightRev + " name.md",
        ]);
        expect(menu.items.map((item) => item.parts)).toEqual([
            [
                { className: "conflict-filename-menu-revision", textContent: "Rev " + leftRev },
                { className: "conflict-filename-menu-basename", textContent: "Name.md" },
            ],
            [
                { className: "conflict-filename-menu-revision", textContent: "Rev " + rightRev },
                { className: "conflict-filename-menu-basename", textContent: "name.md" },
            ],
        ]);
        menu.select(1);
        await expect(modal.waitForResult()).resolves.toEqual({ concatWithFilenameFrom: rightRev });
    });

    it.each([
        [0, "Rev 2-123456 Plan.md", ordinaryRevision(2, "123456")],
        [1, "Rev 3-abcdef plan.md", ordinaryRevision(3, "abcdef")],
    ])(
        "opens the native filename menu at the trigger and returns the selected full revision: %s",
        async (index, _label, selectedRevision) => {
            const result = filenameConflict({
                leftPath: "notes/Plan.md" as FilePathWithPrefix,
                rightPath: "notes/plan.md" as FilePathWithPrefix,
                datatype: "plain",
            });
            const modal = new ConflictResolveModal({} as never, result.left.path!, result);
            const ui = modalUI(modal);
            const menuIndex = mockMenus.length;

            modal.onOpen();

            const trigger = ui.buttonElements.get("Concat both as…")!;
            ui.buttonClicks.get("Concat both as…")!();
            const menu = mockMenus[menuIndex]!;
            expect(menu.isShown).toBe(true);
            expect(trigger.setAttribute).toHaveBeenCalledWith("aria-haspopup", "menu");
            expect(menu.showAtPosition).toHaveBeenCalledWith({ x: 12, y: 78 }, trigger.ownerDocument);
            expect(menu.items.map((item) => item.title)).toEqual(["Rev 2-123456 Plan.md", "Rev 3-abcdef plan.md"]);
            expect(menu.items.map((item) => item.title).join(" ")).not.toContain("notes/");
            expect(menu.items.map((item) => item.parts)).toEqual([
                [
                    { className: "conflict-filename-menu-revision", textContent: "Rev 2-123456" },
                    { className: "conflict-filename-menu-basename", textContent: "Plan.md" },
                ],
                [
                    { className: "conflict-filename-menu-revision", textContent: "Rev 3-abcdef" },
                    { className: "conflict-filename-menu-basename", textContent: "plan.md" },
                ],
            ]);

            await expect(
                Promise.race([
                    modal.waitForResult(),
                    new Promise<"still-open">((resolve) => setTimeout(() => resolve("still-open"), 25)),
                ])
            ).resolves.toBe("still-open");

            menu.select(index);
            await expect(modal.waitForResult()).resolves.toEqual({ concatWithFilenameFrom: selectedRevision });
        }
    );

    it("keeps the parent dialogue open when the native menu is dismissed", async () => {
        const result = filenameConflict({ datatype: "plain" });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);
        const ui = modalUI(modal);
        const menuIndex = mockMenus.length;

        modal.onOpen();
        ui.buttonClicks.get("Concat both as…")!();
        const menu = mockMenus[menuIndex]!;
        menu.dismiss();

        await expect(
            Promise.race([
                modal.waitForResult(),
                new Promise<"still-open">((resolve) => setTimeout(() => resolve("still-open"), 25)),
            ])
        ).resolves.toBe("still-open");
        expect(modal.response).toBe(CANCELLED);

        ui.buttonClicks.get("Not now")!();
        await expect(modal.waitForResult()).resolves.toBe(POSTPONED);
    });

    it("closes the native menu with the parent dialogue and ignores a late selection", async () => {
        const result = filenameConflict({ datatype: "plain" });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);
        const ui = modalUI(modal);
        const menuIndex = mockMenus.length;

        modal.onOpen();
        ui.buttonClicks.get("Concat both as…")!();
        const menu = mockMenus[menuIndex]!;
        modal.close();

        expect(menu.hide).toHaveBeenCalled();
        expect(menu.isShown).toBe(false);
        menu.select(0);
        await expect(modal.waitForResult()).resolves.toBe(CANCELLED);
        expect(modal.response).toBe(CANCELLED);
    });

    it.each([
        ["equal contents", { leftData: "same", rightData: "same", datatype: "plain" as const }],
        ["deleted revision", { datatype: "plain" as const, leftDeleted: true }],
        ["newnote revisions", { datatype: "newnote" as const }],
    ])("keeps direct filename choices without the concat submenu for %s", (_scenario, options) => {
        const result = filenameConflict(options);
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);

        modal.onOpen();

        const ui = modalUI(modal);
        expect(ui.createdButtons).toContain("Use Rev 2-123456");
        expect(ui.createdButtons).toContain("Use Rev 3-abcdef");
        expect(ui.createdButtons).not.toContain("Concat both as…");
    });

    it("shows a path case difference and both recorded paths when only the directory case differs", () => {
        const result = filenameConflict({
            leftPath: "Folder/Note.md" as FilePathWithPrefix,
            rightPath: "folder/Note.md" as FilePathWithPrefix,
            datatype: "plain",
        });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);
        const ui = modalUI(modal);

        modal.onOpen();

        expect(ui.createdElements.map((node) => node.text)).toContain("Path case differs");
        expect(
            ui.createdElements.filter((node) => hasClass(node.cls, "conflict-version-path")).map((node) => node.text)
        ).toEqual([result.left.path, result.right.path]);
        expect(ui.createdButtons).not.toContain("Concat both as…");
        modal.close();
    });

    it("keeps ordinary Concat both for matching filenames", async () => {
        const result = filenameConflict({
            leftPath: "notes/same.md" as FilePathWithPrefix,
            rightPath: "notes/same.md" as FilePathWithPrefix,
        });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);
        const ui = modalUI(modal);

        modal.onOpen();

        expect(ui.createdButtons).toContain("Use Rev 2-123456");
        expect(ui.createdButtons).toContain("Use Rev 3-abcdef");
        expect(ui.createdButtons).toContain("Concat both");
        expect(ui.createdButtons).not.toContain("Concat both as…");
        ui.buttonClicks.get("Concat both")!();
        await expect(modal.waitForResult()).resolves.toBe(LEAVE_TO_SUBSEQUENT);
    });

    it("offers revision selection when a filename is unknown", async () => {
        const result = filenameConflict();
        delete result.right.path;
        const modal = new ConflictResolveModal({} as never, result.left.path!, result);
        const ui = modalUI(modal);

        modal.onOpen();

        expect(ui.createdButtons).toContain("Use Rev 2-123456");
        expect(ui.createdButtons).toContain("Use Rev 3-abcdef");
        expect(ui.createdButtons).not.toContain("Concat both");
        expect(ui.createdButtons).not.toContain("Concat both as…");
        expect(
            ui.createdElements.filter((node) => hasClass(node.cls, "conflict-version-path")).map((node) => node.text)
        ).toEqual([result.left.path]);

        ui.buttonClicks.get("Use Rev 3-abcdef")!();
        await expect(modal.waitForResult()).resolves.toBe(result.left.rev);
    });

    it("preserves explicit plugin-pick labels and actions for filename conflicts", () => {
        const result = filenameConflict({ datatype: "plain" });
        const modal = new ConflictResolveModal({} as never, result.left.path!, result, true, "Remote");
        const ui = modalUI(modal);

        modal.onOpen();

        expect(ui.createdButtons).toContain("Use Local");
        expect(ui.createdButtons).toContain("Use Remote");
        expect(ui.createdButtons).toContain("Cancel");
        expect(ui.createdButtons).not.toContain("Use Rev 2-123456");
        expect(ui.createdButtons).not.toContain("Concat both");
        expect(ui.createdButtons).not.toContain("Concat both as…");
        modal.close();
    });

    it("renders a read-only comparison with no resolution actions", () => {
        const ReadOnlyModal = ConflictResolveModal as unknown as new (
            ...args: unknown[]
        ) => ConflictResolveModal & { createdButtons: string[] };
        const modal = new ReadOnlyModal({}, "repair-preview.md", conflict, false, undefined, {
            readOnly: true,
            title: "Vault and database revision",
            localName: "Vault file",
            remoteName: "Database revision",
        });

        modal.onOpen();

        expect(modal.createdButtons).toContain("Close");
        expect(modal.createdButtons).not.toContain("Use Vault file");
        expect(modal.createdButtons).not.toContain("Use Database revision");
        expect(modal.createdButtons).not.toContain("Concat both");
        expect(modal.createdButtons).not.toContain("Not now");
        modal.close();
    });

    it("does not cancel an active conflict dialogue when a read-only comparison opens for the same file", async () => {
        const filename = "repair-alongside-conflict.md" as FilePathWithPrefix;
        const previous = new ConflictResolveModal({} as never, filename, conflict);
        const ReadOnlyModal = ConflictResolveModal as unknown as new (...args: unknown[]) => ConflictResolveModal;
        const comparison = new ReadOnlyModal({}, filename, conflict, false, undefined, {
            readOnly: true,
        });
        previous.onOpen();

        comparison.onOpen();
        const previousState = await Promise.race([
            previous.waitForResult(),
            new Promise<"still-open">((resolve) => setTimeout(() => resolve("still-open"), 25)),
        ]);

        previous.sendResponse(CANCELLED);
        comparison.close();

        expect(previousState).toBe("still-open");
    });
});

type NavigationTarget = {
    classList: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
    scrollIntoView: ReturnType<typeof vi.fn>;
};

function createDiffView(count: number) {
    const focused: { current: NavigationTarget | undefined } = { current: undefined };
    const createTargets = (targetCount: number) =>
        Array.from({ length: targetCount }, () => {
            const target: NavigationTarget = {
                classList: {
                    add: vi.fn(() => {
                        focused.current = target;
                    }),
                    remove: vi.fn(() => {
                        if (focused.current === target) focused.current = undefined;
                    }),
                },
                scrollIntoView: vi.fn(),
            };
            return target;
        });
    let targets = createTargets(count);
    const diffView = {
        querySelectorAll: vi.fn(() => targets),
        querySelector: vi.fn(() => (targets.includes(focused.current as NavigationTarget) ? focused.current : null)),
    };
    return {
        diffView,
        targets,
        replaceTargets(targetCount: number) {
            focused.current = undefined;
            targets = createTargets(targetCount);
            return targets;
        },
    };
}

describe("ConflictResolveModal cyclic navigation", () => {
    it("commits the selected index before scrolling, including when scrolling fails", () => {
        const modal = Object.create(ConflictResolveModal.prototype) as ConflictResolveModal;
        const view = createDiffView(2);
        const indicator = { setText: vi.fn() };
        const failure = new Error("fixture scroll failed");
        Object.assign(modal, { diffView: view.diffView, currentDiffIndex: -1, diffNavIndicator: indicator });
        view.targets[0].scrollIntoView.mockImplementation(() => {
            expect(modal.currentDiffIndex).toBe(0);
            throw failure;
        });
        expect(() => modal.navigateDiff("next")).toThrow(failure);
        expect(modal.currentDiffIndex).toBe(0);
        expect(indicator.setText).not.toHaveBeenCalled();
    });

    it("starts at the first diff for next and at the last diff for previous", () => {
        const nextModal = new ConflictResolveModal({} as never, "next.md" as FilePathWithPrefix, conflict);
        const nextView = createDiffView(3);
        const nextIndicator = { setText: vi.fn() };
        Object.assign(nextModal, {
            diffView: nextView.diffView,
            currentDiffIndex: -1,
            diffNavIndicator: nextIndicator,
        });

        nextModal.navigateDiff("next");

        expect(nextModal.currentDiffIndex).toBe(0);
        expect(nextView.targets[0].classList.add).toHaveBeenCalledWith("diff-focused");
        expect(nextView.targets[0].scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
        expect(nextIndicator.setText).toHaveBeenCalledWith("1/3");

        const previousModal = new ConflictResolveModal({} as never, "previous.md" as FilePathWithPrefix, conflict);
        const previousView = createDiffView(3);
        const previousIndicator = { setText: vi.fn() };
        Object.assign(previousModal, {
            diffView: previousView.diffView,
            currentDiffIndex: -1,
            diffNavIndicator: previousIndicator,
        });

        previousModal.navigateDiff("prev");

        expect(previousModal.currentDiffIndex).toBe(2);
        expect(previousView.targets[2].classList.add).toHaveBeenCalledWith("diff-focused");
        expect(previousView.targets[2].scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
        expect(previousIndicator.setText).toHaveBeenCalledWith("3/3");
    });

    it("wraps in both directions while moving focus, scrolling, and updating the indicator", () => {
        const modal = new ConflictResolveModal({} as never, "wrap.md" as FilePathWithPrefix, conflict);
        const { diffView, targets } = createDiffView(3);
        const indicator = { setText: vi.fn() };
        Object.assign(modal, { diffView, currentDiffIndex: -1, diffNavIndicator: indicator });

        modal.navigateDiff("next");
        modal.navigateDiff("next");
        modal.navigateDiff("next");
        modal.navigateDiff("next");
        modal.navigateDiff("prev");

        expect(modal.currentDiffIndex).toBe(2);
        expect(targets.map((target) => target.classList.add.mock.calls.length)).toEqual([2, 1, 2]);
        expect(targets.map((target) => target.classList.remove.mock.calls.length)).toEqual([2, 1, 1]);
        expect(targets.map((target) => target.scrollIntoView.mock.calls.length)).toEqual([2, 1, 2]);
        expect(indicator.setText.mock.calls.map(([text]) => text)).toEqual(["1/3", "2/3", "3/3", "1/3", "3/3"]);
    });

    it("leaves the current navigation index and diff view untouched when no diff exists", () => {
        const modal = new ConflictResolveModal({} as never, "empty.md" as FilePathWithPrefix, conflict);
        const { diffView } = createDiffView(0);
        const indicator = { setText: vi.fn() };
        Object.assign(modal, { diffView, currentDiffIndex: 1, diffNavIndicator: indicator });

        modal.navigateDiff("next");

        expect(modal.currentDiffIndex).toBe(1);
        expect(diffView.querySelector).not.toHaveBeenCalled();
        expect(indicator.setText).not.toHaveBeenCalled();
    });

    it("looks up diff nodes again after the diff view is replaced", () => {
        const modal = new ConflictResolveModal({} as never, "replace.md" as FilePathWithPrefix, conflict);
        const view = createDiffView(2);
        const indicator = { setText: vi.fn() };
        Object.assign(modal, { diffView: view.diffView, currentDiffIndex: -1, diffNavIndicator: indicator });

        modal.navigateDiff("next");
        const replacementTargets = view.replaceTargets(3);
        modal.navigateDiff("next");

        expect(modal.currentDiffIndex).toBe(1);
        expect(view.diffView.querySelectorAll).toHaveBeenCalledTimes(2);
        expect(view.diffView.querySelector).toHaveBeenCalledTimes(2);
        expect(replacementTargets[1].classList.add).toHaveBeenCalledWith("diff-focused");
        expect(replacementTargets[1].scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
        expect(indicator.setText.mock.calls.map(([text]) => text)).toEqual(["1/2", "2/3"]);
    });

    it("keeps navigation indices and focus independent between modal instances", () => {
        const firstModal = new ConflictResolveModal({} as never, "first.md" as FilePathWithPrefix, conflict);
        const secondModal = new ConflictResolveModal({} as never, "second.md" as FilePathWithPrefix, conflict);
        const firstView = createDiffView(2);
        const secondView = createDiffView(2);
        Object.assign(firstModal, {
            diffView: firstView.diffView,
            currentDiffIndex: -1,
            diffNavIndicator: { setText: vi.fn() },
        });
        Object.assign(secondModal, {
            diffView: secondView.diffView,
            currentDiffIndex: -1,
            diffNavIndicator: { setText: vi.fn() },
        });

        firstModal.navigateDiff("next");
        secondModal.navigateDiff("next");
        firstModal.navigateDiff("next");

        expect(firstModal.currentDiffIndex).toBe(1);
        expect(secondModal.currentDiffIndex).toBe(0);
        expect(firstView.targets[0].classList.remove).toHaveBeenCalledWith("diff-focused");
        expect(secondView.targets[0].classList.remove).not.toHaveBeenCalled();
        expect(secondView.targets[0].classList.add).toHaveBeenCalledWith("diff-focused");
    });

    it("always resets the indicator using the current diff count", () => {
        const modal = new ConflictResolveModal({} as never, "reset.md" as FilePathWithPrefix, conflict);
        const view = createDiffView(2);
        const indicator = { setText: vi.fn() };
        Object.assign(modal, { diffView: view.diffView, currentDiffIndex: 1, diffNavIndicator: indicator });

        modal.resetDiffNavigation();

        expect(modal.currentDiffIndex).toBe(-1);
        expect(view.diffView.querySelectorAll).toHaveBeenCalledWith(".added, .deleted");
        expect(indicator.setText).toHaveBeenLastCalledWith("0/2");

        view.replaceTargets(0);
        modal.resetDiffNavigation();
        expect(indicator.setText).toHaveBeenLastCalledWith("\u2014");
    });
});
