import { describe, expect, it, vi } from "vitest";
import { LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { countCompromisedChunks } from "@vrtmrz/livesync-commonlib/compat/pouchdb/negotiation";
import type { LiveSyncLocalDB } from "@vrtmrz/livesync-commonlib/compat/pouchdb/LiveSyncLocalDB";
import { $msg } from "@/common/translation";
import { checkCompromisedChunks, type CompromisedChunksDependencies } from "./compromisedChunks";

vi.mock("@vrtmrz/livesync-commonlib/compat/pouchdb/negotiation", () => ({
    countCompromisedChunks: vi.fn(),
}));

function selectButton(index: number) {
    return async (...args: unknown[]): Promise<string | false> => {
        const buttons = args[1] as readonly string[];
        return buttons[index] ?? false;
    };
}

function createDependencies() {
    const askSelectStringDialogue = vi.fn(selectButton(2));
    const scheduleRebuild = vi.fn(async () => true);
    const scheduleFetch = vi.fn(async () => true);
    const performRestart = vi.fn();
    const getActiveReplicator = vi.fn((): object | undefined => undefined);
    const log = vi.fn();
    const localDatabase: Pick<LiveSyncLocalDB, "readFromDatabase"> = {
        readFromDatabase: (operation) => operation({} as never),
    };
    const readFromDatabase = vi.spyOn(localDatabase, "readFromDatabase");
    const dependencies: CompromisedChunksDependencies = {
        settings: { encrypt: true },
        localDatabase,
        isOnline: true,
        getActiveReplicator,
        confirm: { askSelectStringDialogue },
        rebuilder: { scheduleRebuild, scheduleFetch },
        performRestart,
        log,
    };
    return {
        askSelectStringDialogue,
        dependencies,
        getActiveReplicator,
        log,
        performRestart,
        scheduleFetch,
        scheduleRebuild,
        readFromDatabase,
    };
}

describe("checkCompromisedChunks", () => {
    it("does not continue start-up after the owned local read is retired", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(0);
        fixture.readFromDatabase.mockRejectedValue(new Error("Local database reads have stopped."));

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(false);

        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
        expect(fixture.performRestart).not.toHaveBeenCalled();
    });

    it("skips the database scan when encryption is disabled", async () => {
        const fixture = createDependencies();
        fixture.dependencies.settings.encrypt = false;

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(true);

        expect(countCompromisedChunks).not.toHaveBeenCalled();
    });

    it("allows start-up when local and active remote databases contain no compromised chunks", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(0);

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(true);

        expect(fixture.log).toHaveBeenCalledWith("Checking chunk safety...", LOG_LEVEL_VERBOSE);
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
    });

    it("short-circuits when local chunk inspection fails", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(false);

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(false);

        expect(fixture.log).toHaveBeenCalledWith("Failed to complete the local chunk safety check.", LOG_LEVEL_NOTICE);
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
        expect(fixture.performRestart).not.toHaveBeenCalled();
    });

    it("continues start-up as if offline when the active remote chunk inspection fails", async () => {
        const fixture = createDependencies();
        const remoteCount = vi.fn(async () => false);
        vi.mocked(countCompromisedChunks).mockResolvedValue(0);
        fixture.getActiveReplicator.mockReturnValue({ countCompromisedChunks: remoteCount });

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(true);

        expect(remoteCount).toHaveBeenCalledOnce();
        expect(fixture.log).toHaveBeenCalledWith(
            "Skipped the remote chunk safety check. Continuing as if offline.",
            LOG_LEVEL_NOTICE
        );
        expect(fixture.askSelectStringDialogue).not.toHaveBeenCalled();
        expect(fixture.scheduleRebuild).not.toHaveBeenCalled();
        expect(fixture.scheduleFetch).not.toHaveBeenCalled();
        expect(fixture.performRestart).not.toHaveBeenCalled();
    });

    it("keeps the offline recovery choices for local findings when the remote check rejects", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(1);
        fixture.getActiveReplicator.mockReturnValue({
            countCompromisedChunks: vi.fn().mockRejectedValue(new Error("Connection refused")),
        });
        fixture.askSelectStringDialogue.mockImplementation(selectButton(1));

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(false);

        expect(fixture.log).toHaveBeenCalledWith(
            "Found insecure chunks: 1 in local. Remote count unknown.",
            LOG_LEVEL_NOTICE
        );
        expect(fixture.scheduleFetch).toHaveBeenCalledOnce();
        expect(fixture.performRestart).toHaveBeenCalledOnce();
    });

    it("reports a confirmed remote count of zero for local findings", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(1);
        fixture.getActiveReplicator.mockReturnValue({ countCompromisedChunks: vi.fn(async () => 0) });

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(true);

        expect(fixture.log).toHaveBeenCalledWith("Found insecure chunks: 1 in local, 0 in remote.", LOG_LEVEL_NOTICE);
    });

    it("removes the fetch choice when compromised chunks are found on the remote", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(1);
        fixture.getActiveReplicator.mockReturnValue({
            countCompromisedChunks: vi.fn(async () => 2),
        });
        fixture.askSelectStringDialogue.mockImplementation(selectButton(1));

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(true);

        expect(fixture.askSelectStringDialogue).toHaveBeenCalledWith(
            expect.any(String),
            expect.any(Array),
            expect.objectContaining({ timeout: 0 })
        );
        expect(fixture.askSelectStringDialogue.mock.calls[0]?.[1]).toHaveLength(2);
        expect(fixture.scheduleFetch).not.toHaveBeenCalled();
        expect(fixture.log).toHaveBeenCalledWith("Found insecure chunks: 1 in local, 2 in remote.", LOG_LEVEL_NOTICE);
        expect(fixture.log).toHaveBeenCalledWith(
            $msg("moduleMigration.insecureChunkExist.laterMessage"),
            LOG_LEVEL_NOTICE
        );
    });

    it("reports an unknown remote count when offline", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(2);
        const remoteCount = vi.fn(async () => 0);
        fixture.getActiveReplicator.mockReturnValue({ countCompromisedChunks: remoteCount });

        await expect(checkCompromisedChunks({ ...fixture.dependencies, isOnline: false })).resolves.toBe(true);

        expect(remoteCount).not.toHaveBeenCalled();
        expect(fixture.log).toHaveBeenCalledWith(
            "Found insecure chunks: 2 in local. Remote count unknown.",
            LOG_LEVEL_NOTICE
        );
    });

    it("schedules the selected recovery and stops start-up", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(1);
        fixture.askSelectStringDialogue.mockImplementation(selectButton(0));

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(false);

        expect(fixture.scheduleRebuild).toHaveBeenCalledOnce();
        expect(fixture.scheduleFetch).not.toHaveBeenCalled();
        expect(fixture.performRestart).toHaveBeenCalledOnce();
    });

    it("fetches local-only compromised chunks when FETCH is selected", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(1);
        fixture.askSelectStringDialogue.mockImplementation(selectButton(1));

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(false);

        expect(fixture.askSelectStringDialogue.mock.calls[0]?.[1]).toHaveLength(3);
        expect(fixture.scheduleRebuild).not.toHaveBeenCalled();
        expect(fixture.scheduleFetch).toHaveBeenCalledOnce();
        expect(fixture.performRestart).toHaveBeenCalledOnce();
    });

    it("keeps start-up running when compromised chunks are explicitly dismissed", async () => {
        const fixture = createDependencies();
        vi.mocked(countCompromisedChunks).mockResolvedValue(1);
        fixture.askSelectStringDialogue.mockImplementation(selectButton(2));

        await expect(checkCompromisedChunks(fixture.dependencies)).resolves.toBe(true);

        expect(fixture.scheduleRebuild).not.toHaveBeenCalled();
        expect(fixture.scheduleFetch).not.toHaveBeenCalled();
        expect(fixture.performRestart).not.toHaveBeenCalled();
        expect(fixture.log).toHaveBeenCalledWith(
            $msg("moduleMigration.insecureChunkExist.laterMessage"),
            LOG_LEVEL_NOTICE
        );
    });
});
