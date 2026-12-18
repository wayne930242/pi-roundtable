import { useLayoutEffect, useRef } from "react";
import { translate as t } from "../lib/messages.ts";

/** Keep the explicit approval away from the Start button's click target. */
export function StandingReview({
	document,
	knight,
	disabled,
	confirm,
}: {
	document: string;
	knight: string;
	disabled: boolean;
	confirm(): void;
}) {
	const heading = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		heading.current?.focus();
	}, []);
	return (
		<div className="branch-notice">
			<h3 ref={heading} tabIndex={-1}>
				{t("Review the handoff for {knight}", { knight })}
			</h3>
			<p>
				{t(
					"The document or knight has changed. Confirm only this handoff. The schedule and future instructions stay the same.",
				)}
			</p>
			<pre>{document}</pre>
			<button type="button" disabled={disabled} onClick={confirm}>
				{t("Confirm and start")}
			</button>
		</div>
	);
}
