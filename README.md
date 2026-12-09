![Snail icon](docs/icon.png)

# Snail

Snail is a CLI-based AEM content crawler that lets JavaScript or TypeScript scripts search pages and assets and
write HTML or CSV reports. It runs locally; nothing is deployed to AEM.

## Requirements

- Node.js 22.18 or later
- Access to an AEM instance, or a cache from an earlier scan

## Get started

1. Install the dependencies with `npm install`.
2. Read [`script/AGENTS.md`](script/AGENTS.md), choose a project name, and copy `_setup.ts` and, optionally, sample scripts from `script/samples` into your own project folder (e.g., `script/my_project`). Adjust the copied `_setup.ts` to match your own AEM environment; leave `script/samples` unchanged.
3. Run a script after reviewing its settings:

   ```powershell
   npm run snail -- my_project/page-inventory
   ```

## Usage 

> The CLI can log in and send many requests to the configured instance. Do not run it against an environment until you
have permission to do so. 

The way to achieve a task is to write a script that uses the Snail API to crawl pages and assets, and then run that script with the CLI.

For script-authoring guidance, see [user-script API reference](docs/USER-SCRIPT-API.md).

The Snail is now agent-first, so instead a user can prompt their agent to "onboard with the project" using [`script/AGENTS.md`](script/AGENTS.md) and then create and run a script.

## Development checks

```powershell
npm run lint
npm run format:check
npm run typecheck
npm test
```
