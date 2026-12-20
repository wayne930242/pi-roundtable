import { useWaiting } from "../lib/approvals.ts";
import { plural } from "../lib/messages.ts";
import { Icon } from "./icons.tsx";

/** The cards waiting on the person, in the always-visible chrome; a press goes to them. Gone at zero. */
export function WaitingButton() {
	const rows = useWaiting();
	const count = rows.length;
	if (!count) return null;
	const label = plural(count, "{count} card waiting", "{count} cards waiting");
	return (
		<button
			type="button"
			className="waiting-button"
			aria-label={label}
			title={label}
			onClick={() =>
				import("../lib/waiting.ts").then((m) => m.openWaiting(rows))
			}
		>
			<Icon name="shield" size={16} />
			{count}
		</button>
	);
}
