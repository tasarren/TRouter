# TRouter for OpenCode 2

Discover models and reasoning variants from TRouter, or opt in to report model calls OpenCode sends directly to other providers. The plugin does not change direct calls. It does not forward prompts, responses, or provider credentials.

Install package dependencies with `npm install` in this directory. Add the absolute directory path to `plugins` in `opencode.jsonc` (tested SDK target: OpenCode 2.5.1):

```jsonc
{
  "plugins": [{
    "package": "/path/to/TRouter/integrations/opencode-plugin",
    "options": {
      "providers": [{
        "id": "trouter",
        "baseURL": "{env:TROUTER_BASE_URL}",
        "apiKey": "{env:TROUTER_API_KEY}",
        "overrides": { "*example*": { "limit": { "context": 128000 } } }
      }],
      "telemetry": {
        "enabled": true,
        "baseURL": "{env:TROUTER_BASE_URL}",
        "keyEnv": "TROUTER_TELEMETRY_KEY"
      }
    }
  }]
}
```

`TROUTER_BASE_URL` includes `/v1`. Use HTTPS for remote TRouter; HTTP is accepted only on loopback. Set a separate random `TROUTER_TELEMETRY_KEY` in the TRouter server environment and in the environment of the OpenCode server that runs the plugin. Set `keyEnv` to the variable name, not the secret or an `{env:…}` expression. Or set `keyFile` to a mode-600 file holding the key (`~/` allowed); it wins over `keyEnv` and works even when the background service was started from a shell without the variable. This key is not an inference key. Keep it private: its holder can submit usage records and read quota summaries.

Remove `telemetry` for model discovery and the served-model footer only. Remove `providers` for reporting without model discovery. Set `telemetry.enabled` to `false` to keep `/trouter-quota` without reporting direct calls.

The **Source** filter in Usage separates direct OpenCode traffic from routed requests. A direct Codex call with a unique matching account ID appears under that account and can trigger a dashboard notification. Direct quota reports are advisory and do not trigger auto-spending. Google AI Ultra uses OpenCode's built-in sign-in, separately from Antigravity; the plugin reports observed usage and limit signals, not an estimated remaining percentage.

Model discovery and served-model display were informed by the MIT-licensed [OpenCode model resolver](https://github.com/beremaran/opencode-openai-compatible-auto-configure) by Berke Arslan and contributors. See `LICENSE`.
