/**
 * KC-003. The shape of the brief. KC-106 renders it.
 *
 * Purity: types and constant lists only.
 * Reads: nothing.
 */

/** Always in this order (brief §6). */
export const BRIEF_SECTIONS = [
  'goal',
  'me',
  'nudges',
  'other-leases',
  'open-tasks',
  'handoffs',
  'decisions',
  'activity',
] as const;
export type BriefSectionId = (typeof BRIEF_SECTIONS)[number];

export interface BriefSection {
  id: BriefSectionId;
  /** The rendered section, already cleaned and wrapped as data. */
  text: string;
  shown: number;
  /** Left out to stay under the budget, or older than the last few that a section shows. */
  omitted: number;
  /** How to see what was left out. `null` when nothing was. */
  fetch: string | null;
}

export interface Brief {
  /** `full` at session start, `delta` for only what changed since a cursor. */
  kind: 'full' | 'delta';
  /**
   * The sections that have text, joined and marked as members' notes, ready to add to an agent's
   * context. Empty when a delta has no changes.
   */
  text: string;
  /** Characters divided by 4, rounded up. */
  estimatedTokens: number;
  sections: BriefSection[];
  /** Pass it back as `since` to get the next delta. */
  cursor: string;
}
