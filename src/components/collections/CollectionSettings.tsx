import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "../ui/Button";
import { AuthTab } from "../request/AuthTab";
import { EnvironmentEditor } from "../environments/EnvironmentEditor";
import { useLibraryStore, type CollectionSection } from "../../store/libraryStore";
import { getCollectionAuth } from "../../core/storage";
import { emptyAuth, type AuthConfig } from "../../core/types";

/**
 * A collection's shared authorization, in the main area.
 *
 * The credential a whole collection uses belongs on the collection, not copied
 * into forty requests. Requests set to *Inherit from collection* take whatever
 * is set here, which is the arrangement people arrive from Postman expecting.
 *
 * The stored credential is fetched separately from the tree: the tree carries
 * the shape of the auth with the value blanked, and only this editor asks for
 * the real one — masked on screen, and only so it can be edited.
 */
/**
 * A collection's own variables, edited with the same table an environment uses.
 *
 * The row is created on first read, so there is nothing to set up — the layer
 * exists because the collection does.
 */
function CollectionVariables({ collectionId }: { collectionId: string }) {
  const layers = useLibraryStore((s) => s.collectionVariables);
  const load = useLibraryStore((s) => s.loadVariableLayers);
  const layer = layers[collectionId];

  useEffect(() => {
    if (!layer) void load(collectionId);
  }, [collectionId, layer, load]);

  if (!layer) return <p className="collset-loading">Loading…</p>;
  return <EnvironmentEditor environmentId={layer.id} embedded />;
}

const SECTIONS: { id: CollectionSection; label: string }[] = [
  { id: "auth", label: "Authorization" },
  { id: "variables", label: "Variables" },
  { id: "git", label: "Folder & Git" },
];

export function CollectionSettings({ collectionId }: { collectionId: string }) {
  const collections = useLibraryStore((s) => s.tree.collections);
  const saveAuth = useLibraryStore((s) => s.saveCollectionAuth);
  const close = useLibraryStore((s) => s.closeCollectionSettings);
  const requested = useLibraryStore((s) => s.collectionSection);
  const openGit = useLibraryStore((s) => s.openGit);
  const saveToFolder = useLibraryStore((s) => s.exportCollectionToFolder);

  // Follows what the menu asked for, and stays wherever the user moves it.
  const [section, setSection] = useState<CollectionSection>(requested);
  useEffect(() => setSection(requested), [requested, collectionId]);

  const collection = collections.find((c) => c.id === collectionId) ?? null;

  const [auth, setAuth] = useState<AuthConfig>(emptyAuth());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  // The vault read is asynchronous, so the form starts empty and fills in. A
  // stale response must not overwrite a newer collection's values.
  useEffect(() => {
    let current = true;
    setLoading(true);
    setDirty(false);
    setFailed(false);

    getCollectionAuth(collectionId)
      .then((loaded) => {
        if (!current) return;
        setAuth(loaded);
      })
      .catch(() => {
        if (!current) return;
        // An empty form that saves would replace a credential nobody could
        // read — say so instead, and keep the form out of the way.
        setAuth(emptyAuth());
        setFailed(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });

    return () => {
      current = false;
    };
  }, [collectionId]);

  if (!collection) {
    return (
      <div className="collset">
        <p className="enveditor-gone">That collection is no longer available.</p>
      </div>
    );
  }

  const save = async () => {
    setBusy(true);
    try {
      if (await saveAuth(collection.id, auth)) setDirty(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="collset">
      <div className="enveditor-head">
        <div className="enveditor-title">
          <span className="meta-label">Collection</span>
          <h2 className="enveditor-name">{collection.name}</h2>
        </div>

        <div className="enveditor-actions">
          <Button size="sm" variant="primary" disabled={!dirty || busy} onClick={() => void save()}>
            Save
          </Button>
          <button
            className="enveditor-close"
            onClick={close}
            title="Close"
            aria-label="Close collection settings"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Two panes rather than one long scroll: git under a heading below the
          authorization form was where it went unnoticed. */}
      <div className="collset-tabs" role="tablist">
        {SECTIONS.map((option) => (
          <button
            key={option.id}
            role="tab"
            aria-selected={section === option.id}
            className={`collset-tab ${section === option.id ? "collset-tab-active" : ""}`}
            onClick={() => setSection(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>

      <div className="collset-body" hidden={section !== "auth"}>
        <h3 className="collset-section">Authorization</h3>
        <p className="collset-note">
          Every request in this collection whose Authorization is set to{" "}
          <em>Inherit from collection</em> sends this. Enter the token once here instead of on each
          request.
        </p>

        {loading ? (
          <p className="collset-loading">Loading…</p>
        ) : failed ? (
          <p className="collset-failed">
            This collection&rsquo;s authorization could not be read from the system credential
            store. Nothing has been changed. Close this and try again; if it keeps happening, check
            the log file.
          </p>
        ) : (
          <AuthTab
            auth={auth}
            onChange={(next) => {
              setAuth(next);
              setDirty(true);
            }}
          />
        )}
      </div>

      <div className="collset-body" hidden={section !== "variables"}>
        <h3 className="collset-section">Variables</h3>
        <p className="collset-note">
          On for every request in this collection, whichever environment is selected. This is where
          a collection&rsquo;s own <code className="git-command">baseUrl</code> belongs — put it here
          and two collections can use one shared environment without ever switching between them. An
          environment&rsquo;s variable of the same name wins over these; these win over the globals.
        </p>
        <CollectionVariables collectionId={collection.id} />
      </div>

      <div className="collset-body" hidden={section !== "git"}>
        <h3 className="collset-section">Folder</h3>
        <p className="collset-note">
          This collection is written to{" "}
          {collection.folderPath ? (
            <code className="git-command">{collection.folderPath}</code>
          ) : (
            "the collections folder, the first time it is saved"
          )}
          .
        </p>
        <div className="git-actions">
          <Button size="sm" onClick={() => void saveToFolder(collection.id)}>
            Save to folder
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void saveToFolder(collection.id, true)}>
            Save to another folder…
          </Button>
        </div>

        <h3 className="collset-section">Git</h3>
        <p className="collset-note">
          Git works on the whole collections folder, not on this collection alone — one repository
          holds all of them, so a team has one remote and one clone rather than one each.
        </p>
        <div className="git-actions">
          <Button size="sm" variant="primary" onClick={openGit}>
            Open Git
          </Button>
        </div>
      </div>
    </div>
  );
}
