import { useLayoutEffect, useRef } from "react";
import { hrefFor } from "../lib/router.ts";
import { Icon, type IconName } from "./icons.tsx";

export interface NavRoot {
	/** The root's own address, and the name its page is kept under. */
	pane: string;
	label: string;
	icon: IconName;
	/** Where the switch goes, when that is not the root's bare address. */
	key?: string | undefined;
	/** Not on the rail: on a wide screen it is always in view. */
	phoneOnly?: boolean;
	/** At the foot of the rail. */
	end?: boolean;
	/** How much there waits on the person. */
	count?: number;
}

/** The switch between the roots: a bar at the foot of a phone, a rail beside everything on a wide screen. */
export function SteadyNav(props: {
	label: string;
	roots: readonly NavRoot[];
	current: string;
	wide: boolean;
	/** A page lies over it. */
	covered: boolean;
}) {
	const { wide, current } = props;
	const nav = useRef<HTMLElement>(null);
	const glow = useRef<HTMLSpanElement>(null);
	const roots = props.roots.filter((root) => !(wide && root.phoneOnly));
	// One pill moves behind the chosen root, icon and label both.
	// biome-ignore lint/correctness/useExhaustiveDependencies: another root, or another layout, moves the pill
	useLayoutEffect(() => {
		const bar = nav.current;
		const pill = glow.current;
		if (!bar || !pill) return;
		const place = () => {
			const chosen = bar.querySelector<HTMLElement>('[aria-current="page"]');
			pill.hidden = !chosen;
			if (!chosen) return;
			const x = chosen.offsetLeft + (chosen.offsetWidth - pill.offsetWidth) / 2;
			const y =
				chosen.offsetTop + (chosen.offsetHeight - pill.offsetHeight) / 2;
			pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
		};
		place();
		// It slides from one root to the next, and stands at the first at once.
		const frame = requestAnimationFrame(() => {
			pill.dataset.placed = "";
		});
		const watcher =
			typeof ResizeObserver === "undefined"
				? undefined
				: new ResizeObserver(place);
		watcher?.observe(bar);
		return () => {
			cancelAnimationFrame(frame);
			watcher?.disconnect();
		};
	}, [current, wide, roots.length]);
	return (
		<nav
			ref={nav}
			className="steady-nav"
			aria-label={props.label}
			inert={props.covered}
		>
			<span ref={glow} className="steady-glow" aria-hidden="true" />
			{roots.map((root) => (
				<a
					key={root.pane}
					href={hrefFor(!root.pane && root.key ? "room" : root.pane, root.key)}
					data-root={root.pane || "conversation"}
					data-end={root.end || undefined}
					aria-current={root.pane === current ? "page" : undefined}
					onClick={(event) => {
						// Pressed where it already stands, it is no visit of its own to go back from.
						if (event.currentTarget.href === window.location.href)
							event.preventDefault();
					}}
				>
					<Icon name={root.icon} size={21} />
					<span>{root.label}</span>
					{root.count ? <b className="steady-pip">{root.count}</b> : null}
				</a>
			))}
		</nav>
	);
}
