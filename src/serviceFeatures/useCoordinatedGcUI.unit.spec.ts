import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import { UICommandRegistry } from "@vrtmrz/livesync-commonlib/ui-commands";
import { OPEN_COORDINATED_GC } from "./coordinatedGC/ui/command";
import CoordinatedGcDialog from "./coordinatedGC/ui/CoordinatedGcDialog.svelte";
import type { CoordinatedGcDialogOptions } from "./coordinatedGC/ui/dialog";
import { useCoordinatedGcUI } from "./useCoordinatedGcUI";

vi.mock("./coordinatedGC/ui/CoordinatedGcDialog.svelte", () => ({ default: {} }));

function fixture() {
    const commands = new UICommandRegistry();
    const dialog = promiseWithResolvers<"close">();
    const open = vi.fn<(_component: unknown, _options: CoordinatedGcDialogOptions) => Promise<"close">>(
        async () => dialog.promise
    );
    const askYesNoDialog = vi
        .fn<(message: string, options: { title: string; defaultOption: "No" }) => Promise<"yes" | "no">>()
        .mockResolvedValue("no");
    const unload: Array<() => Promise<boolean>> = [];
    const host = {
        services: {
            UI: { commands, dialogManager: { open }, confirm: { askYesNoDialog } },
            appLifecycle: { onUnload: { addHandler: (handler: (typeof unload)[number]) => unload.push(handler) } },
        },
        serviceModules: {},
    } as unknown as Parameters<typeof useCoordinatedGcUI>[0];
    const preparation = {
        management: {
            readStatus: vi.fn(),
            review: vi.fn(),
            enrol: vi.fn(),
            run: vi.fn(),
            resume: vi.fn(),
            cancel: vi.fn(),
            release: vi.fn(),
        },
        clearHistoryPins: vi.fn(async () => {}),
    };
    useCoordinatedGcUI(host, preparation);
    return { commands, dialog, open, askYesNoDialog, unload, preparation };
}

describe("Obsidian Coordinated GC UI", () => {
    it("opens one dialogue for concurrent commands and passes the typed management view", async () => {
        const { commands, dialog, open, askYesNoDialog, preparation } = fixture();
        const pending = commands.invoke(OPEN_COORDINATED_GC, undefined);

        await expect(commands.invoke(OPEN_COORDINATED_GC, undefined)).resolves.toEqual({
            status: "handled",
            value: "already-open",
        });
        expect(open).toHaveBeenCalledExactlyOnceWith(CoordinatedGcDialog, expect.any(Object));
        const [, options] = open.mock.calls[0];
        expect(options.management).toBe(preparation.management);
        expect(preparation.management.readStatus).not.toHaveBeenCalled();
        expect(preparation.clearHistoryPins).not.toHaveBeenCalled();
        await expect(options.confirm("Review this batch?", "Coordinated GC")).resolves.toBe("no");
        expect(askYesNoDialog).toHaveBeenCalledExactlyOnceWith("Review this batch?", {
            title: "Coordinated GC",
            defaultOption: "No",
        });
        await options.clearHistoryPins();
        expect(preparation.clearHistoryPins).toHaveBeenCalledOnce();

        dialog.resolve("close");
        await expect(pending).resolves.toEqual({ status: "handled", value: "closed" });
        await expect(commands.invoke(OPEN_COORDINATED_GC, undefined)).resolves.toEqual({
            status: "handled",
            value: "closed",
        });
        expect(open).toHaveBeenCalledTimes(2);
    });

    it("allows reopening after a failure and unregisters the command on host unload", async () => {
        const { commands, open, unload } = fixture();
        const failure = new Error("Unable to open the dialogue");
        open.mockRejectedValueOnce(failure).mockResolvedValueOnce("close");

        await expect(commands.invoke(OPEN_COORDINATED_GC, undefined)).rejects.toBe(failure);
        await expect(commands.invoke(OPEN_COORDINATED_GC, undefined)).resolves.toEqual({
            status: "handled",
            value: "closed",
        });
        await expect(unload[0]()).resolves.toBe(true);
        await expect(commands.invoke(OPEN_COORDINATED_GC, undefined)).resolves.toEqual({ status: "unavailable" });
        expect(open).toHaveBeenCalledTimes(2);
    });
});
