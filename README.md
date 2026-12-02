# Snail CLI

Snail CLI is a read-only AEM content crawler that lets JavaScript or TypeScript scripts search pages and assets and
write HTML or CSV reports. It runs locally; nothing is deployed to AEM.

## Requirements

- Node.js 22.18 or later
- Access to an AEM instance, or a cache from an earlier scan

## Get started

1. Install the dependencies with `npm install`.
2. Read [`script/AGENTS.md`](script/AGENTS.md) and configure `script/samples/_setup.ts` for your AEM instance and site.
   The sample setup currently targets a local AEM SDK with the WKND demo content.
3. Run a sample after reviewing its settings:

   ```powershell
   npm run snail -- samples/page-inventory --no-open
   ```

The CLI can log in and send many requests to the configured instance. Do not run it against an environment until you
have permission to do so. For script-authoring guidance, see [`script/AGENTS.md`](script/AGENTS.md) and the
[user-script API reference](docs/USER-SCRIPT-API.md).

## Development checks

```powershell
npm run lint
npm run format:check
npm run typecheck
npm test
```
