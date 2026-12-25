import type { SVGProps } from "react";
import type { HomeIconName } from "../lib/home-icons.ts";
import type { HostGlyphName } from "../lib/host-icons.ts";
import type { LayoutIconName } from "../lib/layout-icons.ts";
import type { PocketIconName } from "../lib/pocket-icons.ts";
import type { SpaceIconName } from "../lib/space-icons.ts";

import { PATHS } from "./icon-paths.ts";
export type IconName =
	| keyof typeof PATHS
	| LayoutIconName
	| HomeIconName
	| HostGlyphName
	| PocketIconName
	| SpaceIconName;

/** Icons that modules loaded later bring with them, so the first load carries only what it draws. */
const added: Record<string, string> = {};
export const addIcons = (paths: Record<string, string>): void => {
	Object.assign(added, paths);
};

export function Icon({
	name,
	size = 20,
	...rest
}: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, "name">) {
	return (
		<svg
			viewBox="0 0 24 24"
			width={size}
			height={size}
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
			{...rest}
		>
			<path d={PATHS[name as keyof typeof PATHS] ?? added[name]} />
		</svg>
	);
}
