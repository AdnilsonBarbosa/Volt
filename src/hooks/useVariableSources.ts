import { useEffect, useMemo } from "react";
import { useLibraryStore } from "../store/libraryStore";
import { useActiveTab } from "../store/appStore";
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
  const globals = useLibraryStore((s) => s.globals);
  const collectionLayers = useLibraryStore((s) => s.collectionVariables);
  const loadLayers = useLibraryStore((s) => s.loadVariableLayers);
  const captured = useRuntimeStore((s) => s.variables);

  // The open request's collection, so its own variables are in scope.
  const collectionId = useActiveTab()?.saved?.collectionId ?? null;

  const environment = useMemo(
    () => environments.find((e) => e.id === activeId) ?? null,
    [environments, activeId],
  );

  const collection = collectionId ? (collectionLayers[collectionId] ?? null) : null;

  // Loaded on demand: a workspace with fifty collections should not read
  // fifty layers to open one request.
  //
  // Watches the one layer it needs rather than the whole map. Watching the map
  // means another collection's layer arriving re-runs this — and if a read
  // ever comes back empty, re-running is all it would ever do.
  useEffect(() => {
    if (globals === null || (collectionId && collection === null)) {
      void loadLayers(collectionId);
    }
  }, [globals, collectionId, collection, loadLayers]);

  return useMemo(() => {
    const runtime: Record<string, { value: string; secret: boolean }> = {};
    for (const [name, variable] of Object.entries(captured)) {
      runtime[name] = { value: variable.value, secret: variable.secret };
    }
    return { globals, collection, environment, captured: runtime };
  }, [globals, collection, environment, captured]);
}
