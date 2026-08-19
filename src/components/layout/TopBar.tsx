import { useRef, useState } from "react";
import { Plus, Search, Import, Settings, Zap, MoreHorizontal, Globe } from "lucide-react";
import { useAppStore } from "../../store/appStore";
import { useLibraryStore } from "../../store/libraryStore";
import { IconButton } from "../ui/IconButton";
import { Button } from "../ui/Button";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { Dropdown } from "../ui/Dropdown";
import { confirmAction, promptForName } from "../../store/dialogStore";

interface TopBarProps {
  onOpenSearch: () => void;
  onOpenImport: () => void;
  onOpenSettings: () => void;
}

export function TopBar({ onOpenSearch, onOpenImport, onOpenSettings }: TopBarProps) {
  const newTab = useAppStore((s) => s.newTab);
  const workspaces = useLibraryStore((s) => s.workspaces);
  const activeWorkspaceId = useLibraryStore((s) => s.activeWorkspaceId);
  const selectWorkspace = useLibraryStore((s) => s.selectWorkspace);
  const createWorkspace = useLibraryStore((s) => s.createWorkspace);
  const renameWorkspace = useLibraryStore((s) => s.renameWorkspace);
  const deleteWorkspace = useLibraryStore((s) => s.deleteWorkspace);
  const environments = useLibraryStore((s) => s.environments);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);
  const chooseEnvironment = useLibraryStore((s) => s.chooseEnvironment);

  const tabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const collections = useLibraryStore((s) => s.tree.collections);

  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const active = workspaces.find((w) => w.id === activeWorkspaceId);

  // Which collection a choice here would be remembered against — the same one
  // `chooseEnvironment` writes to, read the same way.
  const openCollectionId = tabs.find((t) => t.id === activeTabId)?.saved?.collectionId;
  const openCollectionName = collections.find((c) => c.id === openCollectionId)?.name ?? null;

  const openMenu = () => {
    const rect = menuButtonRef.current?.getBoundingClientRect();
    if (rect) setMenu({ x: rect.left, y: rect.bottom + 4 });
  };

  const items: MenuItem[] = [
    {
      id: "new",
      label: "New Workspace…",
      onClick: async () => {
        const name = await promptForName({
          title: "New Workspace",
          initialValue: "New Workspace",
        });
        if (name) await createWorkspace(name);
      },
    },
    {
      id: "rename",
      label: "Rename Workspace…",
      disabled: !active,
      onClick: async () => {
        if (!active) return;
        const name = await promptForName({
          title: "Rename Workspace",
          initialValue: active.name,
          confirmLabel: "Rename",
        });
        if (name && name !== active.name) await renameWorkspace(active.id, name);
      },
    },
    { id: "d1", label: "", divider: true, onClick: () => {} },
    {
      id: "delete",
      label: "Delete Workspace",
      danger: true,
      // The last workspace has nowhere to fall back to.
      disabled: !active || workspaces.length < 2,
      onClick: async () => {
        if (!active) return;
        const confirmed = await confirmAction({
          title: "Delete Workspace?",
          message: `“${active.name}” will be deleted.`,
          detail: "All collections, folders, requests and history inside it will be deleted.",
          confirmLabel: "Delete Workspace",
        });
        if (confirmed) await deleteWorkspace(active.id);
      },
    },
  ];

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="topbar-left">
        <div className="brand">
          <div className="brand-icon">
            <Zap size={13} strokeWidth={2.5} />
          </div>
          <span className="brand-name">Fogo</span>
        </div>

        <div className="workspace-picker">
          <span className="workspace-dot" />
          {/* Styled for the same reason as the environment picker beside it:
              one native popup next to one drawn list looks like a mistake. */}
          <Dropdown
            className="workspace-select"
            label="Workspace"
            value={activeWorkspaceId ?? ""}
            onChange={(id) => id && void selectWorkspace(id)}
            disabled={workspaces.length === 0}
            options={
              workspaces.length === 0
                ? [{ value: "", label: "Loading…" }]
                : workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))
            }
          />
          <button
            className="workspace-menu"
            ref={menuButtonRef}
            onClick={openMenu}
            title="Manage workspaces"
            aria-label="Manage workspaces"
          >
            <MoreHorizontal size={14} />
          </button>
        </div>

        {/* Beside the workspace, not across the bar from it: both answer
            "what am I working in", and a button between them made them look
            like unrelated controls. */}
        <div className={`env-picker ${activeEnvironmentId ? "env-picker-on" : ""}`}>
          <Dropdown
            className="env-select"
            label="Active environment"
            value={activeEnvironmentId ?? ""}
            onChange={(id) => void chooseEnvironment(id || null)}
            icon={<Globe size={13} aria-hidden />}
            title={
              activeEnvironmentId
                ? "Variables resolve against this environment."
                : "No environment — {{variables}} will not resolve"
            }
            options={[
              { value: "", label: "No environment" },
              ...environments.map((environment) => ({
                value: environment.id,
                label: environment.name,
                hint: environment.variables.length ? String(environment.variables.length) : "",
              })),
            ]}
            // Choosing here writes the environment onto the open request's
            // collection, which is not something a picker usually does. Saying
            // so is the difference between a rule and a surprise.
            footer={
              openCollectionName
                ? `Remembered for ${openCollectionName}. Its requests will open with this.`
                : "Open a saved request to remember this for its collection."
            }
          />
        </div>
      </div>

      {/* Everything that *does* something, together on one side. New Request
          used to sit in the middle, between the two context pickers. */}
      <div className="topbar-right">
        <button className="search-trigger" onClick={onOpenSearch}>
          <Search size={13} />
          <span>Search</span>
          <kbd>Ctrl K</kbd>
        </button>
        <button className="import-trigger" onClick={onOpenImport} title="Smart Import">
          <Import size={13} />
          <span>Import</span>
        </button>
        <span className="topbar-sep" aria-hidden />
        <Button variant="primary" size="sm" onClick={() => newTab()}>
          <Plus size={13} />
          New Request
        </Button>
        <IconButton label="Settings" onClick={onOpenSettings}>
          <Settings size={14} />
        </IconButton>
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </header>
  );
}
