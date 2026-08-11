# Example files

Sample inputs for trying **Smart Import** (the `Import` button in the top bar).

Each one can be dragged onto the dialog, opened with *Choose file*, or pasted in.
Nothing is written until you press **Import**, and existing collections are never
modified — a name that clashes gets a suffix.

| File | What it exercises |
| --- | --- |
| `postman-collection.json` | Postman v2.1: nested folders, collection-level bearer auth, disabled query params, JSON and form bodies, collection variables |
| `postman-environment.json` | Postman environment: enabled flags, and secret detection for `token` / `apiKey` |
| `openapi.yaml` | OpenAPI 3 in YAML: tags as folders, `$ref` resolution, path templates, security scheme, `{{baseUrl}}` extraction |
| `postman-variaveis.json` | Variables in the path, query, header and body — including one (`entidadeId`) that nothing defines, so the unresolved report appears |

## A cURL command to paste

```
curl -X POST 'https://httpbin.org/post' \
  -H 'Authorization: Bearer {{token}}' \
  -H 'Content-Type: application/json' \
  -d '{"name":"Test","city":"Praia"}'
```

## Suggested run-through

1. **Import the environment first** — `postman-environment.json`. Four variables arrive,
   with `token` and `apiKey` already marked as secret.
2. Activate it in the top-bar selector.
3. **Import the collection** — `postman-collection.json`. The preview should show
   1 collection, 2 folders, 5 requests. Press Import.
4. Open **Basics → Check bearer** and send it. `httpbin` returns 200 and echoes the token,
   which proves the `Authorization` header was built from `{{token}}`.
5. **Import the OpenAPI file** — `openapi.yaml`. Tags become folders, and the requests use
   `{{baseUrl}}` rather than repeating the host.
6. Open **Writing → Create user**: the JSON body was generated from the schema.

All of these point at `httpbin.org`, so they are safe to run.
