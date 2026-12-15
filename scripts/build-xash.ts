#!/usr/bin/env bun
/**
 * Builds the Xash3D-FWGS, HLSDK and CS 1.6 WebAssembly binaries from the
 * webxash3d-fwgs git submodule and copies each built package into public/:
 *
 *   public/xash3d-fwgs     (engine, menu, renderer, TS wrapper)
 *   public/hlsdk-portable  (Half-Life client + server)
 *   public/cs16-client     (Counter-Strike 1.6 client + server + menu)
 *
 * package.json depends on these folders via `file:`, so run `bun install`
 * afterwards (the `deploy` script does this for you).
 *
 * Usage:
 *   bun scripts/build-xash.ts                 # build at the pinned submodule commit
 *   bun scripts/build-xash.ts --latest        # move the submodule to origin/main first
 *   bun scripts/build-xash.ts --only cs16-client [--only hlsdk-portable]
 *   bun scripts/build-xash.ts --skip-sync     # build whatever is checked out now
 *
 * Requires: git, Docker (running) and network access for the first pnpm install.
 */
import { $ } from 'bun';
import { cp, mkdir, rm, exists } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = resolve(import.meta.dir, '..');
const SUBMODULE = 'webxash3d-fwgs';
const SUBMODULE_DIR = join(ROOT, SUBMODULE);
const PUBLIC_DIR = join(ROOT, 'public');
const PNPM = ['bunx', 'pnpm@10'];

const PACKAGES = ['xash3d-fwgs', 'hlsdk-portable', 'cs16-client'] as const;
type Pkg = (typeof PACKAGES)[number];

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    latest: { type: 'boolean', default: false },
    'skip-sync': { type: 'boolean', default: false },
    only: { type: 'string', multiple: true },
  },
});

const selected: Pkg[] = (values.only ?? [...PACKAGES]).map((name) => {
  if (!PACKAGES.includes(name as Pkg)) {
    throw new Error(`Unknown package "${name}". Expected one of: ${PACKAGES.join(', ')}`);
  }
  return name as Pkg;
});

const step = (msg: string) => console.log(`\n\x1b[1;36m==> ${msg}\x1b[0m`);

async function ensureDocker() {
  const { exitCode } = await $`docker info`.quiet().nothrow();
  if (exitCode !== 0) {
    throw new Error('Docker is not running. Start Docker Desktop and try again.');
  }
}

async function syncSubmodule() {
  step(`Syncing ${SUBMODULE} submodule`);
  await $`git submodule sync --recursive`.cwd(ROOT);
  await $`git submodule update --init --recursive ${SUBMODULE}`.cwd(ROOT);

  if (values.latest) {
    step(`Moving ${SUBMODULE} to origin/main`);
    await $`git fetch origin main`.cwd(SUBMODULE_DIR);
    await $`git checkout --detach origin/main`.cwd(SUBMODULE_DIR);
    await $`git submodule sync --recursive`.cwd(SUBMODULE_DIR);
    await $`git submodule update --init --recursive`.cwd(SUBMODULE_DIR);
  }

  const rev = (await $`git rev-parse --short HEAD`.cwd(SUBMODULE_DIR).text()).trim();
  console.log(`${SUBMODULE} @ ${rev}`);
}

async function installDeps() {
  step('Installing build dependencies (pnpm)');
  const filters = selected.flatMap((p) => ['--filter', p]);
  await $`${PNPM} install --frozen-lockfile ${filters}`.cwd(SUBMODULE_DIR);
}

async function buildPackage(pkg: Pkg) {
  step(`Building ${pkg} (Docker + emscripten, this can take a while)`);
  // xash3d-fwgs's build uses a fixed container name; clear a leftover from a failed run.
  if (pkg === 'xash3d-fwgs') {
    await $`docker rm -f xash3d-temp`.quiet().nothrow();
  }
  await $`${PNPM} --filter ${pkg} run build`.cwd(SUBMODULE_DIR);
}

async function copyToPublic(pkg: Pkg) {
  const src = join(SUBMODULE_DIR, 'packages', pkg);
  const dest = join(PUBLIC_DIR, pkg);
  if (!(await exists(join(src, 'dist')))) {
    throw new Error(`${pkg} has no dist/ after building; check the build output above.`);
  }
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  // package.json carries the "exports" map that the src/ wasm imports resolve through.
  await cp(join(src, 'package.json'), join(dest, 'package.json'));
  await cp(join(src, 'dist'), join(dest, 'dist'), { recursive: true });
  // bun keeps a stale copy of `file:` deps when the lockfile is unchanged;
  // removing it makes the next `bun install` copy the fresh build in.
  await rm(join(ROOT, 'node_modules', pkg), { recursive: true, force: true });
  console.log(`Copied ${pkg} -> public/${pkg}`);
}

await ensureDocker();
if (!values['skip-sync']) await syncSubmodule();
await installDeps();
for (const pkg of selected) {
  await buildPackage(pkg);
  await copyToPublic(pkg);
}
step('Done. Run `bun install` to link the fresh builds into node_modules.');
