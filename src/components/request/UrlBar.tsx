import { useEffect, useRef } from "react";
import { Play, Save } from "lucide-react";
import { HTTP_METHODS } from "../../core/types";
import type { HttpMethod } from "../../core/types";
import { useAppStore, useActiveTab } from "../../store/appStore";
import { saveTab } from "../../store/requestActions";
import { detectCodeLanguage } from "../../core/import/code";
import { VariableInput } from "../variables/VariableInput";
import { notify } from "../../core/notify";

interface UrlBarProps {
  onSend: () => void;
  onCancel: () => void;
}

export function UrlBar({ onSend, onCancel }: UrlBarProps) {
  const activeTab = useActiveTab();
  const updateRequest = useAppStore((s) => s.updateRequest);
  const updateUrl = useAppStore((s) => s.updateUrl);
  const applyRequestParts = useAppStore((s) => s.applyRequestParts);
  const inputRef = useRef<HTMLInputElement>(null);

  const tabId = activeTab?.id;
  const request = activeTab?.request;
  const isEmptyUrl = request?.url === "";

  // A freshly opened request should be typeable immediately.
  useEffect(() => {
    if (isEmptyUrl) inputRef.current?.focus();
  }, [tabId, isEmptyUrl]);

  if (!activeTab || !request || !tabId) return null;

  const { running, dirty, saved } = activeTab;

  /**
   * Expands a pasted cURL command — or any recognised snippet — into the whole
   * request, instead of dropping the command text into the URL field.
   *
   * This is the fastest way into the app: copy "Copy as cURL" from browser
   * devtools, paste, and the method, headers, body and auth are all filled in.
   */
  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    // A plain URL is far more common than a command; only act on something
    // that is unambiguously code.
    if (!pasted.includes(" ") && !pasted.includes("\n")) return;

    const detection = detectCodeLanguage(pasted);
    if (!detection.language || detection.confidence < 0.8) return;

    let parsed;
    try {
      parsed = detection.language.parse(pasted);
    } catch {
      // Not readable after all: let the paste land as ordinary text.
      return;
    }
    if (parsed.url.trim() === "") return;

    event.preventDefault();
    applyRequestParts(tabId, {
      method: parsed.method,
      url: parsed.url,
      params: parsed.params,
      headers: parsed.headers,
      body: parsed.body,
      auth: parsed.auth,
    });

    const details = parsed.parsed
      .filter((part) => part !== "Method" && part !== "URL")
      .join(", ");
    notify(
      details === ""
        ? `Imported ${detection.language.label}`
        : `Imported ${detection.language.label} — ${details}`,
      "success",
    );

    for (const warning of parsed.warnings) {
      notify(warning.message, "warning");
    }
  };

  return (
    <div className="urlbar">
      <div className="method-select-wrap">
        <select
          className={`method-select method-${request.method.toLowerCase()}`}
          value={request.method}
          onChange={(e) =>
            updateRequest(tabId, (req) => ({ ...req, method: e.target.value as HttpMethod }))
          }
          aria-label="HTTP method"
        >
          {HTTP_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>

      <div className="url-input-wrap">
        <VariableInput
          inputRef={inputRef}
          className="url-input"
          value={request.url}
          placeholder="Enter request URL, or paste a cURL command"
          ariaLabel="Request URL"
          onPaste={handlePaste}
          onChange={(url) => updateUrl(tabId, url)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onSend();
            }
          }}
        />
      </div>

      {running ? (
        <button className="btn-cancel" onClick={onCancel} title="Cancel this request">
          <span className="send-spinner" aria-hidden />
          Cancel
        </button>
      ) : (
        <button className="btn-send" onClick={onSend} disabled={!request.url.trim()}>
          <Play size={13} fill="currentColor" />
          Send
        </button>
      )}

      <button
        className={`btn-save ${dirty ? "btn-save-dirty" : ""}`}
        onClick={() => void saveTab(tabId)}
        disabled={!dirty && saved !== null}
        title={saved ? "Save changes (Ctrl+S)" : "Save to a collection (Ctrl+S)"}
      >
        <Save size={13} />
        <span>Save</span>
      </button>
    </div>
  );
}
