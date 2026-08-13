import { useState } from "react";
import { Wand2, Shrink } from "lucide-react";
import type { BodySpec, BodyType } from "../../core/types";
import { JsonEditor } from "../editor/JsonEditor";
import { formatJsonWithVariables } from "../../core/variables/jsonWithVariables";
import { KeyValueTable } from "./KeyValueTable";
import { useToast } from "../ui/Toast";

const BODY_TYPES: { id: BodyType; label: string }[] = [
  { id: "none", label: "None" },
  { id: "json", label: "JSON" },
  { id: "graphql", label: "GraphQL" },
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
  // Kept apart from `valid`: the GraphQL variables are a second document, and
  // an invalid one must not make the JSON body look broken, or the reverse.
  const [varsValid, setVarsValid] = useState(true);

  const setType = (type: BodyType) => {
    onChange({ ...body, type });
  };

  /**
   * Re-indents the body, leaving its `{{variables}}` where they are.
   *
   * `JSON.parse` alone refuses a body with a variable standing in for a value,
   * which is most of them — see `core/variables/jsonWithVariables`.
   */
  const reformat = (indent: number | undefined, verb: string) => {
    const next = formatJsonWithVariables(body.raw, indent);
    if (next === null) {
      toast.show(`Invalid JSON — cannot ${verb}`, "error");
      return;
    }
    onChange({ ...body, raw: next });
    toast.show(`JSON ${verb === "format" ? "formatted" : "minified"}`, "success");
  };

  const formatJson = () => reformat(2, "format");
  const minifyJson = () => reformat(undefined, "minify");

  const isJson = body.type === "json";
  const isGraphql = body.type === "graphql";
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

        {isGraphql && (
          <div className="gql-split">
            <div className="gql-pane gql-pane-query">
              <div className="gql-pane-head">
                <span className="gql-pane-title">Query</span>
                <span className="gql-pane-note">query, mutation or subscription</span>
              </div>
              <textarea
                className="body-textarea gql-query"
                value={body.raw}
                aria-label="GraphQL query"
                placeholder={"query {\n  me {\n    id\n  }\n}"}
                spellCheck={false}
                onChange={(e) => onChange({ ...body, raw: e.target.value })}
              />
            </div>

            <div className="gql-pane gql-pane-vars">
              <div className="gql-pane-head">
                <span className="gql-pane-title">Variables</span>
                {!varsValid && (body.graphqlVariables ?? "").trim() !== "" && (
                  <span className="body-invalid">Invalid JSON</span>
                )}
              </div>
              <div className="body-editor">
                <JsonEditor
                  value={body.graphqlVariables ?? ""}
                  onChange={(v) => onChange({ ...body, graphqlVariables: v })}
                  onValidation={setVarsValid}
                />
              </div>
            </div>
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
