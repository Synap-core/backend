# Connect a capability: API keys, OAuth through Nango, MCP servers

Read this before you author a capability that calls an outside service. It says which connection kind to pick, how to declare it, what the person must do, and what each error means. The rest of authoring (scaffold, validate, publish, compose) is `system/synap-market/author-and-publish`.

**Synap hard-wires no provider (founder decision, 30 Nov 2026).** The customer connects the way they choose: a key in the pod's vault, their OWN Nango account, an MCP server, a bridge, or code. Never tell a person they must use Synap's broker.

## Pick the connection kind

A tool's `credentialRef` scheme IS its connection kind. The pod resolves exactly these schemes; any other fails at the first call.

| Scheme         | Who holds the secret                                                                                                                   | Who can use it                                                                                                                                      | Self-hosted pod                                          | Pick it when                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------- |
| `vault://`     | The pod's vault, encrypted. The person types the key at install.                                                                       | The person who installed it; the capability's own tools run with it, no second grant. With `podWide: true` on a pod-wide install: every member.     | Works: offline, no cost, no lock-in.                     | An API key, a token, anything a person can paste. **The default.**      |
| `nango://`     | Nango, an OAuth broker, holds and refreshes the tokens. The pod holds none.                                                            | Each person connects their own account; a call uses the acting person's latest connection for that provider.                                        | Only with the pod admin's own Nango key.                 | The API needs OAuth (sign in with Google, Slack, Notion).               |
| `mcp://`       | The MCP server; its auth header comes from a vault entry.                                                                              | Every agent, once an owner approves the server under Settings → MCP Servers.                                                                        | Works (calls go through the pod's intelligence service). | The service already speaks MCP.                                         |
| `code-host://` | The pod holds none: the Control Plane mints a short token per call from the person's GitHub connection, verified by the Control Plane. | Each person connects GitHub in pod admin; a call uses the acting person's verified connection, narrowed to its repository (read levels for a read). | Not yet (needs a Control Plane).                         | GitHub (`code-host://github`, the only target). Never `nango://github`. |

No credential at all: a know-how capability (instruction skills, `tools: []`). A bridge (Telegram, Discord) or code run on a computer is not a scheme: its token is a `vault://` key (catalog: `telegram-bridge`).

Each scheme runs only some tool kinds: `vault://` → `api`, `provider`, `external`; `nango://` → `provider`, `external`; `mcp://` → `mcp`, `provider`, `external`; `code-host://` → `provider`, `external`.

## A. An API key in the vault (the default)

Scaffold it, then replace every `example` and `Replace:` value:

`run_capability market.scaffold {slug: "acme", category: "capability", auth: "api-key"}`

It saves a draft whose `definition.capability` is exactly this (derived from the catalog's `generic-apikey`):

```json
{
  "key": "acme",
  "name": "Acme",
  "description": "What Acme does — replace this before publishing.",
  "params": [
    {
      "name": "apiKey",
      "label": "Acme API key",
      "type": "password",
      "required": true,
      "description": "The Acme API key. Kept encrypted in the pod's vault, never in the definition.",
      "obtain": {
        "url": "https://example.com/settings/api-keys",
        "steps": [
          "Replace: open the provider's API keys page",
          "Replace: create a key and copy it"
        ]
      }
    }
  ],
  "vault": [
    {
      "ref": "apiKeySecret",
      "name": "Acme API key",
      "value": "{{apiKey}}",
      "type": "api_key"
    }
  ],
  "tools": [
    {
      "name": "acme_api",
      "kind": "api",
      "description": "Authenticated HTTP access to the Acme API.",
      "credentialRef": "apiKeySecret",
      "executor": "is-agent",
      "config": {
        "baseUrl": "https://api.example.com",
        "auth": {
          "in": "header",
          "name": "Authorization",
          "prefix": "Bearer "
        }
      }
    }
  ],
  "skills": [
    {
      "name": "acme_get",
      "kind": "declarative",
      "scope": "pod",
      "description": "Reads one Acme resource. Args: { path: string } (relative, e.g. \"v1/records\").",
      "requires": ["acme_api"],
      "executionMode": "sync",
      "parameters": {
        "path": "string"
      },
      "metadata": {
        "readOnly": true
      },
      "providerSpec": {
        "tool": "acme_api",
        "method": "GET",
        "pathTemplate": "/{{path}}",
        "paramMapping": {
          "path": {
            "required": true,
            "encode": "path"
          }
        }
      }
    }
  ]
}
```

- `vault[].value` is ONE placeholder of a declared param (`"{{apiKey}}"`), never a key.
- `tools[].credentialRef` names a `vault[].ref`; the pod rewrites it to `vault://<id>` at install.
- `config.auth` is `{in: "header" | "query", name, prefix}`. Default: header `Authorization`, prefix `Bearer `. A key sent as `X-Api-Key: <key>`: `{"in": "header", "name": "X-Api-Key", "prefix": ""}`. A key in the query string: `{"in": "query", "name": "api_key"}`.
- `config.baseUrl` is the provider's fixed public https host: the publish confirm page shows the person where the key goes.
- The key param is `password`, `required`, has no `default`, and has `obtain` (an https `url`, 1 to 7 steps of at most 200 characters): the install form shows the steps beside the field.
- `podWide: true` on a vault entry only for ONE shared pod key (a service account); it applies only to a pod-wide install.
- A verb calls the tool by name (`providerSpec.tool`); the pod injects the key server-side, the agent never sees it. Mark each read `metadata.readOnly: true`, or every agent call is filed as a proposal. Only a read: a `readOnly` verb runs without asking, so the install proposal is the person's only review of it.

## B. OAuth through Nango

Write it by hand from this example (trimmed from the catalog's `notion`):

```json
{
  "key": "acme-notion",
  "name": "Acme Notion",
  "description": "Searches Notion. PRECONDITION: a Nango integration with providerConfigKey 'notion' must exist in the Nango account this pod uses, and each person must connect their Notion account (Sources › Add a source) before install.",
  "tools": [
    {
      "name": "notion",
      "kind": "provider",
      "description": "Notion REST API through Nango.",
      "credentialRef": "nango://notion",
      "executor": "is-agent",
      "config": {
        "providerConfigKey": "notion"
      }
    }
  ],
  "skills": [
    {
      "name": "notion_search",
      "kind": "declarative",
      "scope": "pod",
      "description": "Searches Notion pages and databases by title. Args: { query: string }.",
      "requires": ["notion"],
      "executionMode": "sync",
      "parameters": {
        "query": "string"
      },
      "metadata": {
        "readOnly": true
      },
      "providerSpec": {
        "tool": "notion",
        "method": "POST",
        "pathTemplate": "/v1/search",
        "headers": {
          "Notion-Version": "2022-06-28"
        },
        "body": {
          "query": "{{query}}"
        },
        "paramMapping": {
          "query": {
            "required": true
          }
        }
      }
    }
  ]
}
```

- `credentialRef` is `nango://<providerConfigKey>` and `config.providerConfigKey` repeats it. No `vault`, no key param.
- **Write the precondition in the capability's `description`:** a Nango integration with that `providerConfigKey` (and the scopes the verbs need) must exist in the Nango account the pod uses, and each person connects their account BEFORE install.
- **Bring your own Nango key.** A customer cannot add integrations to Synap's managed broker. They create the integration in their OWN Nango account, and the pod admin saves that Nango secret key in the pod's vault (Security). On a pod managed by the control plane that save is refused until the pod runs with `SYNAP_CONNECTOR_BROKER=local`: "This pod's connections are brokered by its control plane, so a local Nango key would bypass the broker. To self-host connectors instead, set SYNAP_CONNECTOR_BROKER=local on the pod." Tell the person that; never promise an integration on the managed broker.
- No broker at all: the pod has no OAuth of its own yet. Offer an API key (A) when the service has one, or an MCP server (C).

## C. An MCP server

Declare `mcpServers[]` and point a tool (`kind: "mcp"`) at `mcp://<server slug>`, with `config.serverSlug` (catalog: `freellmapi`). The server's key is a vault entry: `"auth": {"credentialRef": "<vault ref>", "header": "Authorization", "prefix": "Bearer "}`. That `credentialRef` takes only a `vault[]` ref or `vault://<id>`: the install refuses `nango://` or `mcp://` there. `toolPolicy.inline` lists the reads an agent may call directly; every other tool is governed. The server lands unapproved: an owner approves it under Settings → MCP Servers.

## Whose key a call uses: `authBinding` and `scopes`

Both are optional fields of a `tools[]` entry.

- `authBinding`: `"static"` (the default: the tool's own `credentialRef`), `"fixed"` (the tool's own key, always: for an account that must act as the company), `"per_user"` (the acting person's own key for this capability), `"per_agent"` (the acting agent's own key) or `"per_entity"` (the run's subject entity's key, e.g. one key per client). The install stores it on the tool; after install only the owner changes it, and the change asks for approval again.
- A `fixed` binding sits on a tool with one vault key, never on one of its `methods[]`. A `per_user`, `per_agent` or `per_entity` binding resolves a vault key at run time, so the tool's `credentialRef` must be a vault key (a `vault[]` ref or `vault://<id>`). On a `nango://` or `mcp://` tool the install refuses it: a `nango://` tool already uses the acting person's own connection.
- `scopes`: a list of strings, the permissions the login asks for as the provider names them (e.g. `["repo", "read:user"]`). Shown to the person; nothing enforces them.

## Who does what

| Step              | You (the agent)                                                              | The person                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Author            | `market.scaffold`, edit the draft, run the checklist below                   | nothing                                                                                                                                                                                                   |
| Publish           | `market_publish` (call 1 returns `confirm_url`)                              | opens `confirm_url` and confirms; you cannot confirm for them                                                                                                                                             |
| Install           | `run_capability market.install {slug, kind: "capability"}`: files a proposal | approves it, and types the key in the install form, OR answers your `provide {kind: "secret"}` ask: pass the `vault://<id>` it gives you as the key param (the pod links that secret, it never copies it) |
| Connect OAuth     | an ask `provide {kind: "connection", service}`                               | signs in to the provider through the connect link (Sources › Add a source), before install                                                                                                                |
| Bring a Nango key | say what is needed                                                           | the pod admin saves the key in Security                                                                                                                                                                   |

Never ask for a key in chat or in a `form` ask.

## Errors you will see

At publish (`market_publish`, the control plane), one line per problem, `<path>: <message>`; each path starts with `definition.capability.`:

- `vault[i].value`: "must be one placeholder the installer fills (e.g. "{{apiKey}}"), never a value of its own."
- `tools[i].credentialRef`: "must name an entry of definition.capability.vault (or a nango://, mcp:// or vault:// reference)."
- `params[i].default`: "a secret param has no default: each installer types their own."
- `tools[i].config.baseUrl`: "must be an https URL." or "must be a public host, not localhost, a local name or an IP address."

At install (the pod), before anything is written. Every problem is named at once, then "Nothing was installed.":

- "Capability "<key>" cannot be installed: Tool "<name>": credentialRef "<ref>" matches no vault[] entry of this capability. Use ... ; or add a vault[] entry whose ref is "<ref>". (at tools[i].credentialRef)" A typo, or a ref with no `vault[]` entry: fix the ref or add the entry. A scheme the pod cannot call ("uses the scheme "<x>://", which this pod cannot call") and an MCP server key that is not a vault key ("which this field cannot use") read the same way.
- "Tool "<name>": authBinding "per_user" resolves a vault key per user at run time, but credentialRef "<ref>" is not a vault key. ..." Remove `authBinding`, or point `credentialRef` at a `vault[]` entry. An unknown `authBinding` value or `scopes` that is not a list of strings is refused the same way.
- "Needs setup: <param label>." A required param (the key) is empty: get it from the person.
- "Needs setup: connect <provider>." or "Needs setup: reconnect <provider> — its access expired or was revoked." The person has no live Nango connection for it.
- "Needs setup: <vault name> points at a vault secret you cannot use (or that no longer exists)." The `vault://<id>` you passed is not theirs or was deleted.

At the first call (the pod):

- "Unsupported provider scheme. Supported: nango://, vault://, mcp://, code-host://. Got: <ref>" The install now refuses such a ref, so this comes from a tool installed before that check or made another way: fix the definition and install it again.
- "Tool kind "<kind>" is not executable for <scheme>://. Expected one of: ..." The tool's `kind` does not fit its scheme (table above).
- "No connection broker is configured on this pod" No Nango key: the customer brings their own (B).
- "No connection found for provider "<key>". Ask the user to connect it here: <connect link>" (the pod admin's `/sources/add?step=service&service=<key>`), or "Sources › Add a source" when the pod has no public URL.
- "Your "<key>" connection needs to be reconnected — its credential could not be refreshed (...)." The person signs in again.
- "Vault secret "<id>" could not be resolved (missing or deleted)." The key was deleted: get a new one and run `capability.rotate_key`.
- "Vault grant check failed: ..." An agent used a key that is not the capability's own and holds no grant for it.
- "No credential is bound to this principal for "<tool>". Bind one in the capability's Authentication step." (or "this entity") A `per_*` tool found no key for that person, agent or entity: the person binds one.
- "No MCP server found for "<slug>". Register it under Settings → MCP Servers first." or "MCP server "<slug>" is not approved. An owner must approve it under Settings → MCP Servers before its tools can run."

## Before `market_publish`

- [ ] Every `credentialRef` is a `vault[].ref`, a `nango://<providerConfigKey>`, or `mcp://<slug>` of an `mcpServers[]` entry.
- [ ] Every tool `kind` fits its scheme.
- [ ] A `per_user` / `per_agent` / `per_entity` `authBinding` sits only on a vault-key tool; `scopes`, when present, is a list of strings.
- [ ] Every `vault[].value` is `{{param}}` of a declared param; that param is `password`, `required`, has no `default`, and has `obtain`.
- [ ] Every `baseUrl` is a public https host: no localhost, no IP address.
- [ ] No key, token or password anywhere in the definition.
- [ ] A Nango capability names its precondition (integration key, scopes) in its `description`.
- [ ] Every read verb, and only a read, has `metadata.readOnly: true`.
- [ ] The `key` and the slug are your own: an official key is refused (409 `OFFICIAL_CAPABILITY_KEY_RESERVED`).
- [ ] You told the person what they will do: confirm the publish, approve the install, type the key or sign in.
