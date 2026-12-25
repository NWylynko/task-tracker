import {
  NAVIGATION_STARTED,
  type NavigationStarted,
} from "@/lib/navigation-started";

/** Next.js calls this when a navigation starts, before it shows the page. */
export function onRouterTransitionStart(
  url: string,
  type: NavigationStarted["type"],
) {
  window.dispatchEvent(
    new CustomEvent<NavigationStarted>(NAVIGATION_STARTED, {
      detail: { url, type },
    }),
  );
}
