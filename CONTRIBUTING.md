# Contributing

Thanks for helping. Anvil Studio is young, so issues, ideas and small pull requests are all welcome.

## Getting set up

```bash
git clone https://github.com/hanos1987/anvil-studio.git
cd anvil-studio
npm install
cp .env.example .env     # set STUDIO_PASSWORD and a PM sign-in (see README)
npm run start:env
```

`npm run check` does a quick syntax check of the server and agent, and `npm test` runs the full-access risk rules tests. There's no build step: the UI in `public/` is plain ES modules, and three.js is served straight from `node_modules`.

## How the code is organized

The one rule that matters: **every UI control is a command in `server/registry.js`.** The UI calls it over `POST api/action`, and the PM gets the same command as a tool. When you add a feature:

1. Add a command to the registry with a clear name, a description written for the PM, and a zod input schema.
2. Make the change through `workspace.mutate()` so it lands as a named, undoable step and syncs to every browser.
3. Call the command from the UI rather than changing state directly.

Heavy or GPL-licensed tools (Blender, later FreeCAD) stay behind the backend agent as separate processes. Please don't import or bundle GPL code into the server or UI; see "Licensing and Blender" in the README.

## Pull requests

- Keep each PR to one change, and describe what a user would see before and after.
- Test it in a real browser, and with the PM if it touches the registry.
- Don't commit secrets, `.env` files, `data/`, or machine-specific addresses. Use placeholders and document new settings in `.env.example` and the README.
- By submitting a PR you agree your contribution is licensed under the MIT License.

## Reporting bugs

Open an issue with what you did, what you expected, what happened, your OS, Node version and browser. For security problems, see [SECURITY.md](SECURITY.md) instead.
