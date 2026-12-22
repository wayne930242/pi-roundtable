import type { WaitingEntry } from "../lib/approval-index.ts";
import { useWaiting } from "../lib/approvals.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { Icon } from "./icons.tsx";

/** The cards waiting on the person, in the always-visible chrome; a press goes to them. Gone at zero. */
export function WaitingButton({
	work,
	rows: some,
}: {
	work?: "index" | "phone";
	/** Only these cards, where the others have a row of their own. */
	rows?: readonly WaitingEntry[];
} = {}) {
	const all = useWaiting();
	const rows = some ?? all;
	const count = rows.length;
	if (!count) return null;
	const label = plural(count, "{count} card waiting", "{count} cards waiting");
	return (
		<button
			type="button"
			className="waiting-button"
			data-work={work}
			aria-label={label}
			title={label}
			onClick={() =>
				import("../lib/waiting.ts").then((m) => m.openWaiting(rows))
			}
		>
			<Icon name="shield" size={16} />
			{work === "index" ? (
				<>
					{plural(count, "{count} card to approve", "{count} cards to approve")}
					<Icon name="chevron" size={16} />
				</>
			) : work ? (
				t("Pending {count}", { count })
			) : (
				count
			)}
		</button>
	);
}
