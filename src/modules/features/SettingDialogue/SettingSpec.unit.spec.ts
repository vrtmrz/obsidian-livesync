import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { statusDisplay, type ConfigurationItem } from "@vrtmrz/livesync-commonlib/compat/common/types";
import { setLang } from "@/common/translation";
import { getConfig, type OnDialogSettings } from "./settingConstants.ts";
import {
    isValidSettingSpecValue,
    renderLegacySettingSpec,
    toLegacySettingBinding,
    toObsidianSettingDefinition,
    type PersistedSettingKey,
    type SettingSpec,
} from "./SettingSpec.ts";
import { createAdvancedSettingSpecGroups } from "./AdvancedSettingSpecs.ts";
import { createExtraMenuSettingSpecGroup, createGeneralSettingSpecGroups } from "./GeneralSettingSpecs.ts";

const rangeMessages = {
    valueShouldBeInRange: ({ min, max }: { min?: number; max?: number }) => `${min ?? "~"}..${max ?? "~"}`,
};
const coordinatedGCOff = { useCoordinatedGC: () => false };

describe("Advanced setting specifications", () => {
    it("lists only the ten controls currently exposed by the Advanced page", () => {
        const groups = createAdvancedSettingSpecGroups({ ...coordinatedGCOff, isCouchDB: () => true });

        expect(groups.map(({ heading }) => heading)).toEqual([
            "Memory cache",
            "Local Database Tweak",
            "Transfer Tweak",
            "Remote Database Tweak",
        ]);
        expect(groups.flatMap(({ items }) => items.map(({ key }) => key))).toEqual([
            "hashCacheMaxCount",
            "chunkSplitterVersion",
            "customChunkSize",
            "strictContentCheckOnStartup",
            "readChunksOnline",
            "useOnlyLocalChunk",
            "concurrencyOfReadChunksOnline",
            "minimumIntervalOfReadChunksOnline",
            "autoAcceptCompatibleTweak",
            "enableCompression",
        ]);
    });

    it("exposes strict content checking as an ungated Advanced toggle", () => {
        const spec = createAdvancedSettingSpecGroups({ ...coordinatedGCOff, isCouchDB: () => false })
            .find(({ heading }) => heading === "Local Database Tweak")
            ?.items.find(({ key }) => key === "strictContentCheckOnStartup");
        if (!spec) throw new Error("Strict content checking is not exposed on the Advanced page");

        expect(spec.control).toEqual({ type: "toggle" });
        expect(spec.visible).toBeUndefined();
        expect(spec.disabled).toBeUndefined();
    });

    it("keeps the four remote chunk controls CouchDB-only", () => {
        let couchDB = false;
        const groups = createAdvancedSettingSpecGroups({ ...coordinatedGCOff, isCouchDB: () => couchDB });
        const conditional = groups.flatMap(({ items }) => items).filter(({ visible }) => visible !== undefined);

        expect(conditional.map(({ key }) => key)).toEqual([
            "readChunksOnline",
            "useOnlyLocalChunk",
            "concurrencyOfReadChunksOnline",
            "minimumIntervalOfReadChunksOnline",
        ]);
        expect(conditional.every(({ visible }) => visible?.() === false)).toBe(true);

        couchDB = true;
        expect(conditional.every(({ visible }) => visible?.() === true)).toBe(true);
    });

    it("keeps on-demand settings visible and disables them while Coordinated GC is enabled on CouchDB", () => {
        let useCoordinatedGC = false;
        let isCouchDB = true;
        const context = { isCouchDB: () => isCouchDB, useCoordinatedGC: () => useCoordinatedGC };
        const groups = createAdvancedSettingSpecGroups(context);
        const onDemandKeys = ["readChunksOnline", "concurrencyOfReadChunksOnline", "minimumIntervalOfReadChunksOnline"];
        const transfer = groups.find(({ heading }) => heading === "Transfer Tweak");
        const onDemand = transfer?.items.filter(({ key }) => onDemandKeys.includes(key)) ?? [];

        expect(onDemand.map(({ key }) => key)).toEqual(onDemandKeys);
        expect(onDemand.map(({ visible, disabled }) => [visible?.(), disabled?.()])).toEqual([
            [true, false], [true, false], [true, false],
        ]);
        useCoordinatedGC = true;
        expect(onDemand.map(({ visible, disabled }) => [visible?.(), disabled?.()])).toEqual([
            [true, true], [true, true], [true, true],
        ]);
        expect(transfer?.items.find(({ key }) => key === "useOnlyLocalChunk")?.disabled).toBeUndefined();
        isCouchDB = false;
        expect(onDemand.map(({ visible, disabled }) => [visible?.(), disabled?.()])).toEqual([
            [false, false], [false, false], [false, false],
        ]);
    });

    it("excludes transient settings-dialogue keys from the persisted key type", () => {
        type OnDialogOverlap = Extract<keyof OnDialogSettings, PersistedSettingKey>;
        expectTypeOf<OnDialogOverlap>().toEqualTypeOf<never>();
    });

    it("resolves translated Commonlib metadata for every explicitly exposed key", () => {
        const specs = [
            ...createAdvancedSettingSpecGroups({ ...coordinatedGCOff, isCouchDB: () => true }),
            ...createGeneralSettingSpecGroups({
                showEditorStatusDetails: () => true,
                showVerboseLog: () => true,
            }),
        ].flatMap(({ items }) => items);

        for (const spec of specs) {
            const metadata = getConfig(spec.key);
            expect(metadata, spec.key).not.toBe(false);
            if (!metadata) {
                throw new Error(`Missing setting metadata for ${spec.key}`);
            }
            const definition = toObsidianSettingDefinition(spec, metadata, rangeMessages);
            expect(definition.name).toBe(`${metadata.name}${statusDisplay(metadata.status)}`);
        }
    });
});

