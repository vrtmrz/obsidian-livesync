import { describe, expect, it } from "vitest";
import { parseNumericDropdownChoice, parseNumericSettingInput } from "./LiveSyncSetting.numeric.ts";

it("accepts only an integer offered by a numeric dropdown", () => {
    const options = { "0": "Off", "10": "Standard", "1.5": "Invalid" };
    expect(parseNumericDropdownChoice("0", options)).toBe(0);
    expect(parseNumericDropdownChoice("10", options)).toBe(10);
    expect(parseNumericDropdownChoice("1.5", options)).toBeUndefined();
    expect(parseNumericDropdownChoice("60", options)).toBeUndefined();
});

describe("parseNumericSettingInput", () => {
    it("distinguishes blank or invalid drafts from explicit zero", () => {
        expect(parseNumericSettingInput("", {})).toBeUndefined();
        expect(parseNumericSettingInput("   ", {})).toBeUndefined();
        expect(parseNumericSettingInput("invalid", {})).toBeUndefined();
        expect(parseNumericSettingInput("Infinity", {})).toBeUndefined();
        expect(parseNumericSettingInput("0", {})).toBe(0);
    });

    it("keeps unrestricted negative, positive, and decimal values", () => {
        expect(parseNumericSettingInput("-2", {})).toBe(-2);
        expect(parseNumericSettingInput("3", {})).toBe(3);
        expect(parseNumericSettingInput("1.5", {})).toBe(1.5);
    });

    it("enforces inclusive minimum and maximum bounds while permitting an accepted zero", () => {
        const options = { clampMin: 2, clampMax: 5, acceptZero: true };
        expect(parseNumericSettingInput("0", options)).toBe(0);
        expect(parseNumericSettingInput("2", options)).toBe(2);
        expect(parseNumericSettingInput("5", options)).toBe(5);
        expect(parseNumericSettingInput("-1", options)).toBeUndefined();
        expect(parseNumericSettingInput("1", options)).toBeUndefined();
        expect(parseNumericSettingInput("6", options)).toBeUndefined();
    });

    it("requires a safe integer only when requested", () => {
        const options = { clampMin: 0, clampMax: Number.MAX_SAFE_INTEGER, safeInteger: true };
        expect(parseNumericSettingInput("0", options)).toBe(0);
        expect(parseNumericSettingInput("6", options)).toBe(6);
        expect(parseNumericSettingInput("1.5", options)).toBeUndefined();
        expect(parseNumericSettingInput("-1", options)).toBeUndefined();
        expect(parseNumericSettingInput("9007199254740992", options)).toBeUndefined();
    });
});
