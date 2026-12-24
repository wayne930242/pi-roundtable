import type { ReactNode } from "react";

// Where the Builder comes in. It is not there yet, and a button that leads nowhere would be worse
// than none, so each place is empty; the layout around them already leaves the room.

/** In the head of a Space: change something of it. */
export const AdjustPlace = (_props: { space: string }): ReactNode => null;
/** After the last book of the shelf: a new Space. */
export const NewSpacePlace = (): ReactNode => null;
/** The first time: say what you want. */
export const FirstSpacePlace = (): ReactNode => null;
