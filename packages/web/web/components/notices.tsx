import { translate as t } from "../lib/messages.ts";
import { dismissToast, expandToast, useToasts } from "../lib/toast.ts";
import { Icon } from "./icons.tsx";
export function Notices() {
	const toasts = useToasts();
	return (
		<div className="toaster" role="status" aria-live="polite">
			{toasts.map((one) => (
				<div key={one.id} className="toast" data-tone={one.tone}>
					<span>
						{one.text}
						{one.full && !one.expanded ? (
							<button
								className="secondary toast-action"
								type="button"
								onClick={() => expandToast(one.id)}
							>
								{t("Show all")}
							</button>
						) : null}
					</span>
					{one.action ? (
						<button
							type="button"
							className="secondary toast-action"
							onClick={() => {
								dismissToast(one.id);
								one.action?.run();
							}}
						>
							{one.action.label}
						</button>
					) : null}
					<button
						type="button"
						className="icon-button"
						aria-label={t("Dismiss")}
						onClick={() => dismissToast(one.id)}
					>
						<Icon name="close" size={16} />
					</button>
				</div>
			))}
		</div>
	);
}
