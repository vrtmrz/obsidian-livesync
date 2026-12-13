import { describe, expect, it, vi } from "vitest";
import { promiseWithResolvers } from "octagonal-wheels/promises";
import type { DocumentID } from "@vrtmrz/livesync-commonlib/compat/common/types";
import type { ContentReadFailure } from "@vrtmrz/livesync-commonlib/replication";
import { PendingReflectionRegistry, type ReflectionSnapshot } from "./PendingReflectionRegistry";

function createRegistry() {
    return new PendingReflectionRegistry(vi.fn());
}

function failure(
    revision = "1-first",
    documentId = "note",
    resources: readonly ("local-database" | "remote")[] = ["remote"]
): ContentReadFailure {
    return {
        documentId: documentId as DocumentID,
        revision,
        resources,
        cause: new Error("read failed"),
    } as unknown as ContentReadFailure;
}

describe("reflection target scopes", () => {
    it("issues ordinary work without creating pending state or consuming an allowance", async () => {
        const registry = createRegistry();
        const changed = vi.fn();
        registry.onChanged(changed);
        const scope = registry.issue("note");
        expect(
            await scope.run(async () => {
                scope.checkpoint();
                return "applied";
            })
        ).toBe("applied");
        expect(registry.list()).toEqual([]);
        expect(registry.snapshot()).toEqual({});
        expect(changed).not.toHaveBeenCalled();
    });

    it("invalidates earlier scopes on reset even if durable reset must roll back", async () => {
        const registry = createRegistry();
        const scope = registry.issue("note");
        scope.retainFailure(failure(), "new-or-existing");
        const reset = registry.beginReset();
        reset.rollback();
        const reflected = vi.fn();
        await scope.run(async () => {
            scope.checkpoint();
            reflected();
        });
        expect(reflected).not.toHaveBeenCalled();
        expect(registry.list()).toHaveLength(1);
        const next = registry.issue("note");
        expect(
            await next.run(async () => {
                next.checkpoint();
                return "current";
            })
        ).toBe("current");
    });

    it("waits for started work after stop and preserves its actual rejection", async () => {
        const registry = createRegistry();
        const scope = registry.issue("note");
        const io = promiseWithResolvers<void>();
        const started = promiseWithResolvers<void>();
        const settled = vi.fn();
        const error = new Error("read failed");
        const operation = scope
            .run(async () => {
                scope.checkpoint();
                started.resolve();
                await io.promise;
                scope.checkpoint();
            })
            .finally(settled);
        const result = expect(operation).rejects.toBe(error);
        await started.promise;
        registry.stop();
        expect(settled).not.toHaveBeenCalled();
        io.reject(error);
        await result;
        expect(settled).toHaveBeenCalledTimes(1);
        expect(scope.retainFailure(failure(), "new-or-existing")).toBeUndefined();
    });

    it("keeps continuation and failure-retention rules distinct when a newer pending record arrives", async () => {
        const registry = createRegistry();
        const ordinary = registry.issue("note");
        const first = ordinary.retainFailure(failure(), "new-or-existing")!;
        registry.resourceRecovered("remote");
        const attempt = registry.admit(first, "automatic")!;
        const recovery = registry.issue("note", attempt);
        registry.issue("note").retainFailure(failure("2-current"), "new-or-existing");
        const continued = vi.fn();
        await ordinary.run(async () => {
            ordinary.checkpoint();
            continued("ordinary");
        });
        await recovery.run(async () => {
            recovery.checkpoint();
            continued("recovery");
        });
        expect(continued.mock.calls).toEqual([["ordinary"]]);
        expect(ordinary.retainFailure(failure(), "new-or-existing")).toBeUndefined();
        registry.finishAttempt(attempt);
        expect(registry.list()).toMatchObject([{ revision: "2-current", automaticAttempted: false, state: "waiting" }]);
    });

    it("retains same-revision failures without refunding a previously consumed allowance", () => {
        const registry = createRegistry();
        const scope = registry.issue("note");
        const record = scope.retainFailure(failure(), "new-or-existing")!;
        registry.resourceRecovered("remote");
        const attempt = registry.admit(record, "automatic")!;
        registry.finishAttempt(attempt);
        expect(scope.retainFailure(failure("1-first", "note", ["local-database"]), "new-or-existing")).toBe(record);
        expect(registry.canAdmit(record, "automatic")).toBe(false);
    });

    it("keeps pending record identity private to its owner and retires inspection after removal", async () => {
        const firstOwner = createRegistry();
        const secondOwner = createRegistry();
        const first = firstOwner.issue("note");
        const second = secondOwner.issue("note");
        const record = first.retainFailure(failure(), "new-or-existing")!;
        const inspection = firstOwner.inspect(record);
        firstOwner.remove(record);
        const inspect = vi.fn();
        await inspection.run(async () => {
            inspection.checkpoint();
            inspect();
        });
        expect(inspect).not.toHaveBeenCalled();
        firstOwner.stop();
        expect(
            await second.run(async () => {
                second.checkpoint();
                return "current";
            })
        ).toBe("current");
    });

    it("restores consumed attempts as review work while keeping ordinary queued revisions", () => {
        const registry = createRegistry();
        const record = registry.issue("note").retainFailure(failure(), "new-or-existing")!;
        registry.resourceRecovered("remote");
        registry.admit(record, "automatic");
        const snapshot = registry.snapshot();
        const restored = createRegistry();
        const keepQueued = restored.restore(snapshot);
        expect(keepQueued("note", "1-first")).toBe(false);
        expect(keepQueued("note", "2-current")).toBe(true);
        expect(restored.list()).toMatchObject([{ state: "review", reason: "interrupted", automaticAttempted: true }]);
        restored.issue("note").retainFailure(failure("1-first", "note", ["local-database"]), "new-or-existing");
        expect(snapshot.pendingReflections?.[0].resources).toEqual([]);
        expect(registry.list()[0].resources).toEqual([]);
    });

    it("retains an unclassified failure for review without granting an automatic retry", () => {
        const registry = createRegistry();
        const record = registry.issue("note").retainFailure(failure("1-first", "note", []), "new-or-existing");
        expect(record).toMatchObject({ state: "review", resources: [] });
        expect(registry.admit(record!, "automatic")).toBeUndefined();
        expect(registry.list()).toHaveLength(1);
    });

    it("rejects a new target under existing-only admission but permits updating the same target", () => {
        const registry = createRegistry();
        expect(registry.issue("note").retainFailure(failure(), "existing-only")).toBeUndefined();
        const record = registry.issue("note").retainFailure(failure(), "new-or-existing")!;
        expect(
            registry.issue("note").retainFailure(failure("1-first", "note", ["local-database"]), "existing-only")
        ).toBe(record);
        expect(registry.get("note")?.resources).toEqual(["local-database", "remote"]);
    });

    it.each([{ resources: [] }, { resources: ["remote"] }, { resources: ["local-database"] }] as const)(
        "does not retain internal Metadata after a $resources content failure",
        ({ resources }) => {
            const registry = createRegistry();
            const scope = registry.issue("i:hidden-file");
            expect(
                scope.retainFailure(failure("1-first", "i:hidden-file", resources), "new-or-existing")
            ).toBeUndefined();
            expect(registry.list()).toEqual([]);
        }
    );

    it("waits for every failed resource before admitting one retry and preserves its allowance", () => {
        const registry = createRegistry();
        const record = registry
            .issue("note")
            .retainFailure(failure("1-first", "note", ["local-database", "remote"]), "new-or-existing")!;
        expect(registry.admit(record, "automatic")).toBeUndefined();
        registry.resourceRecovered("local-database");
        expect(registry.get("note")?.resources).toEqual(["remote"]);
        expect(registry.admit(record, "automatic")).toBeUndefined();
        registry.resourceRecovered("remote");
        const attempt = registry.admit(record, "automatic");
        expect(attempt).toBeDefined();
        expect(registry.get("note")?.automaticAttempted).toBe(true);
        registry.finishAttempt(attempt!);
        const restored = createRegistry();
        restored.restore(registry.snapshot());
        expect(restored.admit(restored.get("note")!, "automatic")).toBeUndefined();
    });

    it("upgrades legacy retry reasons into resource prerequisites and keeps unknowns for review", () => {
        const snapshot = {
            pendingReflections: [
                {
                    documentId: "local",
                    revision: "1",
                    source: "received",
                    state: "waiting",
                    automaticAttempted: false,
                    reason: "local-database",
                },
                {
                    documentId: "remote",
                    revision: "1",
                    source: "received",
                    state: "waiting",
                    automaticAttempted: false,
                    reason: "transport",
                },
                {
                    documentId: "unknown",
                    revision: "1",
                    source: "scan",
                    state: "waiting",
                    automaticAttempted: false,
                    reason: "content-invalid",
                },
            ],
        } as unknown as ReflectionSnapshot;
        const restored = createRegistry();
        restored.restore(snapshot);
        expect(restored.get("local")).toMatchObject({ resources: ["local-database"], state: "waiting" });
        expect(restored.get("remote")).toMatchObject({ resources: ["remote"], state: "waiting" });
        expect(restored.get("unknown")).toMatchObject({ resources: [], state: "review" });
    });

    it("ignores malformed headers and keeps unknown stored resources unclassified", () => {
        const snapshot = {
            pendingReflections: [
                {
                    documentId: "malformed",
                    revision: "1",
                    source: "received",
                    state: "waiting",
                    automaticAttempted: false,
                    resources: ["remote"],
                },
                {
                    documentId: "unknown-resource",
                    revision: "1",
                    source: "received",
                    state: "waiting",
                    automaticAttempted: false,
                    reason: "remote",
                    resources: ["future-resource"],
                },
            ],
        } as unknown as ReflectionSnapshot;
        const restored = createRegistry();

        restored.restore(snapshot);

        expect(restored.list()).toMatchObject([
            { documentId: "unknown-resource", resources: [], state: "review", reason: "unavailable" },
        ]);
    });

    it("publishes review-state changes once at each owning transition", () => {
        const registry = createRegistry();
        const record = registry.issue("note").retainFailure(failure(), "new-or-existing")!;
        const changed = vi.fn();
        registry.onChanged(changed);

        registry.markForReview(record, "manual-review");
        expect(changed).toHaveBeenCalledTimes(1);
        expect(record).toMatchObject({ state: "review", reason: "manual-review" });

        const attempt = registry.admit(record, "manual")!;
        expect(changed).toHaveBeenCalledTimes(1);
        registry.finishAttempt(attempt, "manual-failed");
        expect(changed).toHaveBeenCalledTimes(2);
        expect(record).toMatchObject({ state: "review", reason: "manual-failed" });

        registry.finishAttempt(attempt, "stale-finish");
        registry.markForReview(undefined, "no-current-target");
        expect(changed).toHaveBeenCalledTimes(3);
    });

    it("does not swallow another scope's exit as its own", async () => {
        const registry = createRegistry();
        const obsolete = registry.issue("note");
        registry.beginReset();
        const current = registry.issue("note");
        await expect(
            current.run(async () => {
                obsolete.checkpoint();
            })
        ).rejects.toBeInstanceOf(Error);
    });
});
