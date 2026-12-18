import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { legacyNavigation } from "../lib/primary-chat.ts";
import { hrefFor } from "../lib/router.ts";
import { Icon } from "./icons.tsx";

export function LedgerLink() {
	if (!legacyNavigation(useConfig())) return null;
	return (
		<a className="header-button" href={hrefFor("tasks")}>
			<Icon name="board" size={18} />
			{t("Task board")}
		</a>
	);
}
