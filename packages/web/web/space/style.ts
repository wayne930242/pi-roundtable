import { installStyle } from "../lib/lazy-style.ts";
import css from "../styles/space.css" with { type: "text" };
import builderCss from "../styles/space-builder.css" with { type: "text" };
import partsCss from "../styles/space-parts.css" with { type: "text" };
import shareCss from "../styles/space-share.css" with { type: "text" };

export const installSpaceStyle = (): void => {
	installStyle("space", css);
	installStyle("space-parts", partsCss);
	installStyle("space-builder", builderCss);
	installStyle("space-share", shareCss);
};
