/** Whether a value is a non-null object. Arrays satisfy this check. */
export function isNonNullObject(value: unknown): value is object {
    return typeof value === "object" && value !== null;
}
