import { useState } from "react";
import { Wand2, Shrink } from "lucide-react";
import type { BodySpec, BodyType } from "../../core/types";
import { JsonEditor } from "../editor/JsonEditor";
import { KeyValueTable } from "./KeyValueTable";
import { useToast } from "../ui/Toast";

const BODY_TYPES: { id: BodyType; label: string }[] = [
  { id: "none", label: "None" },
  { id: "json", label: "JSON" },
  { id: "text", label: "Text" },
  { id: "form", label: "Form Data" },
  { id: "urlencoded", label: "x-www-form-urlencoded" },
];

interface BodyTabProps {
  body: BodySpec;
  onChange: (body: BodySpec) => void;
}

export function BodyTab({ body, onChange }: BodyTabProps) {
  const toast = useToast();
  const [valid, setValid] = useState(true);

  const setType = (type: BodyType) => {
    onChange({ ...body, type });
  };

  const formatJson = () => {
    try {
      const parsed = JSON.parse(body.raw);
      onChange({ ...body, raw: JSON.stringify(parsed, null, 2) });
      toast.show("JSON formatted", "success");
    } catch {
      toast.show("Invalid JSON — cannot format", "error");
    }
  };

  const minifyJson = () => {
    try {
      const parsed = JSON.parse(body.raw);
      onChange({ ...body, raw: JSON.stringify(parsed) });
      toast.show("JSON minified", "success");
    } catch {
      toast.show("Invalid JSON — cannot minify", "error");
    }
  };

  const isJson = body.type === "json";
  const isForm = body.type === "form" || body.type === "urlencoded";
  const isText = body.type === "text";

  return (
    <div className="body-tab">
      <div className="body-toolbar">
        <div className="body-type-select">
          {BODY_TYPES.map((t) => (
            <button
              key={t.id}
              className={`body-type-btn ${body.type === t.id ? "body-type-active" : ""}`}
              onClick={() => setType(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {isJson && (
          <div className="body-actions">
            {!valid && body.raw.trim() !== "" && (
              <span className="body-invalid">Invalid JSON</span>
            )}
            <button className="tool-btn" onClick={formatJson} title="Format JSON">
              <Wand2 size={13} />
              Format
            </button>
            <button className="tool-btn" onClick={minifyJson} title="Minify JSON">
              <Shrink size={13} />
              Minify
            </button>
          </div>
        )}
      </div>

      <div className="body-content">
        {body.type === "none" && (
          <div className="body-none-hint">
            This request does not have a body. Select a body type to add one.
          </div>
        )}

        {isJson && (
          <div className="body-editor">
            <JsonEditor
              value={body.raw}
              onChange={(v) => onChange({ ...body, raw: v })}
              onValidation={setValid}
            />
          </div>
        )}

        {isText && (
          <textarea
            className="body-textarea"
            value={body.raw}
            placeholder="Enter text body"
            spellCheck={false}
            onChange={(e) => onChange({ ...body, raw: e.target.value })}
          />
        )}

        {isForm && (
          <KeyValueTable
            rows={body.form}
            onChange={(form) => onChange({ ...body, form })}
            placeholderKey="Key"
            placeholderValue="Value"
            // Only multipart can carry a file; url-encoded is text by definition.
            allowFiles={body.type === "form"}
          />
        )}
      </div>
    </div>
  );
}
