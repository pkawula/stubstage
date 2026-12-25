/** What an import or a recording made, for the box that says so. */
export interface Done {
  text: string;
  /** A second line (the API file the mocks are checked against). */
  more?: string;
  /** The mocks it added or replaced. Empty: it made none. */
  ids: readonly string[];
}
