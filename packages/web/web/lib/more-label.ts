import { translate as t } from "./messages.ts";

export function moreLabel(pane: string, fallback: string): string {
	switch (pane) {
		case "more/roster":
			return t("Knight roster");
		case "more/groups":
			return t("Groups");
		case "more/archive":
			return t("Archived");
		case "settings":
			return t("Appearance, notifications and account");
		case "presets":
			return t("Helper templates");
		case "notes":
			return t("Memory");
		case "schedules":
			return t("All schedules");
		case "prompts":
			return t("Main prompts");
		default:
			return fallback;
	}
}
