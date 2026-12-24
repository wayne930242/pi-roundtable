import { translate as t } from "../../lib/messages.ts";

/**
 * No answer came, or none that tells. The same request goes out again, so whatever became of the first
 * one it is done once; or he lets it go.
 */
export function Doubt({
	busy,
	signedOut,
	again,
	letGo,
}: {
	busy: boolean;
	signedOut: boolean;
	again(): void;
	letGo(): void;
}) {
	return (
		<div className="space-doubt" role="status">
			{busy ? (
				<p>{t("Asking whether it was saved")}</p>
			) : (
				<p>
					<b>{t("Not sure whether it was saved.")}</b>{" "}
					{t("Asking again never records it twice.")}
					{signedOut ? (
						<>
							{" "}
							{t("The sign-in has ended. Reload the page to sign in again.")}
						</>
					) : null}
				</p>
			)}
			<button
				type="button"
				className="secondary"
				disabled={busy}
				aria-busy={busy || undefined}
				onClick={again}
			>
				{t("Ask again")}
			</button>
			<button
				type="button"
				className="secondary"
				disabled={busy}
				onClick={letGo}
			>
				{t("Throw away")}
			</button>
		</div>
	);
}
