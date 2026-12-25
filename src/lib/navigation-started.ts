/** Window event: a navigation inside the app starts. */
export const NAVIGATION_STARTED = "tracker:navigation-started";

/** The event's `detail`. `traverse` is the browser's Back or Forward. */
export type NavigationStarted = {
  url: string;
  type: "push" | "replace" | "traverse";
};
