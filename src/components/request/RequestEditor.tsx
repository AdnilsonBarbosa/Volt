import { useEffect, useState } from "react";
import { Code2 } from "lucide-react";
import { Tabs } from "../ui/Tabs";
import { UrlBar } from "./UrlBar";
import { KeyValueTable } from "./KeyValueTable";
import { BodyTab } from "./BodyTab";
import { AuthTab } from "./AuthTab";
import { TestsTab } from "./TestsTab";
import { ExtractTab } from "./ExtractTab";
import { VariablePreview } from "./VariablePreview";
import { CodePanel } from "./CodePanel";
import { useAppStore, useActiveTab } from "../../store/appStore";
import { useLibraryStore } from "../../store/libraryStore";
import { useRequestRunner } from "../../hooks/useRequestRunner";
import { SEND_EVENT } from "../../core/events";
import { emptyTests } from "../../core/tests/types";
import { emptyAuth } from "../../core/types";

const HEADER_AUTOCOMPLETE = [
  "Content-Type",
  "Accept",
  "Authorization",
  "User-Agent",
  "Cache-Control",
  "Origin",
  "Referer",
  "Accept-Encoding",
  "Connection",
  "Cookie",
  "Host",
  "X-Requested-With",
];

/**
 * The two halves of a request, separated by a rule.
 *
 * The first four describe what goes out; the last two act on what comes back.
 * Six tabs in an undivided row gave no hint that `Extract` and `Tests` are
 * about the response at all.
 */
const CONFIG_TABS = [
  { id: "params", label: "Params" },
  { id: "authorization", label: "Authorization" },
  { id: "headers", label: "Headers" },
  { id: "body", label: "Body" },
  { id: "extract", label: "Extract", startsGroup: true },
  { id: "tests", label: "Tests" },
];

export function RequestEditor() {
  const activeTab = useActiveTab();
  const updateRequest = useAppStore((s) => s.updateRequest);
  const updateParams = useAppStore((s) => s.updateParams);
  const updateTabField = useAppStore((s) => s.updateTabField);
  const { send, cancel } = useRequestRunner();
  const collections = useLibraryStore((s) => s.tree.collections);
  const [codeOpen, setCodeOpen] = useState(false);

  const tabId = activeTab?.id;
  const request = activeTab?.request;
  const running = activeTab?.running ?? false;

  // Declared before any early return so the hook order stays stable.
  useEffect(() => {
    if (!request || !tabId) return;
    const onSendEvent = () => {
      if (request.url.trim() && !running) void send(tabId, request);
    };
    window.addEventListener(SEND_EVENT, onSendEvent);
    return () => window.removeEventListener(SEND_EVENT, onSendEvent);
  }, [tabId, request, running, send]);

  if (!activeTab || !request || !tabId) return null;

  const { activeConfigTab } = activeTab;

  const handleSend = () => {
    if (!request.url.trim() || running) return;
    void send(tabId, request);
  };

  // Where an inherited authorization comes from. An unsaved tab has no
  // collection, and the Authorization tab says so rather than staying blank.
  const parentCollection = collections.find((c) => c.id === activeTab.saved?.collectionId);
  const authParent = parentCollection
    ? {
        id: parentCollection.id,
        name: parentCollection.name,
        auth: parentCollection.auth ?? emptyAuth(),
      }
    : null;

  const paramCount = request.params.filter((p) => p.enabled && p.key.trim() !== "").length;
  const headerCount = request.headers.filter((h) => h.enabled && h.key.trim() !== "").length;

  const tabsWithCounts = CONFIG_TABS.map((t) => {
    if (t.id === "params" && paramCount > 0) return { ...t, badge: String(paramCount) };
    if (t.id === "headers" && headerCount > 0) return { ...t, badge: String(headerCount) };
    if (t.id === "body" && request.body.type !== "none") return { ...t, dot: true };
    // Inherit is the default, so it is not something the tab should flag.
    if (t.id === "authorization" && request.auth.type !== "none" && request.auth.type !== "inherit") {
      return { ...t, dot: true };
    }
    if (t.id === "tests" && (request.tests?.assertions.length ?? 0) > 0) {
      return { ...t, badge: String(request.tests?.assertions.length ?? 0) };
    }
    if (t.id === "extract" && (request.tests?.captures.length ?? 0) > 0) {
      return { ...t, badge: String(request.tests?.captures.length ?? 0) };
    }
    return t;
  });

  return (
    <div className="request-editor">
      <UrlBar onSend={handleSend} onCancel={() => cancel(tabId, request.id)} />
      {/* The variables are highlighted in the fields themselves and edited
          from there, so a separate list would repeat what is already on
          screen. Only the resolved URL stays, because that is the one thing
          the fields cannot show. */}
      <VariablePreview text={request.url} />

      <div className="config-row">
        <Tabs
          items={tabsWithCounts}
          activeId={activeConfigTab}
          onChange={(id) => updateTabField(tabId, "activeConfigTab", id)}
        />
        <button
          className={`code-trigger ${codeOpen ? "code-trigger-active" : ""}`}
          onClick={() => setCodeOpen((open) => !open)}
          title="Generate code for this request"
        >
          <Code2 size={13} />
          Code
        </button>
      </div>

      <div className="config-area">
      <div className="config-panel">
        {activeConfigTab === "params" && (
          <KeyValueTable
            rows={request.params}
            onChange={(params) => updateParams(tabId, params)}
            showDescription
            placeholderKey="Parameter"
            placeholderValue="Value"
          />
        )}

        {activeConfigTab === "headers" && (
          <KeyValueTable
            rows={request.headers}
            onChange={(headers) => updateRequest(tabId, (req) => ({ ...req, headers }))}
            showDescription
            placeholderKey="Header"
            placeholderValue="Value"
            autocomplete={HEADER_AUTOCOMPLETE}
          />
        )}

        {activeConfigTab === "authorization" && (
          <AuthTab
            auth={request.auth}
            onChange={(auth) => updateRequest(tabId, (req) => ({ ...req, auth }))}
            allowInherit
            parent={authParent}
          />
        )}

        {activeConfigTab === "body" && (
          <BodyTab
            body={request.body}
            onChange={(body) => updateRequest(tabId, (req) => ({ ...req, body }))}
          />
        )}

        {activeConfigTab === "extract" && (
          <ExtractTab
            tests={request.tests ?? emptyTests()}
            onChange={(tests) => updateRequest(tabId, (req) => ({ ...req, tests }))}
          />
        )}

        {activeConfigTab === "tests" && (
          <TestsTab
            tests={request.tests ?? emptyTests()}
            onChange={(tests) => updateRequest(tabId, (req) => ({ ...req, tests }))}
          />
        )}
      </div>

        {codeOpen && (
          <CodePanel
            request={request}
            inherited={authParent?.auth ?? null}
            onClose={() => setCodeOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
