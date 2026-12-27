import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"

export const CATALOG_NAME = "Le estensioni di Hachi"
export const CATALOG_DESCRIPTION = "Ciao 🐈‍⬛🌙"
export const RESERVED_GH_PAGES_ENTRIES = new Set([
  ".git",
  ".nojekyll",
  "CNAME",
  "index.json",
])
const SAFE_ID_REGEX = /^[a-zA-Z0-9._-]+$/

export interface ExtensionManifest {
  id: string
  name: string
  version: string
  description: string
  author: string
  hash: string
  iconResourceName?: string
  [key: string]: unknown
}

export interface IndexExtensionEntry {
  id: string
  name: string
  author: string
  description: string
  iconResourceName?: string
}

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type CommandRunner = (cmd: string[], cwd: string) => CommandResult

export interface DeployOptions {
  repoRoot: string
  extensionsDir: string
  ghPagesDir: string
  forceAll: boolean
  runCommand?: CommandRunner
  tscBin?: string
  bunBin?: string
}

export interface ExtensionDeployRecord {
  id: string
  status: "rebuilt" | "kept"
  previousVersion: string | null
  version: string
  hash: string
  manifest: ExtensionManifest
}

export interface DeployResult {
  rebuilt: ExtensionDeployRecord[]
  kept: ExtensionDeployRecord[]
  removedOrphans: string[]
  commitMessage: string
  entries: IndexExtensionEntry[]
}

interface DiscoveredExtension {
  id: string
  version: string
  dir: string
  packageJsonPath: string
}

interface SelectionPlanItem {
  extension: DiscoveredExtension
  action: "rebuild" | "keep"
  previousVersion: string | null
  publishedManifest?: ExtensionManifest
}

function defaultRunCommand(cmd: string[], cwd: string): CommandResult {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  })
  return {
    exitCode: proc.exitCode,
    stdout: "",
    stderr: "",
  }
}

export function validateExtensionId(id: unknown, source: string): string {
  if (typeof id !== "string") {
    throw new Error(`Invalid extension id in ${source}: expected non-empty string`)
  }
  const trimmed = id.trim()
  if (
    trimmed.length === 0 ||
    trimmed === "null" ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    !SAFE_ID_REGEX.test(trimmed) ||
    trimmed !== id
  ) {
    throw new Error(`Invalid extension id "${id}" in ${source}`)
  }
  return id
}

export function assertPathInside(parentDir: string, targetPath: string): void {
  const resolvedParent = path.resolve(parentDir)
  const resolvedTarget = path.resolve(targetPath)
  if (!resolvedTarget.startsWith(resolvedParent + path.sep)) {
    throw new Error(
      `Refusing to access path "${resolvedTarget}" outside "${resolvedParent}"`,
    )
  }
}

function requireNonEmptyString(
  obj: Record<string, unknown>,
  field: string,
  source: string,
): string {
  const value = obj[field]
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid or missing "${field}" in ${source}`)
  }
  return value
}

export function validateManifest(
  raw: unknown,
  expectedId: string,
  expectedVersion?: string,
  source = "manifest.json",
): ExtensionManifest {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid manifest object in ${source}`)
  }

  const obj = raw as Record<string, unknown>
  const id = validateExtensionId(obj.id, source)
  if (id !== expectedId) {
    throw new Error(
      `Manifest id mismatch in ${source}: expected "${expectedId}", got "${id}"`,
    )
  }

  const version = requireNonEmptyString(obj, "version", source)
  if (expectedVersion !== undefined && version !== expectedVersion) {
    throw new Error(
      `Manifest version mismatch in ${source}: expected "${expectedVersion}", got "${version}"`,
    )
  }

  const name = requireNonEmptyString(obj, "name", source)
  const author = requireNonEmptyString(obj, "author", source)
  const description = requireNonEmptyString(obj, "description", source)
  const hash = requireNonEmptyString(obj, "hash", source)

  let iconResourceName: string | undefined
  if (obj.iconResourceName !== undefined && obj.iconResourceName !== null) {
    if (
      typeof obj.iconResourceName !== "string" ||
      obj.iconResourceName.trim().length === 0 ||
      obj.iconResourceName === "null"
    ) {
      throw new Error(`Invalid "iconResourceName" in ${source}`)
    }
    iconResourceName = obj.iconResourceName
  }

  const manifest: ExtensionManifest = {
    ...obj,
    id,
    name,
    version,
    author,
    description,
    hash,
  }
  if (iconResourceName !== undefined) {
    manifest.iconResourceName = iconResourceName
  } else {
    delete manifest.iconResourceName
  }

  return manifest
}

