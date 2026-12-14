import { $msg } from "@/common/translation";

export type BucketPrefixTarget = {
    endpoint: string;
    bucket: string;
    bucketPrefix: string;
};

export type BucketPrefixConfirmationPrompt = {
    title: string;
    message: string;
    actions: readonly [string, string, string];
};

export function needsBucketPrefixConfirmation(
    initialTarget: BucketPrefixTarget | undefined,
    current: BucketPrefixTarget,
    confirmedTarget?: BucketPrefixTarget
): boolean {
    if (!current.bucketPrefix || current.bucketPrefix.endsWith("/")) return false;

    const matches = (target: BucketPrefixTarget | undefined) =>
        target?.endpoint === current.endpoint &&
        target.bucket === current.bucket &&
        target.bucketPrefix === current.bucketPrefix;
    return !matches(initialTarget) && !matches(confirmedTarget);
}

export function getBucketPrefixConfirmationPrompt(): BucketPrefixConfirmationPrompt {
    const appendSlash = $msg("Add trailing slash and continue");
    const keepAsTyped = $msg("Keep as typed and continue");
    const cancel = $msg("Cancel");
    return {
        title: $msg("Check Object Storage folder prefix"),
        message: $msg(
            "The folder prefix does not end with '/'. Without the slash, it may overlap with another folder prefix."
        ),
        actions: [appendSlash, keepAsTyped, cancel],
    };
}

/** Both saving and testing must wait for an explicit choice before using a new prefix. */
export async function runWithBucketPrefixConfirmation(
    current: BucketPrefixTarget,
    initial: BucketPrefixTarget | undefined,
    confirmed: BucketPrefixTarget | undefined,
    ask: (prompt: BucketPrefixConfirmationPrompt) => Promise<string | false>,
    proceed: (target: BucketPrefixTarget) => Promise<void> | void
): Promise<void> {
    if (!needsBucketPrefixConfirmation(initial, current, confirmed)) {
        await proceed(current);
        return;
    }

    const prompt = getBucketPrefixConfirmationPrompt();
    const choice = await ask(prompt);
    if (choice === prompt.actions[0]) {
        await proceed({ ...current, bucketPrefix: `${current.bucketPrefix}/` });
    } else if (choice === prompt.actions[1]) {
        await proceed(current);
    }
}
