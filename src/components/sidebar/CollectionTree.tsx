import { useState } from "react";
import {
  ChevronRight,
  ChevronDown,
  Folder as FolderIcon,
  FolderGit2,
  FolderOpen,
  Layers,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { TruncatedName } from "../ui/TruncatedName";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { useCollectionTree, useLibraryStore } from "../../store/libraryStore";
import type { CollectionNode, FolderNode, RequestNode, TreeNode } from "../../core/tree";
import * as actions from "../../store/treeActions";
import { useRunnerStore } from "../../store/runnerStore";
import { openExport } from "../../store/dialogStore";

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

export function CollectionTree() {
  const nodes = useCollectionTree();
  const query = useLibraryStore((s) => s.treeQuery);
  const setQuery = useLibraryStore((s) => s.setTreeQuery);
  const hasCollections = useLibraryStore((s) => s.tree.collections.length > 0);
  const openGit = useLibraryStore((s) => s.openGit);
  const [menu, setMenu] = useState<MenuState | null>(null);

  const openMenu = (event: React.MouseEvent, items: MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  if (!hasCollections) {
    return (
      <EmptyState
        icon={<Layers size={22} />}
        title="No collections yet"
        description="Create your first collection to start organizing requests."
        action={
          <Button variant="primary" size="sm" onClick={() => void actions.newCollection()}>
            Create Collection
          </Button>
        }
      />
    );
  }

  return (
    <div className="tree">
      <div className="tree-toolbar">
        <div className="tree-search">
          <Search size={12} />
          <input
            className="tree-search-input"
            value={query}
            placeholder="Filter"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {/* One repository for every collection, so this belongs beside the
            list rather than inside any one of them. */}
        <button
          className="tree-add"
          title="Git — commit and push the collections folder"
          aria-label="Open the git screen"
          onClick={openGit}
        >
          <FolderGit2 size={14} />
        </button>
        <button
          className="tree-add"
          title="Open a collection folder…"
          aria-label="Open a collection folder"
          onClick={() => void actions.importCollectionFromFolder()}
        >
          <FolderOpen size={14} />
        </button>
        <button
          className="tree-add"
          title="New collection"
          onClick={() => void actions.newCollection()}
        >
          <Plus size={14} />
        </button>
      </div>

      <div className="tree-body">
        {nodes.length === 0 ? (
          <div className="tree-no-match">No collections match “{query}”.</div>
        ) : (
          nodes.map((node) => (
            <TreeRow key={node.id} node={node} depth={0} onMenu={openMenu} />
          ))
        )}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}

interface RowProps {
  node: TreeNode;
  depth: number;
  onMenu: (event: React.MouseEvent, items: MenuItem[]) => void;
}

function TreeRow({ node, depth, onMenu }: RowProps) {
  if (node.kind === "request") return <RequestRow node={node} depth={depth} onMenu={onMenu} />;
  return <ContainerRow node={node} depth={depth} onMenu={onMenu} />;
}

function ContainerRow({
  node,
  depth,
  onMenu,
}: {
  node: CollectionNode | FolderNode;
  depth: number;
  onMenu: RowProps["onMenu"];
}) {
  const expanded = useLibraryStore((s) => s.expanded[node.id] ?? false);
  const toggle = useLibraryStore((s) => s.toggleExpanded);
  const selected = useLibraryStore((s) => s.selectedNodeId === node.id);
  const select = useLibraryStore((s) => s.selectNode);
  const openSettings = useLibraryStore((s) => s.openCollectionSettings);
  const startRun = useRunnerStore((s) => s.start);
  // Opens the panel without running, so a data file and iterations can be set
  // first. Running straight away and offering the options afterwards would
  // mean every data-driven run starts with a wasted pass.
  const prepareRun = useRunnerStore((s) => s.prepare);

  const isCollection = node.kind === "collection";
  const collectionId = isCollection ? node.id : node.collectionId;
  const parentFolderId = isCollection ? null : node.id;

  const items: MenuItem[] = isCollection
    ? [
        {
          id: "run",
          label: "Run collection",
          onClick: () => void startRun({ kind: "collection", id: node.id }),
        },
        {
          id: "run-options",
          label: "Run with data…",
          onClick: () => prepareRun({ kind: "collection", id: node.id }),
        },
        {
          id: "settings",
          label: "Collection settings…",
          onClick: () => openSettings(node.id, "auth"),
        },
        {
          // Its own entry for the same reason git has one. This is where a
          // collection's `baseUrl` belongs, and someone looking for it is
          // looking for the word "variables" — not for a settings screen.
          id: "variables",
          label: "Variables…",
          onClick: () => openSettings(node.id, "variables"),
        },
        {
          // Its own entry: git under a menu item called "Authorization…" was
          // unfindable, which is exactly how it was reported.
          id: "git",
          label: "Folder & Git…",
          onClick: () => openSettings(node.id, "git"),
        },
        {
          // No ellipsis: it no longer asks anything. The collection goes to
          // the folder it already has, or to one under the collections root.
          id: "to-folder",
          label: "Save to folder",
          onClick: () => void actions.exportCollectionToFolder(node.id),
        },
        {
          id: "to-other-folder",
          label: "Save to another folder…",
          onClick: () => void actions.exportCollectionToFolder(node.id, true),
        },
        { id: "export", label: "Export…", onClick: () => void openExport(node.id) },
        { id: "d0", label: "", divider: true, onClick: () => {} },
        {
          id: "new-request",
          label: "New Request",
          onClick: () => void actions.newRequest(collectionId, null),
        },
        {
          id: "new-folder",
          label: "New Folder",
          onClick: () => void actions.newFolder(collectionId, null),
        },
        { id: "d1", label: "", divider: true, onClick: () => {} },
        {
          id: "rename",
          label: "Rename",
          onClick: () => void actions.renameCollection(node.id, node.name),
        },
        {
          id: "duplicate",
          label: "Duplicate",
          onClick: () => void actions.duplicateCollection(node.id),
        },
        { id: "up", label: "Move Up", onClick: () => void actions.moveUp(node.id, "collection") },
        {
          id: "down",
          label: "Move Down",
          onClick: () => void actions.moveDown(node.id, "collection"),
        },
        { id: "d2", label: "", divider: true, onClick: () => {} },
        {
          id: "delete",
          label: "Delete",
          danger: true,
          onClick: () => void actions.deleteCollection(node.id, node.name),
        },
      ]
    : [
        {
          id: "run",
          label: "Run folder",
          onClick: () => void startRun({ kind: "folder", id: node.id }),
        },
        {
          id: "run-options",
          label: "Run with data…",
          onClick: () => prepareRun({ kind: "folder", id: node.id }),
        },
        { id: "d0", label: "", divider: true, onClick: () => {} },
        {
          id: "new-request",
          label: "New Request",
          onClick: () => void actions.newRequest(collectionId, parentFolderId),
        },
        {
          id: "new-folder",
          label: "New Folder",
          onClick: () => void actions.newFolder(collectionId, parentFolderId),
        },
        { id: "d1", label: "", divider: true, onClick: () => {} },
        {
          id: "rename",
          label: "Rename",
          onClick: () => void actions.renameFolder(node.id, node.name),
        },
        { id: "move", label: "Move…", onClick: () => void actions.moveFolder(node.id) },
        {
          id: "duplicate",
          label: "Duplicate",
          onClick: () => void actions.duplicateFolder(node.id),
        },
        { id: "up", label: "Move Up", onClick: () => void actions.moveUp(node.id, "folder") },
        { id: "down", label: "Move Down", onClick: () => void actions.moveDown(node.id, "folder") },
        { id: "d2", label: "", divider: true, onClick: () => {} },
        {
          id: "delete",
          label: "Delete",
          danger: true,
          onClick: () => void actions.deleteFolder(node.id, node.name),
        },
      ];

  return (
    <>
      <div
        className={`tree-row ${selected ? "tree-row-selected" : ""}`}
        style={{ paddingLeft: depth * 14 + 8 }}
        onClick={() => {
          select(node.id);
          toggle(node.id);
        }}
        onContextMenu={(e) => {
          select(node.id);
          onMenu(e, items);
        }}
        role="treeitem"
        aria-expanded={expanded}
        title={node.name}
      >
        <span className="tree-chevron">
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
        <span className={`tree-icon ${isCollection ? "tree-icon-collection" : ""}`}>
          {isCollection ? (
            <Layers size={13} />
          ) : expanded ? (
            <FolderOpen size={13} />
          ) : (
            <FolderIcon size={13} />
          )}
        </span>
        <TruncatedName name={node.name} className="tree-name" />

        {/* Right-click is where the rest of a collection's actions live, but
            the shared token is the one people go looking for and do not think
            to right-click for. */}
        {isCollection && (
          <button
            className="tree-row-action"
            title="Collection authorization"
            aria-label={`Settings for ${node.name}`}
            onClick={(e) => {
              e.stopPropagation();
              openSettings(node.id);
            }}
          >
            <Settings size={12} />
          </button>
        )}
      </div>

      {expanded &&
        (node.children.length === 0 ? (
          <div className="tree-empty-branch" style={{ paddingLeft: (depth + 1) * 14 + 22 }}>
            Empty —{" "}
            <button
              className="tree-inline-action"
              onClick={() => void actions.newRequest(collectionId, parentFolderId)}
            >
              New Request
            </button>{" "}
            ·{" "}
            <button
              className="tree-inline-action"
              onClick={() => void actions.newFolder(collectionId, parentFolderId)}
            >
              New Folder
            </button>
          </div>
        ) : (
          node.children.map((child) => (
            <TreeRow key={child.id} node={child} depth={depth + 1} onMenu={onMenu} />
          ))
        ))}
    </>
  );
}

function RequestRow({
  node,
  depth,
  onMenu,
}: {
  node: RequestNode;
  depth: number;
  onMenu: RowProps["onMenu"];
}) {
  const selected = useLibraryStore((s) => s.selectedNodeId === node.id);
  const select = useLibraryStore((s) => s.selectNode);
  const openRequest = useLibraryStore((s) => s.openRequest);

  const items: MenuItem[] = [
    { id: "open", label: "Open", onClick: () => void openRequest(node.id) },
    { id: "d1", label: "", divider: true, onClick: () => {} },
    {
      id: "rename",
      label: "Rename",
      onClick: () => void actions.renameRequest(node.id, node.name),
    },
    {
      id: "duplicate",
      label: "Duplicate",
      onClick: () => void actions.duplicateRequest(node.id),
    },
    { id: "move", label: "Move…", onClick: () => void actions.moveRequest(node.id) },
    { id: "up", label: "Move Up", onClick: () => void actions.moveUp(node.id, "request") },
    { id: "down", label: "Move Down", onClick: () => void actions.moveDown(node.id, "request") },
    { id: "d2", label: "", divider: true, onClick: () => {} },
    {
      id: "delete",
      label: "Delete",
      danger: true,
      onClick: () => void actions.deleteRequest(node.id, node.name),
    },
  ];

  return (
    <div
      className={`tree-row tree-row-request ${selected ? "tree-row-selected" : ""}`}
      style={{ paddingLeft: depth * 14 + 8 }}
      onClick={() => select(node.id)}
      onDoubleClick={() => void openRequest(node.id)}
      onContextMenu={(e) => {
        select(node.id);
        onMenu(e, items);
      }}
      role="treeitem"
      title={node.url || node.name}
    >
      <span className="tree-chevron" />
      {/* Method first: it is what the eye scans a list of endpoints for. */}
      <span className={`tree-method method-${node.method.toLowerCase()}`}>{node.method}</span>
      <TruncatedName name={node.name} className="tree-name" />
    </div>
  );
}
