export type List = {
  id: string;
  name: string;
  emoji: string;
  spotIds: string[];
};

// Lists start empty — the user builds them from their saved spots.
export const SEED_LISTS: List[] = [];