export function toIndexEntry(manifest: ExtensionManifest): IndexExtensionEntry {
  const entry: IndexExtensionEntry = {
    id: manifest.id,
    name: manifest.name,
    author: manifest.author,
    description: manifest.description,
  }
  if (manifest.iconResourceName !== undefined) {
    entry.iconResourceName = manifest.iconResourceName
  }
  return entry
}

function readJsonFile(filePath: string): unknown {
  const content = readFileSync(filePath, "utf-8")
  return JSON.parse(content)
}

function discoverExtensions(extensionsDir: string): DiscoveredExtension[] {
  if (!existsSync(extensionsDir)) {
    throw new Error(`Extensions directory does not exist: ${extensionsDir}`)
  }

  const entries = readdirSync(extensionsDir).sort((a, b) => a.localeCompare(b))
  const discovered: DiscoveredExtension[] = []
  const seenIds = new Set<string>()

  for (const name of entries) {
    const dir = path.join(extensionsDir, name)
    if (!statSync(dir).isDirectory()) {
      continue
    }
    const packageJsonPath = path.join(dir, "package.json")
    if (!existsSync(packageJsonPath)) {
      continue
    }

    const rawPkg = readJsonFile(packageJsonPath)
    if (rawPkg === null || typeof rawPkg !== "object" || Array.isArray(rawPkg)) {
      throw new Error(`Invalid package.json object in ${packageJsonPath}`)
    }
    const pkg = rawPkg as Record<string, unknown>
    const id = validateExtensionId(pkg.name, packageJsonPath)
    const version = requireNonEmptyString(pkg, "version", packageJsonPath)

    if (seenIds.has(id)) {
      throw new Error(`Duplicate extension id "${id}" found in ${packageJsonPath}`)
    }
    seenIds.add(id)

    discovered.push({ id, version, dir, packageJsonPath })
  }

  if (discovered.length === 0) {
    throw new Error(`No extensions found in ${extensionsDir}`)
  }

  return discovered
}

function planExtensions(
  discovered: DiscoveredExtension[],
  ghPagesDir: string,
  forceAll: boolean,
): SelectionPlanItem[] {
  const plan: SelectionPlanItem[] = []

  for (const extension of discovered) {
    const publishedDir = path.join(ghPagesDir, extension.id)
    const publishedManifestPath = path.join(publishedDir, "manifest.json")
    const publishedMainPath = path.join(publishedDir, "main.js")

    let previousVersion: string | null = null
    let rawPublished: unknown
    const hasManifest = existsSync(publishedManifestPath)
    const hasMain = existsSync(publishedMainPath)

    if (hasManifest) {
      try {
        rawPublished = readJsonFile(publishedManifestPath)
        if (
          rawPublished !== null &&
          typeof rawPublished === "object" &&
          !Array.isArray(rawPublished)
        ) {
          const maybeVersion = (rawPublished as Record<string, unknown>).version
          if (typeof maybeVersion === "string" && maybeVersion.trim().length > 0) {
            previousVersion = maybeVersion
          }
        }
      } catch {
        rawPublished = undefined
      }
    }

    if (!forceAll && hasManifest && hasMain && rawPublished !== undefined) {
      try {
        const publishedManifest = validateManifest(
          rawPublished,
          extension.id,
          extension.version,
          publishedManifestPath,
        )
        plan.push({
          extension,
          action: "keep",
          previousVersion,
          publishedManifest,
        })
        continue
      } catch {
        // Fall through to rebuild if published manifest is outdated or invalid
      }
    }

    plan.push({
      extension,
      action: "rebuild",
      previousVersion,
    })
  }

  return plan
}

