import { useLayoutEffect } from 'react';
import { create } from 'zustand';
import { useRootStore } from '../store/root-store';

/** How the register draws the dishes. Drawing only: no view asks the server for anything. */
export const DISH_VIEWS = ['small-pictures', 'large-pictures', 'no-pictures', 'list'] as const;
export type DishView = (typeof DISH_VIEWS)[number];

export const DISPLAY_SIZES = ['comfortable', 'compact'] as const;
export type DisplaySize = (typeof DISPLAY_SIZES)[number];

export interface RegisterDisplay {
  dishes: DishView;
  size: DisplaySize;
}

/** Used until a cashier chooses. A default for the whole restaurant would be read here. */
export const DEFAULT_DISPLAY: RegisterDisplay = { dishes: 'small-pictures', size: 'comfortable' };

const storageKey = (user: string) => `ury_register_display:${user}`;

const read = (user: string): RegisterDisplay => {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(user)) ?? 'null') as Partial<RegisterDisplay> | null;
    return {
      dishes: DISH_VIEWS.find((view) => view === saved?.dishes) ?? DEFAULT_DISPLAY.dishes,
      size: DISPLAY_SIZES.find((size) => size === saved?.size) ?? DEFAULT_DISPLAY.size,
    };
  } catch {
    return DEFAULT_DISPLAY;
  }
};

const write = (user: string, display: RegisterDisplay | null) => {
  try {
    if (display) localStorage.setItem(storageKey(user), JSON.stringify(display));
    else localStorage.removeItem(storageKey(user));
  } catch {
    // Storage is off or full: the choice lasts until the page is reloaded.
  }
};

interface RegisterDisplayStore extends RegisterDisplay {
  user: string;
  load: (user: string) => void;
  choose: (choice: Partial<RegisterDisplay>) => void;
  /** Forgets the choice, so a later default applies again. */
  reset: () => void;
}

/** Remembered on this device for each user. */
export const useRegisterDisplayStore = create<RegisterDisplayStore>((set, get) => ({
  user: '',
  ...DEFAULT_DISPLAY,
  load: (user) => {
    if (user !== get().user) set({ user, ...read(user) });
  },
  choose: (choice) => {
    const { user, dishes, size } = get();
    const display = { dishes, size, ...choice };
    write(user, display);
    set(display);
  },
  reset: () => {
    write(get().user, null);
    set(DEFAULT_DISPLAY);
  },
}));

/**
 * Shows the signed-in user's own choice. Call once, on the register, and draw no dish before it returns true:
 * the default view would already ask for pictures that this user turned off.
 */
export const useLoadRegisterDisplay = () => {
  const user = useRootStore((state) => state.user?.name ?? '');
  const load = useRegisterDisplayStore((state) => state.load);
  useLayoutEffect(() => load(user), [load, user]);
  return useRegisterDisplayStore((state) => state.user === user);
};

export const useCompact = () => useRegisterDisplayStore((state) => state.size === 'compact');

/** A menu without any picture, or a profile that hides them, has nothing for the picture views to show. */
export const viewFor = (dishes: DishView, hasPhotos: boolean): DishView =>
  hasPhotos || dishes === 'list' ? dishes : 'no-pictures';
