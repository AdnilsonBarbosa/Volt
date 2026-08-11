import { useEffect, useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { LocationPicker } from "./LocationPicker";
import { ExportDialog } from "./ExportDialog";
import { useDialogStore } from "../../store/dialogStore";
import type {
  ConfirmRequest,
  MoveRequest,
  PromptRequest,
  SaveRequest,
  UnsavedRequest,
} from "../../store/dialogStore";
import { useLibraryStore } from "../../store/libraryStore";

/** Renders whichever dialog the store currently holds. */
export function DialogHost() {
  const current = useDialogStore((s) => s.current);
  if (!current) return null;

  switch (current.kind) {
    case "prompt":
      return <PromptDialog request={current} />;
    case "confirm":
      return <ConfirmDialog request={current} />;
    case "save":
      return <SaveDialog request={current} />;
    case "move":
      return <MoveDialog request={current} />;
    case "unsaved":
      return <UnsavedDialog request={current} />;
    case "export":
      return <ExportDialog request={current} />;
  }
}

function PromptDialog({ request }: { request: PromptRequest }) {
  const [value, setValue] = useState(request.initialValue);
  const valid = value.trim() !== "";

  const submit = () => {
    if (valid) request.resolve(value.trim());
  };

  return (
    <Modal
      title={request.title}
      onClose={() => request.resolve(null)}
      footer={
        <>
          <Button onClick={() => request.resolve(null)}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!valid}>
            {request.confirmLabel}
          </Button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">{request.label}</span>
        <input
          className="input field-control"
          value={value}
          placeholder={request.placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
          onFocus={(e) => e.currentTarget.select()}
        />
      </label>
    </Modal>
  );
}

function ConfirmDialog({ request }: { request: ConfirmRequest }) {
  return (
    <Modal
      title={request.title}
      onClose={() => request.resolve(false)}
      footer={
        <>
          <Button onClick={() => request.resolve(false)}>Cancel</Button>
          <Button
            variant={request.danger ? "danger" : "primary"}
            onClick={() => request.resolve(true)}
          >
            {request.confirmLabel}
          </Button>
        </>
      }
    >
      <p className="dialog-message">{request.message}</p>
      {request.detail && <p className="dialog-detail">{request.detail}</p>}
    </Modal>
  );
}

function SaveDialog({ request }: { request: SaveRequest }) {
  const collections = useLibraryStore((s) => s.tree.collections);
  const createCollection = useLibraryStore((s) => s.createCollection);

  const [name, setName] = useState(request.initialName);
  const [collectionId, setCollectionId] = useState(collections[0]?.id ?? "");
  const [folderId, setFolderId] = useState<string | null>(null);

  // A collection created from inside this dialog becomes the selection.
  useEffect(() => {
    if (!collectionId && collections[0]) setCollectionId(collections[0].id);
  }, [collections, collectionId]);

  const valid = name.trim() !== "" && collectionId !== "";

  const submit = () => {
    if (valid) request.resolve({ name: name.trim(), collectionId, folderId });
  };

  const addCollection = async () => {
    const created = await createCollection("New Collection");
    if (created) {
      setCollectionId(created.id);
      setFolderId(null);
    }
  };

  return (
    <Modal
      title={request.title}
      onClose={() => request.resolve(null)}
      footer={
        <>
          <Button onClick={() => request.resolve(null)}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!valid}>
            Save
          </Button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Name</span>
        <input
          className="input field-control"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
          onFocus={(e) => e.currentTarget.select()}
        />
      </label>

      {collections.length === 0 ? (
        <div className="dialog-inline-empty">
          <p>You have no collections yet.</p>
          <Button size="sm" variant="primary" onClick={addCollection}>
            Create Collection
          </Button>
        </div>
      ) : (
        <LocationPicker
          collectionId={collectionId}
          folderId={folderId}
          onChange={(next) => {
            setCollectionId(next.collectionId);
            setFolderId(next.folderId);
          }}
        />
      )}
    </Modal>
  );
}

function MoveDialog({ request }: { request: MoveRequest }) {
  const collections = useLibraryStore((s) => s.tree.collections);
  const [collectionId, setCollectionId] = useState(collections[0]?.id ?? "");
  const [folderId, setFolderId] = useState<string | null>(null);

  return (
    <Modal
      title={request.title}
      onClose={() => request.resolve(null)}
      footer={
        <>
          <Button onClick={() => request.resolve(null)}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => request.resolve({ collectionId, folderId })}
            disabled={collectionId === ""}
          >
            Move
          </Button>
        </>
      }
    >
      <LocationPicker
        collectionId={collectionId}
        folderId={folderId}
        excludeFolderId={request.excludeFolderId}
        onChange={(next) => {
          setCollectionId(next.collectionId);
          setFolderId(next.folderId);
        }}
      />
    </Modal>
  );
}

function UnsavedDialog({ request }: { request: UnsavedRequest }) {
  return (
    <Modal
      title="Unsaved changes"
      onClose={() => request.resolve("cancel")}
      footer={
        <>
          <Button onClick={() => request.resolve("cancel")}>Cancel</Button>
          <Button onClick={() => request.resolve("discard")}>Discard</Button>
          <Button variant="primary" onClick={() => request.resolve("save")}>
            Save
          </Button>
        </>
      }
    >
      <p className="dialog-message">
        “{request.name}” has changes that have not been saved.
      </p>
      <p className="dialog-detail">Closing the tab without saving will lose them.</p>
    </Modal>
  );
}
