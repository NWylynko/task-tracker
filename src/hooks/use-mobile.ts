import * as React from "react";

const MOBILE_BREAKPOINT = 768;
const QUERY = `(max-width: ${String(MOBILE_BREAKPOINT - 1)}px)`;

/** The answer right now, for event handlers. */
export const isMobileNow = () => window.matchMedia(QUERY).matches;

/**
 * Whether the window is as narrow as a phone's; false until known.
 *
 * The sidebar holds this above every page, so it is set in a transition: an
 * urgent update there (as from useSyncExternalStore) makes React throw away
 * the parts of the page still streaming in and render them again, so for a
 * moment they were on the page twice.
 */
export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState(false);
  React.useEffect(() => {
    const mql = window.matchMedia(QUERY);
    const update = () => {
      React.startTransition(() => {
        setIsMobile(mql.matches);
      });
    };
    update();
    mql.addEventListener("change", update);
    return () => {
      mql.removeEventListener("change", update);
    };
  }, []);
  return isMobile;
}
