import { createRoot } from "react-dom/client";
import { isTraditionalChineseTaiwan } from "../../src/i18n/locale.ts";
import { setPresentation } from "../lib/messages.ts";
import { initTheme, paintThemeColor } from "../lib/theme.ts";
import "../lib/space-icons.ts";
import { GuestPage } from "./page.tsx";
import { Visit } from "./visit.ts";

declare const GUEST_MESSAGES: Record<string, string>;
const visit = new Visit();
initTheme();
const media = matchMedia("(min-width: 760px)");
function width() {
	document.documentElement.dataset.steady = media.matches ? "wide" : "narrow";
}
width();
media.addEventListener("change", width);
visit.subscribe(() => {
	const me = visit.me ?? visit.endedLook;
	if (!me) return;
	document.documentElement.lang = me.locale;
	if (document.documentElement.dataset.look !== me.look) {
		document.documentElement.dataset.look = me.look;
		paintThemeColor();
	}
	setPresentation({
		locale: me.locale,
		...(isTraditionalChineseTaiwan(me.locale) && { messages: GUEST_MESSAGES }),
	});
});
const root = document.getElementById("guest");
if (root) createRoot(root).render(<GuestPage visit={visit} />);
