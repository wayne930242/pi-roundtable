import { PocketWall } from "../components/pocket-wall.tsx";
import { useRoute } from "../lib/router.ts";

/** The notebook as a page of its own: the wall, with the note open beside it marked where there is room. */
export default function PocketPage() {
	const { pane, key } = useRoute();
	return <PocketWall open={pane === "pocket" ? key : undefined} />;
}