describe("General setting specifications", () => {
    it("renders network warning choices in Traditional Chinese", () => {
        setLang("zh-tw");
        try {
            const spec = createGeneralSettingSpecGroups({
                showEditorStatusDetails: () => false,
                showVerboseLog: () => false,
            })
                .flatMap(({ items }) => items)
                .find(({ key }) => key === "networkWarningStyle");
            if (spec?.control.type !== "dropdown") throw new Error("Expected a network warning dropdown");
            expect(Object.values(spec.control.options()).sort()).toEqual(
                ["顯示完整橫幅", "僅顯示圖示", "完全隱藏"].sort()
            );
        } finally {
            setLang("def");
        }
    });

    it("shares every General, Logging, and File identity control between the imperative and declarative renderers", () => {
        const groups = createGeneralSettingSpecGroups({
            showEditorStatusDetails: () => true,
            showVerboseLog: () => true,
        });

        expect(groups.map(({ heading }) => heading)).toEqual(["Appearance", "Logging", "File identity"]);
        expect(groups.flatMap(({ items }) => items.map(({ key }) => key))).toEqual([
            "displayLanguage",
            "showStatusOnEditor",
            "showOnlyIconsOnEditor",
            "showStatusOnStatusbar",
            "hideFileWarningNotice",
            "syncGuardEnabled",
            "syncGuardMinimumFiles",
            "networkWarningStyle",
            "lessInformationInLog",
            "showVerboseLog",
            "pathNormalizationVersion",
        ]);
    });

    it("exposes path identity for every remote type as a reconstruction-required dropdown", () => {
        const spec = createGeneralSettingSpecGroups({
            showEditorStatusDetails: () => false,
            showVerboseLog: () => false,
        })
            .flatMap(({ items }) => items)
            .find(({ key }) => key === "pathNormalizationVersion");
        if (!spec) throw new Error("Path identity mode is not exposed in General settings");
        if (spec.control.type !== "numeric-dropdown") throw new Error("Expected a numeric dropdown");

        expect(spec).toMatchObject({ key: "pathNormalizationVersion", holdValue: true });
        expect(spec.visible).toBeUndefined();
        expect(spec.control.options()).toEqual({
            "0": "Legacy path identity",
            "1": "Unicode NFC path identity",
        });
        expect(isValidSettingSpecValue(spec, 0)).toBe(true);
        expect(isValidSettingSpecValue(spec, 1)).toBe(true);
        expect(isValidSettingSpecValue(spec, 0.5)).toBe(false);
        expect(isValidSettingSpecValue(spec, 2)).toBe(false);

        const definition = toObsidianSettingDefinition(spec, { name: "Path identity mode" }, rangeMessages);
        expect(definition.control).toEqual({
            type: "dropdown",
            key: "pathNormalizationVersion",
            options: { "0": "Legacy path identity", "1": "Unicode NFC path identity" },
        });
        expect(toLegacySettingBinding(spec)).toEqual({
            type: "numeric-dropdown",
            key: "pathNormalizationVersion",
            options: {
                holdValue: true,
                options: { "0": "Legacy path identity", "1": "Unicode NFC path identity" },
            },
        });
    });

    it("keeps the three feature-level controls together under Extra menus", () => {
        const group = createExtraMenuSettingSpecGroup();

        expect(group.heading).toBe("Extra menus");
        expect(group.items.map(({ key }) => key)).toEqual(["useAdvancedMode", "usePowerUserMode", "useEdgeCaseMode"]);
    });

    it("retains the two conditional visibility rules", () => {
        let editorDetails = false;
        let verboseLog = false;
        const specs = createGeneralSettingSpecGroups({
            showEditorStatusDetails: () => editorDetails,
            showVerboseLog: () => verboseLog,
        }).flatMap(({ items }) => items);
        const editorIcons = specs.find(({ key }) => key === "showOnlyIconsOnEditor");
        const verbose = specs.find(({ key }) => key === "showVerboseLog");

        expect(editorIcons?.visible?.()).toBe(false);
        expect(verbose?.visible?.()).toBe(false);
        editorDetails = true;
        verboseLog = true;
        expect(editorIcons?.visible?.()).toBe(true);
        expect(verbose?.visible?.()).toBe(true);
    });
});