export function deployExtensions(options: DeployOptions): DeployResult {
  const runCommand = options.runCommand ?? defaultRunCommand
  const tscBin =
    options.tscBin ?? path.resolve(options.repoRoot, "node_modules/.bin/tsc")
  const bunBin = options.bunBin ?? process.execPath

  const discovered = discoverExtensions(options.extensionsDir)
  const plan = planExtensions(discovered, options.ghPagesDir, options.forceAll)

  // Phase 1: Typecheck, build, and validate all selected extensions BEFORE mutating gh-pages
  const builtManifests = new Map<string, ExtensionManifest>()

  for (const item of plan) {
    if (item.action !== "rebuild") {
      continue
    }

    const { extension } = item
    console.log(
      `[deploy] Building ${extension.id}@${extension.version} (previous: ${item.previousVersion ?? "none"})...`,
    )

    const tsconfigPath = path.join(extension.dir, "tsconfig.json")
    if (existsSync(tsconfigPath)) {
      const tscResult = runCommand(
        [tscBin, "--noEmit", "-p", tsconfigPath],
        options.repoRoot,
      )
      if (tscResult.exitCode !== 0) {
        throw new Error(
          `Typecheck failed for ${extension.id} (exit code ${tscResult.exitCode})`,
        )
      }
    }

    const buildResult = runCommand(
      [bunBin, `--cwd=${extension.dir}`, "run", "build"],
      options.repoRoot,
    )
    if (buildResult.exitCode !== 0) {
      throw new Error(
        `Build failed for ${extension.id} (exit code ${buildResult.exitCode})`,
      )
    }

    const distDir = path.join(extension.dir, "dist")
    const distManifestPath = path.join(distDir, "manifest.json")
    const distMainPath = path.join(distDir, "main.js")

    if (!existsSync(distManifestPath)) {
      throw new Error(`Missing built manifest.json for ${extension.id} at ${distManifestPath}`)
    }
    if (!existsSync(distMainPath)) {
      throw new Error(`Missing built main.js for ${extension.id} at ${distMainPath}`)
    }

    const rawBuiltManifest = readJsonFile(distManifestPath)
    const validatedManifest = validateManifest(
      rawBuiltManifest,
      extension.id,
      extension.version,
      distManifestPath,
    )
    builtManifests.set(extension.id, validatedManifest)
  }

  // Phase 2: Stage built artifacts into gh-pages, clean orphans, and regenerate index.json
  mkdirSync(options.ghPagesDir, { recursive: true })

  const rebuilt: ExtensionDeployRecord[] = []
  const kept: ExtensionDeployRecord[] = []
  const allManifests: ExtensionManifest[] = []

  for (const item of plan) {
    const { extension } = item
    if (item.action === "rebuild") {
      const manifest = builtManifests.get(extension.id)!
      const distDir = path.join(extension.dir, "dist")
      const targetDir = path.join(options.ghPagesDir, extension.id)

      assertPathInside(options.ghPagesDir, targetDir)
      rmSync(targetDir, { recursive: true, force: true })
      cpSync(distDir, targetDir, { recursive: true })

      rebuilt.push({
        id: extension.id,
        status: "rebuilt",
        previousVersion: item.previousVersion,
        version: manifest.version,
        hash: manifest.hash,
        manifest,
      })
      allManifests.push(manifest)
    } else {
      const manifest = item.publishedManifest!
      kept.push({
        id: extension.id,
        status: "kept",
        previousVersion: item.previousVersion,
        version: manifest.version,
        hash: manifest.hash,
        manifest,
      })
      allManifests.push(manifest)
    }
  }

  // Orphan cleanup
  const validIds = new Set(discovered.map((ext) => ext.id))
  const removedOrphans: string[] = []
  for (const entry of readdirSync(options.ghPagesDir).sort((a, b) =>
    a.localeCompare(b),
  )) {
    if (RESERVED_GH_PAGES_ENTRIES.has(entry) || validIds.has(entry)) {
      continue
    }
    const entryPath = path.join(options.ghPagesDir, entry)
    assertPathInside(options.ghPagesDir, entryPath)
    rmSync(entryPath, { recursive: true, force: true })
    removedOrphans.push(entry)
  }

  // Ensure .nojekyll exists
  const nojekyllPath = path.join(options.ghPagesDir, ".nojekyll")
  if (!existsSync(nojekyllPath)) {
    writeFileSync(nojekyllPath, "", "utf-8")
  }

  // Build deterministic index.json and verify catalog integrity
  const entries = allManifests
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(toIndexEntry)

  if (entries.length === 0 || entries.length !== discovered.length) {
    throw new Error(
      `Catalog integrity check failed: expected ${discovered.length} extensions, got ${entries.length}`,
    )
  }

  const indexPayload = {
    name: CATALOG_NAME,
    description: CATALOG_DESCRIPTION,
    extensions: entries,
  }
  writeFileSync(
    path.join(options.ghPagesDir, "index.json"),
    JSON.stringify(indexPayload, null, 2) + "\n",
    "utf-8",
  )

  let commitMessage: string
  if (rebuilt.length > 0) {
    const list = rebuilt.map((r) => `${r.id}@${r.version}`).join(", ")
    commitMessage = options.forceAll
      ? `deploy: force rebuild ${list}`
      : `deploy: ${list}`
  } else if (removedOrphans.length > 0) {
    commitMessage = `deploy: remove orphaned extensions (${removedOrphans.join(", ")})`
  } else {
    commitMessage = "deploy: sync gh-pages"
  }

  return {
    rebuilt,
    kept,
    removedOrphans,
    commitMessage,
    entries,
  }
}

function sanitizeOutputValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim()
}

function parseArgs(argv: string[]): {
  ghPagesDir: string
  extensionsDir: string
  forceAll: boolean
} {
  let ghPagesDir = "gh-pages"
  let extensionsDir = "extensions"
  let forceAll = process.env.FORCE_ALL === "true"

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--force-all") {
      forceAll = true
    } else if (arg === "--gh-pages-dir") {
      const value = argv[++i]
      if (!value) {
        throw new Error("Missing value for --gh-pages-dir")
      }
      ghPagesDir = value
    } else if (arg === "--extensions-dir") {
      const value = argv[++i]
      if (!value) {
        throw new Error("Missing value for --extensions-dir")
      }
      extensionsDir = value
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return { ghPagesDir, extensionsDir, forceAll }
}

function writeGitHubOutputs(result: DeployResult): void {
  const outputPath = process.env.GITHUB_OUTPUT
  if (!outputPath) {
    return
  }
  const updated = result.rebuilt.map((r) => `${r.id}@${r.version}`).join(",")
  const lines = [
    `updated_extensions=${sanitizeOutputValue(updated)}`,
    `commit_message=${sanitizeOutputValue(result.commitMessage)}`,
  ]
  appendFileSync(outputPath, lines.join("\n") + "\n", "utf-8")
}

function writeStepSummary(result: DeployResult): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) {
    return
  }

  const allRecords = [...result.rebuilt, ...result.kept].sort((a, b) =>
    a.id.localeCompare(b.id),
  )

  const lines = [
    "### Deploy Summary",
    "",
    "| Extension | Status | Previous Version | Version | Hash |",
    "| --- | --- | --- | --- | --- |",
    ...allRecords.map(
      (r) =>
        `| \`${r.id}\` | \`${r.status}\` | ${r.previousVersion ?? "—"} | \`${r.version}\` | \`${r.hash.slice(0, 12)}\` |`,
    ),
    "",
  ]

  if (result.removedOrphans.length > 0) {
    lines.push(
      `Removed orphaned entries: ${result.removedOrphans.map((e) => `\`${e}\``).join(", ")}`,
      "",
    )
  }

  appendFileSync(summaryPath, lines.join("\n"), "utf-8")
}

if (import.meta.main) {
  const repoRoot = process.cwd()
  const args = parseArgs(process.argv.slice(2))
  const result = deployExtensions({
    repoRoot,
    extensionsDir: path.resolve(repoRoot, args.extensionsDir),
    ghPagesDir: path.resolve(repoRoot, args.ghPagesDir),
    forceAll: args.forceAll,
  })

  writeGitHubOutputs(result)
  writeStepSummary(result)

  console.log(
    `[deploy] Done. Rebuilt: ${result.rebuilt.length}, Kept: ${result.kept.length}, Removed orphans: ${result.removedOrphans.length}`,
  )
  console.log(`[deploy] Commit message: ${result.commitMessage}`)
}
