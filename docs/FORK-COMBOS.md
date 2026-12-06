# Fork notes: combo routing and cache rules

This page covers changes in the `tasarren/9router` fork (December 2026) that upstream 9router does not have.
The consumer side (OpenCode agents and DCP) is documented in `~/.config/opencode/MODEL-ROUTING.md` and
`DCP-TUNING.md`.

## Per-combo strategy

- Chat combos use `settings.comboStrategies.<Combo>.fallbackStrategy`. If it is not set, the strategy is
  `fallback`: the combo tries the members in order and uses the next member only after an error or a quota limit.
- The global `comboStrategy` no longer applies to chat combos. Search, fetch, image and TTS combos still use it.
- Code: `handleCombo()` in `src/sse/handlers/chat.js`, which serves top-level and nested combos.

## Sticky fallback

- With the `fallback` strategy, when a later member serves a request because an earlier member failed, the
  conversation stays on that member. The next requests in the same conversation try it first.
- The stickiness lasts for the longest of: the `Retry-After` value, the failure cooldown, and 60 seconds.
- A success on the first member, or a failure on the sticky member, clears it.
- The conversation key is `sessionAffinityKey(headers, body, comboName)`: the client session ID, or a hash
  of the model, the first system prompt and the first user message.
- State is in memory (at most 5000 entries) and is lost on restart.
- Code: `fallbackSticky` and `resetFallbackSticky()` in `open-sse/services/combo.js`.

## Errors that move to the next member

- HTTP 402 (for example NaN `insufficient_balance`) and 429 move to the next member, the same as 401, 403
  and 404. Rules: `open-sse/config/errorConfig.js`.

## Log line

- Each served combo request logs `COMBO <Combo> -> <member>`, for example
  `COMBO Senior -> cc/claude-opus-5-5[1m]`.

## `/v1/models` combo entries

- `context_length` and `max_completion_tokens`: the minimum across members.
- `thinking_levels`: the levels of the first member.
- Capabilities: modalities and `tools` are the intersection across members.
- Code: `src/app/api/v1/models/route.js`.

## Effort clamp per member

- If the requested reasoning level is above the highest level that a member supports, the member gets its
  highest level. Example: `xhigh` on `nan/qwen4-35b-a3b` becomes `high`.
- Provider-specific mappings run first. DeepSeek maps `xhigh` to `max`.
- Code: `clampLevel` in `open-sse/translator/concerns/thinkingUnified.js`.

## `[1m]` members

- A combo member such as `cc/claude-opus-5-5[1m]` or `cx/gpt-6.1-terra[1m]` loses the `[1m]` marker before
  routing, the same as a direct request.
- Claude members also get the `anthropic-beta: context-1m-2025-08-07` header.

## Prompt cache TTL per member

- Setting: `settings.comboStrategies.<Combo>.memberCacheTtl`, a map of member to `"5m"` or `"1h"`. Only
  Claude (`claude`, `anthropic`) members use it. If a member has no value, the global `claudeCacheTtl` applies.
- The TTL goes with each request to the Claude message cache breakpoints. There is no shared module state.
- Dashboard: the combo editor has a TTL select next to each Claude member (default, 5m, 1h). The combo list
  shows the value, for example `opus[1m] · 1h`.

## Response headers

- `x-9router-model`: the member that served the request.
- `x-9router-cache-ttl`: the prompt cache TTL in seconds (`300` or `3600`). Only sent when the target uses
  the Claude format. DCP reads it to time idle compression.
- Limit: a multi-transport provider that sends Claude format through `/messages` (for example `ocg`) does not
  get the TTL header.

## Account affinity under round-robin

- With the `round-robin` account strategy, one conversation stays on one account, so the provider cache stays
  warm. The key is the conversation key above. Entries expire after 1 hour (at most 5000 entries).
- Purple sets `providerStrategies.claude` and `providerStrategies.codex` to `stickyRoundRobinLimit: 30`.
- Code: `src/sse/services/auth.js`, commit `3d487343`.

## Tests

`tests/unit/combo-member-rules.test.js`, `tests/unit/chat-combo-member.test.js`,
`tests/unit/session-account-affinity.test.js`, `tests/unit/claude-stream-cache-usage.test.js`.
