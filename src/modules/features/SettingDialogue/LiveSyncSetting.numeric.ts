export interface NumericSettingOptions {
    clampMin?: number;
    clampMax?: number;
    acceptZero?: boolean;
    safeInteger?: boolean;
}

export function parseNumericDropdownChoice(
    choice: string,
    options: Readonly<Record<string, string>>
): number | undefined {
    const value = Number(choice);
    return Number.isInteger(value) && Object.prototype.hasOwnProperty.call(options, choice) ? value : undefined;
}

export function parseNumericSettingInput(value: string, options: NumericSettingOptions): number | undefined {
    if (value.trim() === "") {
        return undefined;
    }

    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) {
        return undefined;
    }
    if (options.safeInteger && !Number.isSafeInteger(numericValue)) {
        return undefined;
    }
    if (options.clampMax !== undefined && numericValue > options.clampMax) {
        return undefined;
    }
    if (
        options.clampMin !== undefined &&
        numericValue < options.clampMin &&
        !(options.acceptZero && numericValue === 0)
    ) {
        return undefined;
    }

    return numericValue;
}
