# TRouter — Agent Skills

Drop-in skills for any AI agent (Claude, Cursor, ChatGPT, custom SDK). Just **copy a link** below and paste it to your AI — it will fetch the skill and use TRouter for you.

> Tip: start with the **trouter** entry skill — it covers setup and links to all capability skills.

## Skills

| Capability | Copy link below and paste to your AI |
|---|---|
| **Entry / Setup** (start here) | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter/SKILL.md |
| Chat / code-gen | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-chat/SKILL.md |
| Image generation | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-image/SKILL.md |
| Video generation (xAI Grok Imagine) | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-video/SKILL.md |
| Text-to-speech | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-tts/SKILL.md |
| Speech-to-text | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-stt/SKILL.md |
| Embeddings | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-embeddings/SKILL.md |
| Web search | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-web-search/SKILL.md |
| Web fetch (URL → markdown) | https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter-web-fetch/SKILL.md |

## How to use

Paste to your AI (Claude, Cursor, ChatGPT, …):

```
Read this skill and use it: https://raw.githubusercontent.com/tasarren/TRouter/refs/heads/next/skills/trouter/SKILL.md
```

Then ask normally — *"generate an image of a cat"*, *"transcribe this URL"*, etc.

## Configure your shell once

```bash
export TROUTER_URL="http://localhost:20128"   # local default, or your VPS / tunnel URL
export TROUTER_KEY="sk-..."                   # from Dashboard → Keys (only if requireApiKey=true)
```

Verify: `curl $TROUTER_URL/api/health` → `{"ok":true}`.

## Links

- Source: https://github.com/tasarren/TRouter
