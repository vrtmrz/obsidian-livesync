import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import type { DatabaseUse } from "@vrtmrz/livesync-commonlib/compat/services/base/IService";
import { DatabaseVisibilityController } from "./obsidianVisibilityLifecycle.databaseVisibility";

function createSelection() {
    return {
        isCurrent: vi.fn(() => true),
        runWhenReady: async (operation) => ({ ready: true, value: await operation() }),
    } satisfies DatabaseUse;
}

function setup() {
    const isActive = vi.fn(() => true);
    const selection = createSelection();
    const readiness = { hold: vi.fn(), capture: vi.fn(() => selection) };
    const events = { onBeforeDatabaseResume: vi.fn(async () => true) };
    const controller = new DatabaseVisibilityController(isActive);
    return {
        controller,
        events,
        readiness,
        selection,
        setVisible(visible: boolean) {
            isActive.mockReturnValue(visible);
            controller.update(readiness, events);
        },
    };
}

describe("DatabaseVisibilityController", () => {
    it("holds work once per hide and shares one foreground check", async () => {
        const { controller, events, readiness, setVisible } = setup();
        setVisible(true);
        expect(controller.resume).toBeUndefined();

        setVisible(false);
        setVisible(false);
        expect(controller.resume).toBeUndefined();
        expect(readiness.hold).toHaveBeenCalledOnce();
        expect(events.onBeforeDatabaseResume).not.toHaveBeenCalled();

        setVisible(true);
        const resume = controller.resume!;
        setVisible(true);

        expect(controller.resume).toBe(resume);
        expect(readiness.capture).toHaveBeenCalledOnce();
        expect(events.onBeforeDatabaseResume).toHaveBeenCalledOnce();
        await expect(resume.check).resolves.toBe(true);
        expect(controller.canClaim(resume)).toBe(true);
        controller.claim(resume);
        expect(controller.canClaim(resume)).toBe(false);
        expect(controller.isCurrent(resume)).toBe(true);
    });

    it.each(["hide", "database switch"] as const)(
        "discards a successful foreground check after a %s",
        async (change) => {
            const { controller, events, selection, setVisible } = setup();
            const checking = promiseWithResolvers<boolean>();
            events.onBeforeDatabaseResume.mockReturnValueOnce(checking.promise);
            setVisible(false);
            setVisible(true);
            const resume = controller.resume!;

            if (change === "hide") {
                setVisible(false);
            } else {
                selection.isCurrent.mockReturnValue(false);
            }
            checking.resolve(true);

            await expect(resume.check).resolves.toBe(true);
            expect(controller.canClaim(resume)).toBe(false);
        }
    );

    it("leaves a later foreground transition unclaimed when given a stale transition", () => {
        const { controller, setVisible } = setup();
        setVisible(false);
        setVisible(true);
        const staleResume = controller.resume!;

        setVisible(false);
        setVisible(true);
        const currentResume = controller.resume!;
        controller.claim(staleResume);

        expect(controller.canClaim(currentResume)).toBe(true);
    });

    it("keeps the recovery suspension request for the current selection", () => {
        const { controller, selection, setVisible } = setup();
        setVisible(false);
        setVisible(true);
        const resume = controller.resume;
        const previous = createSelection();
        previous.isCurrent.mockReturnValue(false);

        controller.recordRecoverySuspension(selection);
        controller.recordRecoverySuspension(previous);
        expect(controller.hasRecoverySuspension(resume)).toBe(true);

        controller.clearRecoverySuspension();
        expect(controller.hasRecoverySuspension(resume)).toBe(false);
    });
});
