import { useRef, useState } from "react";
import { Plus, Search, Import, Settings, Zap, MoreHorizontal, Globe } from "lucide-react";
import { useAppStore } from "../../store/appStore";
import { useLibraryStore } from "../../store/libraryStore";
import { IconButton } from "../ui/IconButton";
import { Button } from "../ui/Button";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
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
  const selectEnvironment = useLibraryStore((s) => s.selectEnvironment);

  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const active = workspaces.find((w) => w.id === activeWorkspaceId);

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
          <span className="brand-name">Volt</span>
        </div>

        <div className="workspace-picker">
          <span className="workspace-dot" />
          <select
            className="workspace-select"
            value={activeWorkspaceId ?? ""}
            onChange={(e) => void selectWorkspace(e.target.value)}
            aria-label="Workspace"
            disabled={workspaces.length === 0}
          >
            {workspaces.length === 0 && <option value="">Loading…</option>}
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </select>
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
      </div>

      <div className="topbar-center">
        <Button variant="default" size="sm" onClick={() => newTab()}>
          <Plus size={13} />
          New Request
        </Button>

        <div className={`env-picker ${activeEnvironmentId ? "env-picker-on" : ""}`}>
          <Globe size={13} />
          <select
            className="env-select"
            value={activeEnvironmentId ?? ""}
            onChange={(e) => selectEnvironment(e.target.value || null)}
            aria-label="Active environment"
            title={
              activeEnvironmentId
                ? "Variables resolve against this environment"
                : "No environment — {{variables}} will not resolve"
            }
          >
            <option value="">No environment</option>
            {environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
          </select>
        </div>
      </div>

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
        <IconButton label="Settings" onClick={onOpenSettings}>
          <Settings size={14} />
        </IconButton>
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </header>
  );
}
