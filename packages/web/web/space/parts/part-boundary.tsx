import { Component, type ErrorInfo, type ReactNode } from "react";
import { translate as t } from "../../lib/messages.ts";

/** One part that fails says so in its own place; the others go on. */
export class PartBoundary extends Component<
	{ children: ReactNode },
	{ broken: boolean }
> {
	override state = { broken: false };
	static getDerivedStateFromError() {
		return { broken: true };
	}
	override componentDidCatch(error: unknown, info: ErrorInfo): void {
		console.error("a part of a Space failed", error, info.componentStack);
	}
	override render(): ReactNode {
		if (!this.state.broken) return this.props.children;
		return (
			<p className="space-small" data-broken="" role="alert">
				{t("This part does not open.")}{" "}
				<button
					type="button"
					className="secondary"
					onClick={() => this.setState({ broken: false })}
				>
					{t("Try again")}
				</button>
			</p>
		);
	}
}
