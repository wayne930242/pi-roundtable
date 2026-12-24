import { translate as t } from "../../lib/messages.ts";

/** No answer came. The same request goes out again, so whatever became of the first one it is done once. */
export function Doubt({ busy, again }: { busy: boolean; again(): void }) {
	return (
		<div className="space-doubt" role="status">
			<p>
				<b>{t("Not sure whether it was saved.")}</b>{" "}
				{t("Asking again never records it twice.")}
			</p>
			<button
				type="button"
				className="secondary"
				disabled={busy}
				aria-busy={busy || undefined}
				onClick={again}
			>
				{busy ? t("Asking…") : t("Ask again")}
			</button>
		</div>
	);
}
