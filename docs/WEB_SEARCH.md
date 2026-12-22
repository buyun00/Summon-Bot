English | [简体中文](WEB_SEARCH.zh-CN.md)

# Web search and evidence

An answer can include a plausible URL without any search taking place. A search can also complete without a citation in the final answer. Summon tracks three questions separately. Can this connection search? Did this request run a search? Which sources support the conclusion?

## Who investigates?

| Situation | Choice and reason |
| --- | --- |
| Ordinary query with native search available | Prefer the current model's native search, preserving the user's account and billing choice. |
| Cross-checking sources, investigating a repository, missing chat search or insufficient evidence | Main chat can dispatch a suitable work engine directly or continue the task with `send_input`. The engine chooses its methods without a preliminary search probe. |
| Web access is allowed but neither the model nor an available engine can search | Basic search handles public pages, including instructions for installing or configuring an engine. |
| The user pins a connection, disables search or requests a stop | Respect the selection. Report failures on a pinned route and avoid silently switching paid accounts. |

Pi can return its findings and missing evidence to main chat. Main chat dispatches heavy work, preserving `pi_nesting_forbidden`. An engine can still receive authorized work in the absence of reported search events.

## Why track capabilities separately for the same model?

A subscription, a direct API and a gateway can expose different tools. Capabilities are scoped by connection, endpoint, protocol, model and tool. Model directories and protocol declarations offer clues. Runtime tool events add evidence. A changed endpoint or model warrants reassessment. Authentication errors, throttling and timeouts describe the individual attempt.

In one integration, the direct service returned search events and citations. A compatible gateway returned HTTP 200 and text containing a URL without verifiable tool events. The latter remained unknown. Likewise, rejection of a mix of ordinary functions and native search establishes a conflict in that combination. The adapter can preserve ordinary tools and the user's reasoning setting by using a separate search request on the same connection.

| Observation | What it establishes |
| --- | --- |
| Tool declaration on a request | The model had an opportunity to choose the tool. |
| Start, completion or failure event | Invocation and execution status can be distinguished. A successful search can have zero matches. |
| Sources and structured citations | A reader can trace the pages behind an answer and assess whether they support its claims. |

## What reaches basic search?

Basic search uses Parallel MCP for public web queries and on-demand public page retrieval. Send only necessary public terms. Keep chat transcripts, workspace files, private network addresses, credentials and private signed links out of queries. Set `searchRouting.web_search.disable_fallback` to `true` to disable fallback. Report service failures. Searching original X posts requires a tool supporting that source.

[Dispatch guidance](DEVELOPMENT.md#engine-dispatch) · [Connection capabilities](../capabilities/engines/capability-connections.mjs) · [Protocol selection](../capabilities/services/web-search-protocols.mjs) · [Search entry point](../capabilities/services/web-search.mjs) · [Events and citations](../capabilities/services/search-evidence.mjs) · [Basic search](../capabilities/services/web-search-fallback.mjs)
