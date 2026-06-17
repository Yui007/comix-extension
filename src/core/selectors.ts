// ============================================================================
// DOM Selectors — centralized so they're easy to update when the site changes.
// Sourced from the working Python selectors in src/api/comix.py.
// ============================================================================

export const SELECTORS = {
  /** The embedded JSON blob on title pages */
  initialData: 'script#initial-data',

  /** Chapter list items on the title page */
  chapterList: {
    item: '.mchap-item',
    primary: '.mchap-row__primary',
    chapterLabel: '.mchap-row__ch',
    title: '.mchap-row__title',
    group: '.mchap-row__group',
    groupOfficial: '.mchap-row__group.is-official',
  },

  /** Reader page elements */
  reader: {
    page: '.rpage-page',
    pageByNumber: (n: number) => `.rpage-page[data-page="${n}"]`,
    canvas: 'canvas',
    image: 'img',
  },
} as const;
