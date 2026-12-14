import { describe, expect, it, vi } from "vitest";
import {
    getBucketPrefixConfirmationPrompt,
    needsBucketPrefixConfirmation,
    runWithBucketPrefixConfirmation,
    type BucketPrefixConfirmationPrompt,
    type BucketPrefixTarget,
} from "./bucketPrefixConfirmation";

const existingTarget: BucketPrefixTarget = {
    endpoint: "https://s3.example.test",
    bucket: "vault",
    bucketPrefix: "folder",
};

describe("Object Storage folder-prefix confirmation", () => {
    it("does not warn for empty or slash-terminated prefixes", () => {
        expect(needsBucketPrefixConfirmation(undefined, { ...existingTarget, bucketPrefix: "" })).toBe(false);
        expect(needsBucketPrefixConfirmation(undefined, { ...existingTarget, bucketPrefix: "folder/" })).toBe(false);
    });

    it("does not warn for an unchanged saved target, but warns for a new or edited prefix or target", () => {
        expect(needsBucketPrefixConfirmation(existingTarget, existingTarget)).toBe(false);
        expect(needsBucketPrefixConfirmation(undefined, existingTarget)).toBe(true);
        expect(needsBucketPrefixConfirmation(existingTarget, { ...existingTarget, bucketPrefix: "other" })).toBe(true);
        expect(needsBucketPrefixConfirmation(existingTarget, { ...existingTarget, bucket: "another-bucket" })).toBe(
            true
        );
        expect(
            needsBucketPrefixConfirmation(existingTarget, { ...existingTarget, endpoint: "https://other.test" })
        ).toBe(true);
    });

    it("presents the requested title and three explicit choices", () => {
        const prompt = getBucketPrefixConfirmationPrompt();

        expect(prompt.title).toBe("Check Object Storage folder prefix");
        expect(prompt.message).toBe(
            "The folder prefix does not end with '/'. Without the slash, it may overlap with another folder prefix."
        );
        expect(prompt.actions).toEqual(["Add trailing slash and continue", "Keep as typed and continue", "Cancel"]);
    });

    it("appends a slash only when explicitly selected and leaves the original draft untouched", async () => {
        const ask = vi.fn(async (prompt: BucketPrefixConfirmationPrompt) => prompt.actions[0]);
        const action = vi.fn();

        await runWithBucketPrefixConfirmation(existingTarget, undefined, undefined, ask, action);
        expect(action).toHaveBeenCalledWith({ ...existingTarget, bucketPrefix: "folder/" });
        expect(existingTarget.bucketPrefix).toBe("folder");
    });

    it("keeps the typed prefix and only asks again if the target changes", async () => {
        const ask = vi.fn(async (prompt: BucketPrefixConfirmationPrompt) => prompt.actions[1]);
        const proceed = vi.fn<(target: BucketPrefixTarget) => void>();

        await runWithBucketPrefixConfirmation(existingTarget, undefined, undefined, ask, proceed);
        expect(proceed).toHaveBeenCalledWith(existingTarget);
        const accepted = proceed.mock.calls[0][0];
        await runWithBucketPrefixConfirmation({ ...existingTarget }, undefined, accepted, ask, proceed);
        expect(ask).toHaveBeenCalledTimes(1);
        expect(proceed).toHaveBeenCalledTimes(2);
        await runWithBucketPrefixConfirmation({ ...existingTarget, bucket: "new" }, undefined, accepted, ask, proceed);
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it.each(["Cancel", false] as const)("does not save or test after %s", async (choice) => {
        const action = vi.fn();
        await runWithBucketPrefixConfirmation(existingTarget, undefined, undefined, async () => choice, action);
        expect(action).not.toHaveBeenCalled();
    });

    it("uses an unchanged saved prefix without asking", async () => {
        const ask = vi.fn(async () => false as const);
        const action = vi.fn();
        await runWithBucketPrefixConfirmation(existingTarget, existingTarget, undefined, ask, action);
        expect(ask).not.toHaveBeenCalled();
        expect(action).toHaveBeenCalledWith(existingTarget);
    });
});
