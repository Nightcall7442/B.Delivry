import type { StoreDto } from '@bazar/types';

/** What every card above the tabs gets: the stall, a reload after a save, and the page's note. */
export interface StallCardProps {
  store: StoreDto;
  /** Something was saved: read the stall again. */
  onChange: () => void;
  /** A passing note under the title: what was saved, or why not. */
  say: (text: string) => void;
}
