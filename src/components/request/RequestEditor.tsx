import { useEffect, useState } from "react";
import { Code2 } from "lucide-react";
import { Tabs } from "../ui/Tabs";
import { UrlBar } from "./UrlBar";
import { KeyValueTable } from "./KeyValueTable";
import { BodyTab } from "./BodyTab";
import { AuthTab } from "./AuthTab";
import { TestsTab } from "./TestsTab";
import { VariablePreview } from "./VariablePreview";
import { CodePanel } from "./CodePanel";
import { useAppStore, useActiveTab } from "../../store/appStore";
import { useRequestRunner } from "../../hooks/useRequestRunner";
import { SEND_EVENT } from "../../core/events";
import { emptyTests, hasTests } from "../../core/tests/types";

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

const CONFIG_TABS = [
  { id: "params", label: "Params" },
  { id: "authorization", label: "Authorization" },
  { id: "headers", label: "Headers" },
  { id: "body", label: "Body" },
  { id: "tests", label: "Tests" },
];

export function RequestEditor() {
  const activeTab = useActiveTab();
  const updateRequest = useAppStore((s) => s.updateRequest);
  const updateParams = useAppStore((s) => s.updateParams);
  const updateTabField = useAppStore((s) => s.updateTabField);
  const { send, cancel } = useRequestRunner();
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

  const paramCount = request.params.filter((p) => p.enabled && p.key.trim() !== "").length;
  const headerCount = request.headers.filter((h) => h.enabled && h.key.trim() !== "").length;

  const tabsWithCounts = CONFIG_TABS.map((t) => {
    if (t.id === "params" && paramCount > 0) return { ...t, badge: String(paramCount) };
    if (t.id === "headers" && headerCount > 0) return { ...t, badge: String(headerCount) };
    if (t.id === "body" && request.body.type !== "none") return { ...t, dot: true };
    if (t.id === "authorization" && request.auth.type !== "none") return { ...t, dot: true };
    if (t.id === "tests" && hasTests(request.tests)) {
      const count =
        (request.tests?.assertions.length ?? 0) + (request.tests?.captures.length ?? 0);
      return { ...t, badge: String(count) };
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
          />
        )}

        {activeConfigTab === "body" && (
          <BodyTab
            body={request.body}
            onChange={(body) => updateRequest(tabId, (req) => ({ ...req, body }))}
          />
        )}

        {activeConfigTab === "tests" && (
          <TestsTab
            tests={request.tests ?? emptyTests()}
            onChange={(tests) => updateRequest(tabId, (req) => ({ ...req, tests }))}
          />
        )}
      </div>

        {codeOpen && <CodePanel request={request} onClose={() => setCodeOpen(false)} />}
      </div>
    </div>
  );
}