describe("SettingSpec conversion", () => {
    it("maps metadata and a toggle to an Obsidian definition without importing the runtime API", () => {
        const visible = vi.fn(() => true);
        const disabled = vi.fn(() => false);
        const spec: SettingSpec = {
            key: "autoAcceptCompatibleTweak",
            control: { type: "toggle", defaultValue: true },
            aliases: ["compatible tweaks"],
            visible,
            disabled,
        };
        const metadata = {
            name: "Automatic compatibility",
            desc: "Accept compatible values.",
            status: "BETA",
        } satisfies ConfigurationItem;

        expect(toObsidianSettingDefinition(spec, metadata, rangeMessages)).toEqual({
            name: `Automatic compatibility${statusDisplay("BETA")}`,
            desc: "Accept compatible values.",
            aliases: ["compatible tweaks"],
            visible,
            control: {
                type: "toggle",
                key: "autoAcceptCompatibleTweak",
                defaultValue: true,
                disabled,
            },
        });
    });

    it("maps dropdown options to both native and legacy representations", () => {
        const options = {
            "v3-rabin-karp": "V3",
            legacy: "Legacy",
        };
        const spec: SettingSpec = {
            key: "chunkSplitterVersion",
            control: { type: "dropdown", options: () => options },
        };
        const metadata = {
            name: "Chunk splitter",
            placeHolder: "Select a splitter",
        } satisfies ConfigurationItem;

        expect(toObsidianSettingDefinition(spec, metadata, rangeMessages).control).toEqual({
            type: "dropdown",
            key: "chunkSplitterVersion",
            options,
        });
        expect(toLegacySettingBinding(spec)).toEqual({
            type: "dropdown",
            key: "chunkSplitterVersion",
            options: { options },
        });
    });

    it("maps number limits and zero exceptions to equivalent validation", () => {
        const spec: SettingSpec = {
            key: "hashCacheMaxCount",
            control: { type: "number", min: 10, max: 100, allowZero: true },
        };
        const metadata = { name: "Cache size" } satisfies ConfigurationItem;
        const definition = toObsidianSettingDefinition(spec, metadata, rangeMessages);
        const control = definition.control;

        expect(control).toMatchObject({
            type: "number",
            key: "hashCacheMaxCount",
            min: 0,
            max: 100,
        });
        if (control.type !== "number") {
            throw new Error("Expected a number control");
        }
        expect(control.validate?.(0)).toBeUndefined();
        expect(control.validate?.(10)).toBeUndefined();
        expect(control.validate?.(5)).toBe("10..100");
        expect(control.validate?.(101)).toBe("10..100");
        expect(toLegacySettingBinding(spec)).toEqual({
            type: "number",
            key: "hashCacheMaxCount",
            options: { clampMin: 10, clampMax: 100, acceptZero: true },
        });
    });

    it("checks the maximum before applying a zero exception, as the legacy renderer does", () => {
        const spec: SettingSpec = {
            key: "hashCacheMaxCount",
            control: { type: "number", max: -1, allowZero: true },
        };
        const definition = toObsidianSettingDefinition(spec, { name: "Cache size" }, rangeMessages);
        const control = definition.control;
        if (control.type !== "number") {
            throw new Error("Expected a number control");
        }

        expect(control.validate?.(0)).toBe("~..-1");
    });

    it("dispatches a specification through the existing AutoWire renderer", () => {
        const renderer = {
            autoWireToggle: vi.fn(),
            autoWireNumeric: vi.fn(),
            autoWireNumericDropDown: vi.fn(),
            autoWireDropDown: vi.fn(),
        };
        const visible = vi.fn(() => false);
        const spec: SettingSpec = {
            key: "readChunksOnline",
            control: { type: "toggle" },
            visible,
        };

        renderLegacySettingSpec(renderer, spec);

        expect(renderer.autoWireToggle).toHaveBeenCalledOnce();
        const [, options] = renderer.autoWireToggle.mock.calls[0];
        expect(options.onUpdate()).toEqual({ visibility: false });
        expect(visible).toHaveBeenCalledOnce();
        expect(renderer.autoWireNumeric).not.toHaveBeenCalled();
        expect(renderer.autoWireNumericDropDown).not.toHaveBeenCalled();
        expect(renderer.autoWireDropDown).not.toHaveBeenCalled();
    });
});
