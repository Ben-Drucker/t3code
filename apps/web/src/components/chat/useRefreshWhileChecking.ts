import { useEffect } from "react";

/** Asks again while MCP servers are still starting, so their tools appear on their own. */
export function useRefreshWhileChecking(
  data: { readonly checking?: ReadonlyArray<string> } | null | undefined,
  refresh: () => void,
) {
  // An unchanged answer can keep the same object, so this repeats until the list is empty.
  const checking = (data?.checking?.length ?? 0) > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server until probes finish
  useEffect(() => {
    if (!checking) return;
    const timer = setInterval(refresh, 500);
    return () => clearInterval(timer);
  }, [checking, refresh]);
}
