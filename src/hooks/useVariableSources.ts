import { useMemo } from "react";
import { useLibraryStore } from "../store/libraryStore";
import { useRuntimeStore } from "../store/runtimeStore";
import type { LookupSources } from "../core/variables/scan";

/**
 * Everything needed to say what a `{{variable}}` currently resolves to.
 *
 * One hook so every highlighted field agrees, and so a change to the active
 * environment repaints them all at once.
 */
export function useVariableSources(): LookupSources {
  const environments = useLibraryStore((s) => s.environments);
  const activeId = useLibraryStore((s) => s.activeEnvironmentId);
  const captured = useRuntimeStore((s) => s.variables);

  const environment = useMemo(
    () => environments.find((e) => e.id === activeId) ?? null,
    [environments, activeId],
  );

  return useMemo(() => {
    const runtime: Record<string, { value: string; secret: boolean }> = {};
    for (const [name, variable] of Object.entries(captured)) {
      runtime[name] = { value: variable.value, secret: variable.secret };
    }
    return { environment, captured: runtime };
  }, [environment, captured]);
}
