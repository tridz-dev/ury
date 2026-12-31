/** A contained piece of a screen: a panel or a card that sits on the canvas. */
export const surfaceClass = 'rounded-lg border border-hair bg-card shadow-sm';

/** The bar at the start edge of the row that is chosen or open. Works in both directions. */
export const accentBarClass =
  'relative before:absolute before:inset-y-2 before:start-0 before:w-1 before:rounded-e-full before:bg-primary';

/** The chosen segment of a track: lifted out of it, not boxed in. */
export const raisedSelectedClass = 'bg-card text-primary shadow ring-1 ring-hair';
