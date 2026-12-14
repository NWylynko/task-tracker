"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import type { ActionResult } from "./action-result";
import { actionFinished, actionStarted } from "./local-actions";

/**
 * Runs a Server Action in a transition and reports refusals as toasts.
 * Returns the value on success, undefined on failure.
 */
export function useAction() {
  const [pending, startTransition] = useTransition();
  function run<T>(
    action: () => Promise<ActionResult<T>>,
    options: { success?: string | ((value: T) => string) } = {},
  ): Promise<T | undefined> {
    return new Promise((resolve) => {
      startTransition(async () => {
        actionStarted();
        try {
          const result = await action();
          if (result.ok) {
            const message =
              typeof options.success === "function"
                ? options.success(result.value)
                : options.success;
            if (message) toast.success(message);
            resolve(result.value);
          } else {
            toast.error(result.error);
            resolve(undefined);
          }
        } catch {
          toast.error(
            "Couldn't reach the server. Check your connection and try again.",
          );
          resolve(undefined);
        } finally {
          actionFinished();
        }
      });
    });
  }
  return { pending, run };
}
