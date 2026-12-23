import "server-only";
import { refresh } from "next/cache";

/**
 * Asks the browser to refresh the current admin page after a Server Action.
 * The same save functions are also called from API routes, where refresh() is not allowed.
 */
export function refreshClientRouter() {
  try {
    refresh();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("refresh can only be called from within a Server Action")) return;
    throw error;
  }
}
