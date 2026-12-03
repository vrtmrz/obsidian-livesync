export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

export function compareCodeUnits(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

export function isLocalObservationSequence(value: unknown): value is string | number {
    return isNonEmptyString(value) || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}
