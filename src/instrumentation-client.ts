import { NAVIGATION_STARTED } from "@/lib/navigation-started";

/** Next.js calls this when a navigation starts, before the address changes. */
export function onRouterTransitionStart(url: string) {
  window.dispatchEvent(new CustomEvent(NAVIGATION_STARTED, { detail: url }));
}
