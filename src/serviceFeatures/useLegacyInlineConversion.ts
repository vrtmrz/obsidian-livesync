import type { NecessaryServices } from "@vrtmrz/livesync-commonlib/compat/interfaces/ServiceModule";
import { Logger, LOG_LEVEL_NOTICE, LOG_LEVEL_VERBOSE } from "@vrtmrz/livesync-commonlib/compat/common/logger";
import { $msg } from "@/common/translation";
import type { ObsidianNoticeGroups } from "@/modules/services/ObsidianNoticeGroups";
import { convertLegacyInlineFile, listLegacyInlineFiles } from "./legacyInlineConversion";
import {
    EVENT_CONVERT_LEGACY_INLINE,
    EVENT_LEGACY_INLINE_SKIPPED,
    type LegacyInlineTarget,
} from "./legacyInlineEvents";

type LegacyInlineConversionHost = NecessaryServices<"database" | "path" | "API" | "appLifecycle" | "UI", never>;

const resultMessages = {
    failed: "LegacyInline.Failed",
    converted: "LegacyInline.Converted",
    stale: "LegacyInline.Stale",
    "identity-mismatch": "LegacyInline.Mismatch",
} as const;

/** Offer each live legacy leaf separately, including conflicts with the same path. */
async function pickLegacyInlineFile(services: Pick<LegacyInlineConversionHost["services"], "database" | "UI">) {
    try {
        const targets = await listLegacyInlineFiles(services.database.localDatabase);
        if (targets.length === 0) {
            Logger($msg("LegacyInline.None"), LOG_LEVEL_NOTICE);
            return;
        }
        const choices = new Map(targets.map((target) => [target.path + " (" + target.revision + ")", target]));
        const selection = await services.UI.confirm.askSelectString(
            $msg("LegacyInline.Pick"),
            [...choices.keys()].sort()
        );
        return choices.get(selection);
    } catch (error) {
        Logger($msg("LegacyInline.ListFailed"), LOG_LEVEL_NOTICE);
        Logger(error, LOG_LEVEL_VERBOSE);
    }
}

/** Connect manual conversion requests from the Inspector, Notice actions and command palette. */
export function useLegacyInlineConversion(
    { services }: LegacyInlineConversionHost,
    notices: Pick<ObsidianNoticeGroups, "setItem" | "finish" | "removeItem" | "hide">
): void {
    const events = services.context.events;
    const group = "legacy-inline-files";
    const request = (target: LegacyInlineTarget) => events.emitEvent(EVENT_CONVERT_LEGACY_INLINE, target);
    const stopSkipped = events.onEvent(EVENT_LEGACY_INLINE_SKIPPED, (target) => {
        notices.setItem(group, target.id + "@" + target.revision, {
            message: $msg("LegacyInline.Skipped", { FILE: target.path }),
            action: { label: $msg("LegacyInline.Convert"), onSelect: () => request(target) },
        });
        notices.finish(group, { durationMs: 15000 });
    });
    const stopConvert = events.onEvent(EVENT_CONVERT_LEGACY_INLINE, async (target) => {
        const file = { FILE: target.path };
        try {
            const result = await convertLegacyInlineFile(services.database.localDatabase, services.path, target);
            Logger($msg(resultMessages[result], file), LOG_LEVEL_NOTICE);
            if (result === "converted" || result === "stale")
                notices.removeItem(group, target.id + "@" + target.revision);
        } catch (error) {
            Logger($msg("LegacyInline.Failed", file), LOG_LEVEL_NOTICE);
            Logger(error, LOG_LEVEL_VERBOSE);
        }
    });
    services.appLifecycle.onInitialise.addHandler(() => {
        services.API.addCommand({
            id: "convert-legacy-inline-file",
            name: $msg("LegacyInline.Pick"),
            callback: async () => {
                const target = await pickLegacyInlineFile(services);
                if (target) request(target);
            },
        });
        return Promise.resolve(true);
    });
    services.appLifecycle.onUnload.addHandler(() => {
        stopSkipped();
        stopConvert();
        notices.hide(group);
        return Promise.resolve(true);
    });
}
