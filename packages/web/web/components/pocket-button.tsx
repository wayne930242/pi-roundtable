import { translate as t } from "../lib/messages.ts";
import { showPocketPanel, usePocketPanel } from "../lib/pocket-panel.ts";
import { Icon } from "./icons.tsx";
import "../lib/pocket-icons.ts";

/** The conversation header's way to the notebook. */
export default function PocketButton() {
	const open = usePocketPanel();
	return (
		<button
			type="button"
			className="icon-button"
			aria-label={t("Pocket notebook")}
			aria-pressed={open}
			onClick={() => showPocketPanel(!open)}
		>
			<Icon name="paper" />
		</button>
	);
}
