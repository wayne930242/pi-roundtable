import { translate as t } from "../lib/messages.ts";

/** Over the page: what went wrong there, one line for each thing, and the way to look. */
export function TaskWarning({
	lines,
	refresh,
}: {
	lines: readonly string[];
	refresh(): void;
}) {
	if (!lines.length) return null;
	return (
		<div role="alert" className="task-warning">
			<div>
				{lines.map((line) => (
					<div key={line}>{line}</div>
				))}
			</div>
			<button type="button" className="link-button" onClick={refresh}>
				{t("Refresh tasks")}
			</button>
		</div>
	);
}
