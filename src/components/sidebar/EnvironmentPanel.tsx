import { useEffect, useState } from "react";
import { Globe, Plus, Check, Pencil, Trash2 } from "lucide-react";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { TruncatedName } from "../ui/TruncatedName";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { SECRET_MASK, useLibraryStore } from "../../store/libraryStore";
import { confirmAction, promptForName } from "../../store/dialogStore";
import { runtimeList, useRuntimeStore } from "../../store/runtimeStore";

/**
 * The environments list.
 *
 * Navigation. Clicking a row makes it the environment requests resolve
 * against; the pencil (or a double-click) opens the full editor in the main
 * area, where a table of names and values has room to be one.
 */
export function EnvironmentPanel() {
  const environments = useLibraryStore((s) => s.environments);
  const activeId = useLibraryStore((s) => s.activeEnvironmentId);
  const editingId = useLibraryStore((s) => s.editingEnvironmentId);
  const chooseEnvironment = useLibraryStore((s) => s.chooseEnvironment);
  const openEditor = useLibraryStore((s) => s.openEnvironmentEditor);
  const closeEditor = useLibraryStore((s) => s.closeEnvironmentEditor);
  const renameEnvironment = useLibraryStore((s) => s.renameEnvironment);
  const deleteEnvironment = useLibraryStore((s) => s.deleteEnvironment);
  const duplicateEnvironment = useLibraryStore((s) => s.duplicateEnvironment);
  const createEnvironment = useLibraryStore((s) => s.createEnvironment);
  const globals = useLibraryStore((s) => s.globals);
  const loadLayers = useLibraryStore((s) => s.loadVariableLayers);

  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  // The globals row exists whether or not anything has read it yet.
  useEffect(() => {
    if (globals === null) void loadLayers();
  }, [globals, loadLayers]);

  /** Opens the globals in the same editor an environment uses. */
  const openGlobals = async () => {
    if (!globals) await loadLayers();
    const id = useLibraryStore.getState().globals?.id;
    if (id) openEditor(id);
  };

  const addEnvironment = async () => {
    const name = await promptForName({
      title: "New Environment",
      initialValue: "Local",
      placeholder: "e.g. Development",
    });
    if (!name) return;
    const created = await createEnvironment(name);
    if (created) openEditor(created.id);
  };

  if (environments.length === 0) {
    // Captures do not need an environment, so they are still listed here.
    return (
      <div className="envpanel">
        <EmptyState
          icon={<Globe size={22} />}
          title="No environments yet"
          description="Create one to hold {{baseUrl}}, tokens and other values your requests share."
          action={
            <Button variant="primary" size="sm" onClick={() => void addEnvironment()}>
              Create Environment
            </Button>
          }
        />
        <CapturedVariables />
      </div>
    );
  }

  const environmentMenu = (id: string, name: string): MenuItem[] => [
    {
      id: "rename",
      label: "Rename",
      onClick: async () => {
        const next = await promptForName({
          title: "Rename Environment",
          initialValue: name,
          confirmLabel: "Rename",
        });
        if (next && next !== name) await renameEnvironment(id, next);
      },
    },
    { id: "edit", label: "Edit Variables", onClick: () => openEditor(id) },
    { id: "duplicate", label: "Duplicate", onClick: () => void duplicateEnvironment(id) },
    { id: "d1", label: "", divider: true, onClick: () => {} },
    {
      id: "delete",
      label: "Delete",
      danger: true,
      onClick: async () => {
        const confirmed = await confirmAction({
          title: "Delete Environment?",
          message: `“${name}” will be deleted.`,
          detail: "Its variables, including any stored secrets, will be removed.",
          confirmLabel: "Delete Environment",
        });
        if (confirmed) {
          await deleteEnvironment(id);
          // The editor cannot stay open on a row that no longer exists.
          if (editingId === id) closeEditor();
        }
      },
    },
  ];

  return (
    <div className="envpanel">
      <div className="env-list" role="region" aria-label="Environments">
        {/* Above the list and outside it, because globals are not something
            you select — they are always on, under whichever environment is.
            Putting them in the list would invite clicking them to activate. */}
        <button
          className={`env-globals ${editingId === globals?.id ? "env-globals-open" : ""}`}
          onClick={() => void openGlobals()}
          title="Variables available everywhere, whatever environment is selected"
        >
          <Globe size={12} />
          <span className="env-globals-name">Globals</span>
          <span className="env-globals-count">
            {globals ? globals.variables.filter((v) => v.enabled).length : ""}
          </span>
        </button>

        {environments.map((environment) => {
          const isActive = environment.id === activeId;
          return (
            // Clicking the row activates the environment — the thing a user
            // wants nine times out of ten. Editing is an explicit choice, so
            // it never takes the main area out from under a request in flight.
            <div
              key={environment.id}
              className={`env-item ${environment.id === editingId ? "env-item-editing" : ""}`}
              onClick={() => void chooseEnvironment(isActive ? null : environment.id)}
              onDoubleClick={() => openEditor(environment.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: environmentMenu(environment.id, environment.name),
                });
              }}
              title={environment.name}
            >
              <span
                className={`env-activate ${isActive ? "env-activate-on" : ""}`}
                aria-hidden
              >
                {isActive ? <Check size={12} /> : <span className="env-dot" />}
              </span>

              {/* The tail survives the ellipsis, so `(2)` and `Copy` stay
                  visible and two similar environments never look identical. */}
              <TruncatedName name={environment.name} className="env-name" />
              <span className="env-count">{environment.variables.length}</span>

              <button
                className="env-edit"
                title={`Edit ${environment.name}`}
                aria-label={`Edit ${environment.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  openEditor(environment.id);
                }}
              >
                <Pencil size={11} />
              </button>
            </div>
          );
        })}

        <button className="env-add" onClick={() => void addEnvironment()}>
          <Plus size={13} />
          New Environment
        </button>
      </div>


      <CapturedVariables />

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}

/**
 * Values captured from responses.
 *
 * Shown here because this is where a user looks for "what is `{{token}}` right
 * now". They are not editable: they come from a response, and running that
 * request again replaces them.
 */
function CapturedVariables() {
  const variables = useRuntimeStore((s) => s.variables);
  const remove = useRuntimeStore((s) => s.remove);
  const clear = useRuntimeStore((s) => s.clear);

  const rows = runtimeList(variables);
  if (rows.length === 0) return null;

  return (
    <div className="env-captured">
      <div className="env-captured-head">
        <span className="env-captured-title">Captured this session</span>
        <button className="env-captured-clear" onClick={clear}>
          Clear all
        </button>
      </div>

      <ul className="env-captured-list">
        {rows.map((variable) => (
          <li className="env-captured-row" key={variable.name}>
            <span className="env-captured-name">{variable.name}</span>
            <span className="env-captured-value">
              {variable.secret ? SECRET_MASK : variable.value || "(empty)"}
            </span>
            <button
              className="kv-action kv-action-danger"
              title={`Forget ${variable.name}`}
              aria-label={`Forget ${variable.name}`}
              onClick={() => remove(variable.name)}
            >
              <Trash2 size={12} />
            </button>
          </li>
        ))}
      </ul>

      <p className="env-footnote">
        These last until Volt closes and are never written to disk.
      </p>
    </div>
  );
}
