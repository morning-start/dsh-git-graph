# @morning-start/dsh-git-graph

Git 提交图可视化工具：输入本地 Git 仓库路径，返回该仓库的提交图（提交历史、分支、合并的可视化文本）。在会话中直接调用工具触发。

Generated from the `@morning-start/dsh-plugin-creator` bundle template.

## What it adds

One Host plugin row (`dsh-git-graph`) that registers the `dsh_git_graph` tool, visible in every preset.

## Checks

`checks.json` ships with this project so the rules it should not have to rediscover are already declared: relative documentation links resolve, the locale files carry the same keys, the entry and patch exist, every file in the tree is inside `package.json` `files`, and `tools/index.js` is still a module of its own rather than a barrel that a running host cannot follow.

Run them with the `dsh_project_check` tool (it is mounted in Creator mode), or with the same check from the toolkit's own script:

```
node <toolkit>/scripts/check-project.mjs .
```

`<toolkit>` is wherever `@morning-start/dsh-plugin-creator` lives: the checkout you generated from, or `<profile>/node_modules/@morning-start/dsh-plugin-creator` when it is installed as a bundle. The script ships inside the package, so either works. Without the tool and without the script, nothing enforces `checks.json` — the file alone does not run itself.

Add your own rules as the project grows — architecture boundaries are the usual next one; the rule reference is `@morning-start/dsh-plugin-creator`'s `docs/CHECKS.md`.

## Install

**This bundle is under development, so it goes into a sandbox first.** Installing a
local bundle into the environment you actually work in risks a host that boots with a
broken composition; a sandbox makes that cost nothing.

With `@morning-start/dsh-plugin-creator` installed, ask the agent in Creator mode to:

```
dsh_sandbox { action: 'create', name: 'dev', plugin: '<this directory>' }
dsh_sandbox { action: 'start', name: 'dev' }
```

Then add a model once in the page (Settings → Models); the sandbox keeps it, so later
runs are just `start dev`.

Installing into the current environment is a deliberate step, not the default:

- publish it and install by registry spec, or
- the user explicitly decides to link it here, and sets `DSH_ALLOW_LOCAL_PLUGIN_INSTALL=1`
  for the host before restarting (the install guard in `@morning-start/dsh-plugin-creator` refuses a
  local bundle install otherwise).

A local directory install links this checkout, so later edits are picked up without
reinstalling — **with one exception that costs hours if you do not know it.** The link
resolves through the profile's `node_modules`, and the host's HMR deliberately does not
watch `node_modules`. Editing a function body is safe. Changing what a module *imports
or re-exports* is not: if you split `tools/index.js` into a barrel plus child modules, an
already-running host keeps the bindings it evaluated earlier, and your tools stop
appearing with no error anywhere. The fix is always the same — restart the host, or
check a fresh instance in a sandbox first. The `tools:module-shape` rule in
`checks.json` reports that barrel shape when it appears.

## Verify

1. `dsh --profile <profile> --dump-config` shows the `dsh-git-graph` row.
2. The capability is actually there: call `dsh_git_graph` and see the message come back

If a capability that used to work has gone missing, suspect a stale module generation
before suspecting the code: restart the host, then re-check. Verify structure changes in
a sandbox (`dsh_sandbox`) — it starts a new process, so an old binding set cannot hide
there.

## Releasing

The flow is fixed, and the workflow that implements it ships in this project:

1. **Move the version** in `package.json` — with `@morning-start/dsh-plugin-creator` installed,
   `dsh_plugin_release { action: 'version', path: '<this directory>', part: 'patch' }`
   bumps it and prints the rest, so the JSON shape stays npm's.
2. **Tag it**: `git tag v<version>`.
3. **Push**: `git push origin HEAD && git push origin v<version>`.
4. **CI publishes**: `.github/workflows/release.yml` checks the tag against
   `package.json`, packs, publishes to npm, and creates the GitHub Release.

Nothing is published from your machine, so there is no `npm publish` to
misremember and no local build to reproduce.

**The credential is either a token or OIDC.** If the repository has an
`NPM_TOKEN` secret the workflow uses it; with no secret it exchanges the job's
OIDC identity for a short-lived credential (trusted publishing), so nothing
long-lived has to live in the repository. A missing token never skips the
publish — the step always runs and picks whichever credential exists.

For the tokenless path, one-time setup: npmjs.com → this package → Settings →
**Trusted Publisher** → GitHub Actions, workflow filename `release.yml`. Until
that is saved, a tokenless publish **fails to authenticate** rather than
silently succeeding.

**The very first publish has to be local.** A Trusted Publisher can only be
configured on a package that already exists, so for a brand-new name this flow
starts one step earlier — once:

```
npm login                                            # or NODE_AUTH_TOKEN in the environment
node <@morning-start/dsh-plugin-creator>/scripts/release.mjs check .
node <@morning-start/dsh-plugin-creator>/scripts/release.mjs publish . --yes   # no provenance; unavoidable
# then: npmjs.com -> Settings -> Trusted Publisher, workflow filename release.yml
```

After that, either keep the token (CI uses it every time) or delete it (CI
switches to OIDC on its own) — both work, and neither can silently skip a
publish.
`npm view <name> version` answering means the package exists and you are past the
bootstrap; a 404 means you have not bootstrapped yet.

`checks.json` guards the pipeline itself (`release:pipeline`): a workflow that
loses the tag trigger, the version reconciliation, the concurrency group, or
that starts reading a stored registry token fails the check — so the standard
cannot quietly erode.

## Next steps

- Replace the placeholder icon (`icon.svg`). Plugin Manager draws default
  artwork when the icon is missing or does not decode.
- Fill in `locale/en.json`'s `meta.description`: it is the text users read in
  Plugin Manager, and it should say what the plugin does and how to trigger it.
- Read `market.json`. Its `description.en` is the **first sentence** of the
  description, because a marketplace line is one sentence — it is what the entry
  is generated from, and what a maintainer checks the code against.
- Run the structural check before publishing:
  `dsh_plugin_check` with this directory, or `node scripts/new-bundle.mjs --help`
  from the toolkit that generated this bundle.
