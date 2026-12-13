import { createLiveSyncEventHub } from "@vrtmrz/livesync-commonlib/context";
import type { ServiceRebuilder } from "@vrtmrz/livesync-commonlib/compat/serviceModules/Rebuilder";
import { describe, expect, it, vi } from "vitest";
import { EVENT_DATABASE_REBUILT } from "@/common/events";
import { composeSharedServiceModules } from "./composeSharedServiceModules";

describe("CLI and WebApp service modules", () => {
    it("resets the local database without reading or saving a Pouch identity", async () => {
        const events = createLiveSyncEventHub();
        const rebuilt = vi.fn();
        events.onEvent(EVENT_DATABASE_REBUILT, rebuilt);
        const id = vi.fn(async () => {
            throw new Error("Pouch identity is unavailable");
        });
        const recreatedPouch = { name: "app-db", id };
        const resetDatabaseForCurrentSettings = vi.fn(
            async (onRecreated?: (pouch: typeof recreatedPouch) => Promise<void>) => {
                await onRecreated?.(recreatedPouch);
                return true;
            }
        );
        const savePartialSettings = vi.fn();
        const services = {
            context: { events },
            API: { getAppID: () => "profile", addLog: vi.fn() },
            database: {
                localDatabaseDirect: { localDatabase: { name: "app-db", id } },
                onDatabaseReset: { addHandler: vi.fn() },
                resetDatabaseForCurrentSettings,
            },
            setting: { applyPartial: vi.fn(), savePartialSettings, suspendAllSync: { addHandler: vi.fn() } },
            keyValueDB: { openSimpleStore: vi.fn() },
            fileProcessing: { processFileEvent: { addHandler: vi.fn() } },
            replication: { processSynchroniseResult: { addHandler: vi.fn() } },
        };
        const { rebuilder } = composeSharedServiceModules(services as never, {} as never, {} as never);

        await expect((rebuilder as ServiceRebuilder).resetLocalDatabase()).resolves.toBeUndefined();

        expect(resetDatabaseForCurrentSettings).toHaveBeenCalledOnce();
        expect(rebuilt).toHaveBeenCalledOnce();
        expect(id).not.toHaveBeenCalled();
        expect(savePartialSettings).not.toHaveBeenCalled();
    });
});
