import { access, copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCsp } from "../server/csp.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const DEPLOY_TARGETS = Object.freeze([
  "deploy-workers-backend",
  "deploy-workers-full",
  "deploy-vercel-backend",
  "deploy-frontend",
  "deploy-docker-backend",
]);

const SERVER_SHARED_FILES = Object.freeze([
  "compiler.js",
  "model.js",
  "section-meta.js",
  "editor-themes.js",
  "i18n.js",
  "ip-policy.js",
  "xray.js",
]);

const SERVER_SHARED_DIRS = Object.freeze([
  "compiler",
  "model",
]);

const WORKERS_BACKEND_SERVER_FILES = Object.freeze([
  "handler.mjs",
  "i18n.mjs",
  "proxy-utils-meta.mjs",
  "publications.mjs",
  "protection-options.mjs",
  "repositories.mjs",
  "s3-sign.mjs",
  "subscriptions.mjs",
  "upstream-policy.mjs",
  "worker-core.mjs",
  "storage/http-sql.mjs",
  "storage/objects.mjs",
  "storage/source-snapshots.mjs",
  "storage/schema.sql",
]);

const WORKERS_BACKEND_SERVER_DIRS = Object.freeze([
  "vendor",
]);

const ALWAYS_SKIP_NAMES = new Set([
  ".git",
  ".github",
  ".runtime",
  ".pnpm-store",
  ".vercel",
  ".wrangler",
  ".vite",
  "node_modules",
  "dist",
  "coverage",
  "private-protection",
  ".DS_Store",
  "Thumbs.db",
]);

const FRONTEND_CSP = buildCsp();

const CLOUDFLARE_COMMON_BINDINGS = Object.freeze({
  SUBGRAFT_STORAGE_KEY: {
    description:
      "加密存储订阅源与发布配置的密钥（支持 32 字节 Base64、64 位 Hex，或任意不少于 32 位的随机字符串；可用 `openssl rand -base64 32` 生成）。",
  },
  SUBGRAFT_PUBLIC: {
    description: "是否启用公开实例限流模式（自用填 `0`，公开部署填 `1`）。",
  },
});

const CLOUDFLARE_BACKEND_BINDINGS = Object.freeze({
  ...CLOUDFLARE_COMMON_BINDINGS,
  SUBGRAFT_ALLOWED_ORIGINS: {
    description: "允许跨域访问的前端域名列表，多个用英文逗号分隔；默认 `*`，生产环境建议改为你的前端完整域名。",
  },
});

function isForbiddenEntryName(name) {
  return (
    ALWAYS_SKIP_NAMES.has(name) ||
    name === ".env" ||
    name.startsWith(".env.") ||
    ((name === ".dev.vars" || name.startsWith(".dev.vars.")) && name !== ".dev.vars.example")
  );
}

async function exists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function writeText(targetPath, text) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, text.replace(/\r\n/g, "\n"), "utf8");
}

async function writeJson(targetPath, data) {
  await writeText(targetPath, JSON.stringify(data, null, 2) + "\n");
}

async function copyFileEnsure(src, dest) {
  if (!(await exists(src))) {
    throw new Error(`缺少部署源文件：${src}`);
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(src, dest);
}

async function copyDirFiltered(srcDir, destDir, options = {}) {
  const { excludeRel = new Set(), prefix = "" } = options;
  if (!(await exists(srcDir))) {
    throw new Error(`缺少部署源目录：${srcDir}`);
  }
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (isForbiddenEntryName(entry.name)) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (excludeRel.has(rel)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirFiltered(srcPath, destPath, { excludeRel, prefix: rel });
    } else if (entry.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

async function copyServerSharedSubset(rootDir, targetDir) {
  const srcShared = path.join(rootDir, "src", "shared");
  const destShared = path.join(targetDir, "src", "shared");
  for (const file of SERVER_SHARED_FILES) {
    await copyFileEnsure(path.join(srcShared, file), path.join(destShared, file));
  }
  for (const dir of SERVER_SHARED_DIRS) {
    await copyDirFiltered(path.join(srcShared, dir), path.join(destShared, dir));
  }
}

function pickDeps(rootPkg, names) {
  const pool = {
    ...(rootPkg.devDependencies || {}),
    ...(rootPkg.dependencies || {}),
  };
  const picked = {};
  for (const name of names) {
    if (!Object.hasOwn(pool, name)) {
      throw new Error(`根 package.json 缺少依赖版本：${name}`);
    }
    picked[name] = pool[name];
  }
  return picked;
}

function createPackageMetadata(rootPkg, overrides) {
  const pkg = {
    name: overrides.name,
    version: rootPkg.version || "0.2.1",
    private: true,
    type: "module",
  };
  if (rootPkg.license) pkg.license = rootPkg.license;
  if (rootPkg.engines) pkg.engines = rootPkg.engines;
  if (rootPkg.packageManager) pkg.packageManager = rootPkg.packageManager;
  if (overrides.scripts) pkg.scripts = overrides.scripts;
  if (overrides.cloudflare) pkg.cloudflare = overrides.cloudflare;
  if (overrides.dependencies) pkg.dependencies = overrides.dependencies;
  if (overrides.devDependencies) pkg.devDependencies = overrides.devDependencies;
  return pkg;
}

async function stageWorkersBackend(rootDir, targetDir, rootPkg) {
  await copyFileEnsure(
    path.join(rootDir, "workers.backend.js"),
    path.join(targetDir, "workers.js"),
  );
  await copyFileEnsure(
    path.join(rootDir, "src", "scripts", "prepare-worker.mjs"),
    path.join(targetDir, "src", "scripts", "prepare-worker.mjs"),
  );
  await copyFileEnsure(
    path.join(rootDir, "deploy", "d1-objects.sql"),
    path.join(targetDir, "deploy", "d1-objects.sql"),
  );
  await copyFileEnsure(
    path.join(rootDir, ".dev.vars.example"),
    path.join(targetDir, ".dev.vars.example"),
  );

  const srcServer = path.join(rootDir, "src", "server");
  const destServer = path.join(targetDir, "src", "server");
  for (const file of WORKERS_BACKEND_SERVER_FILES) {
    await copyFileEnsure(path.join(srcServer, file), path.join(destServer, file));
  }
  for (const dir of WORKERS_BACKEND_SERVER_DIRS) {
    await copyDirFiltered(path.join(srcServer, dir), path.join(destServer, dir));
  }

  await copyServerSharedSubset(rootDir, targetDir);

  await writeJson(
    path.join(targetDir, "package.json"),
    createPackageMetadata(rootPkg, {
      name: "subgraft-workers-backend",
      cloudflare: {
        bindings: CLOUDFLARE_BACKEND_BINDINGS,
      },
      dependencies: pickDeps(rootPkg, ["yaml"]),
    }),
  );

  await writeText(
    path.join(targetDir, "wrangler.toml"),
    [
      'name = "subgraft-backend"',
      'main = "workers.js"',
      'compatibility_date = "2026-07-01"',
      'compatibility_flags = ["nodejs_compat", "global_fetch_strictly_public"]',
      "",
      "[build]",
      'command = "node src/scripts/prepare-worker.mjs"',
      "",
      "[vars]",
      'SUBGRAFT_ALLOWED_ORIGINS = "*"',
      'SUBGRAFT_PUBLIC = "0"',
      "",
      "[observability]",
      "enabled = false",
      "",
      "[triggers]",
      'crons = ["0 * * * *"]',
      "",
      "[[d1_databases]]",
      'binding = "DB"',
      'database_name = "subgraft"',
      "",
    ].join("\n"),
  );

  await writeText(
    path.join(targetDir, ".gitignore"),
    [".runtime/", ".wrangler/", "node_modules/", ".dev.vars", ".dev.vars*", "!.dev.vars.example", ""].join("\n"),
  );

  await writeText(
    path.join(targetDir, "README.md"),
    [
      "# SubGraft Workers 纯后端部署分支",
      "",
      "本分支由主仓库自动同步生成，仅包含 Cloudflare Workers 纯后端运行时（`/api/*` 与 `/s/<token>`），不含前端静态资源与 `postgres` 依赖。",
      "",
      "## 必填密钥（Secrets）",
      "",
      "- `SUBGRAFT_STORAGE_KEY`：用于加密存储订阅源与发布配置的密钥（建议 32 字节以上随机字符串）。",
      "",
      "## 常用环境变量",
      "",
      "- `SUBGRAFT_ALLOWED_ORIGINS`：允许跨域访问的前端域名列表（默认 `*`，生产建议改为你的前端地址）。",
      "- `SUBGRAFT_PUBLIC`：是否启用公开实例限流保护（默认 `0`）。",
      "- `SUBGRAFT_PUBLIC_URL`：可选，自定义对外生成的订阅链接域名。",
      "- `CRON_SECRET`：可选，用于手动调用 `/api/cleanup` 的校验密钥。",
      "",
      "## D1 数据库",
      "",
      "默认使用绑定的 D1 数据库 `DB`（首次请求自动建表）；也可不绑 D1 或覆盖主库，通过设置 `SUBGRAFT_DATABASE_URL`（支持 Turso/libSQL `libsql://...` + `SUBGRAFT_DATABASE_AUTH_TOKEN`，或 Neon PostgreSQL `postgresql://...@*.neon.tech/...`）切换到其他 SQL 数据库，并可叠加 S3 兼容存储（`SUBGRAFT_DEFAULT_STORAGE=s3`）。",
      "",
    ].join("\n"),
  );
}

async function stageWorkersFull(rootDir, targetDir) {
  await copyFileEnsure(path.join(rootDir, "workers.js"), path.join(targetDir, "workers.js"));
  await copyFileEnsure(path.join(rootDir, "package.json"), path.join(targetDir, "package.json"));
  await copyFileEnsure(path.join(rootDir, "pnpm-lock.yaml"), path.join(targetDir, "pnpm-lock.yaml"));
  await copyFileEnsure(path.join(rootDir, "pnpm-workspace.yaml"), path.join(targetDir, "pnpm-workspace.yaml"));
  await copyFileEnsure(path.join(rootDir, "index.html"), path.join(targetDir, "index.html"));
  await copyFileEnsure(path.join(rootDir, "vite.config.js"), path.join(targetDir, "vite.config.js"));
  if (await exists(path.join(rootDir, "jsconfig.json"))) {
    await copyFileEnsure(path.join(rootDir, "jsconfig.json"), path.join(targetDir, "jsconfig.json"));
  }
  await copyFileEnsure(
    path.join(rootDir, "deploy", "d1-objects.sql"),
    path.join(targetDir, "deploy", "d1-objects.sql"),
  );
  await copyFileEnsure(
    path.join(rootDir, ".dev.vars.example"),
    path.join(targetDir, ".dev.vars.example"),
  );
  await copyDirFiltered(path.join(rootDir, "public"), path.join(targetDir, "public"));
  await copyDirFiltered(path.join(rootDir, "src"), path.join(targetDir, "src"));

  await writeText(
    path.join(targetDir, "wrangler.toml"),
    [
      'name = "subgraft"',
      'main = "workers.js"',
      'compatibility_date = "2026-07-01"',
      'compatibility_flags = ["nodejs_compat", "global_fetch_strictly_public"]',
      "",
      "[build]",
      'command = "pnpm build && node src/scripts/prepare-worker.mjs"',
      "",
      "[assets]",
      'directory = "./dist"',
      'binding = "ASSETS"',
      'run_worker_first = ["/api/*", "/s/*"]',
      "",
      "[vars]",
      'SUBGRAFT_PUBLIC = "0"',
      "",
      "[observability]",
      "enabled = false",
      "",
      "[triggers]",
      'crons = ["0 * * * *"]',
      "",
      "[[d1_databases]]",
      'binding = "DB"',
      'database_name = "subgraft"',
      "",
    ].join("\n"),
  );

  await writeText(
    path.join(targetDir, ".gitignore"),
    ["node_modules/", "dist/", ".runtime/", ".wrangler/", ".vite/", ".dev.vars", ".dev.vars*", "!.dev.vars.example", ""].join("\n"),
  );

  await writeText(
    path.join(targetDir, "README.md"),
    [
      "# SubGraft Cloudflare Workers 全栈部署分支",
      "",
      "本分支由主仓库自动同步生成，包含前端静态资源构建与 Cloudflare Workers 后端（`/api/*`、`/s/<token>` 与定时清理）。",
      "",
      "## 必填密钥（Secrets）",
      "",
      "- `SUBGRAFT_STORAGE_KEY`：用于加密存储订阅源与发布配置的密钥（建议 32 字节以上随机字符串）。",
      "",
      "## 常用环境变量",
      "",
      "- `SUBGRAFT_PUBLIC`：是否启用公开实例模式（默认 `0`）。",
      "- `SUBGRAFT_PUBLIC_URL`：可选，自定义对外生成的订阅链接域名。",
      "- `CRON_SECRET`：可选，用于手动调用 `/api/cleanup` 的校验密钥。",
      "",
      "## D1 数据库",
      "",
      "默认使用绑定的 D1 数据库 `DB`（首次请求自动建表）；也可通过设置 `SUBGRAFT_DATABASE_URL`（Turso/libSQL 或任意 PostgreSQL）或绑定 `HYPERDRIVE` 切换到其他 SQL 数据库，并可叠加 S3 兼容存储或独立 PostgreSQL。",
      "",
    ].join("\n"),
  );
}

async function stageVercelBackend(rootDir, targetDir, rootPkg) {
  await copyDirFiltered(
    path.join(rootDir, "src", "server"),
    path.join(targetDir, "src", "server"),
    {
      excludeRel: new Set([
        "presets.mjs",
        "worker-core.mjs",
        "server.mjs",
        "api-server.mjs",
        "node-server.mjs",
        "csp.mjs",
      ]),
    },
  );
  await copyServerSharedSubset(rootDir, targetDir);

  await writeText(
    path.join(targetDir, "api", "subgraft.mjs"),
    [
      "import { createApiHandler } from '../src/server/api-handler.mjs';",
      "",
      "const handler = createApiHandler();",
      "",
      "export default function subgraft(req, res) {",
      "  if (typeof req.url === 'string' && req.url.startsWith('/') && !req.url.startsWith('//') && !req.url.startsWith('/\\\\')) {",
      "    let incoming;",
      "    try {",
      "      incoming = new URL(req.url, 'http://localhost');",
      "    } catch {",
      "      incoming = null;",
      "    }",
      "    if (incoming && incoming.origin === 'http://localhost') {",
      "      const route = incoming.searchParams.get('__subgraft_path');",
      "      const read = incoming.searchParams.get('__subgraft_read');",
      "      if (incoming.pathname === '/api/subgraft' && route && /^[a-z][a-z0-9/-]*$/.test(route)) {",
      "        incoming.searchParams.delete('__subgraft_path');",
      "        req.url = '/api/' + route + incoming.search;",
      "      } else if (incoming.pathname === '/api/subgraft' && read !== null) {",
      "        req.url = '/s/' + (/^[A-Za-z0-9_-]{32}$/.test(read) ? read : 'invalid');",
      "      } else if (incoming.pathname === '/api/subgraft' && incoming.searchParams.has('__subgraft_root')) {",
      "        req.url = '/';",
      "      }",
      "    }",
      "  }",
      "  return handler(req, res);",
      "}",
      "",
    ].join("\n"),
  );

  await writeJson(path.join(targetDir, "vercel.json"), {
    $schema: "https://openapi.vercel.sh/vercel.json",
    functions: {
      "api/subgraft.mjs": {
        includeFiles: "{src/server/storage/schema.sql,src/server/vendor/proxy-utils.esm.mjs}",
        maxDuration: 60,
      },
    },
    rewrites: [
      { source: "/api/:path*", destination: "/api/subgraft?__subgraft_path=:path*" },
      { source: "/s/:token", destination: "/api/subgraft?__subgraft_read=:token" },
      { source: "/", destination: "/api/subgraft?__subgraft_root=1" },
    ],
    crons: [
      { path: "/api/cleanup", schedule: "0 3 * * *" },
    ],
  });

  await writeJson(
    path.join(targetDir, "package.json"),
    createPackageMetadata(rootPkg, {
      name: "subgraft-vercel-backend",
      dependencies: pickDeps(rootPkg, ["postgres", "yaml"]),
    }),
  );

  await writeText(
    path.join(targetDir, ".gitignore"),
    ["node_modules/", ".vercel/", ".runtime/", ".env", ".env.*", ""].join("\n"),
  );

  await writeText(
    path.join(targetDir, "README.md"),
    [
      "# SubGraft Vercel 纯后端部署分支",
      "",
      "本分支由主仓库自动同步生成，仅包含 Vercel Node.js Function 纯后端（`/api/*` 与 `/s/<token>`），无前端构建步骤。",
      "",
      "## 必填环境变量",
      "",
      "- `SUBGRAFT_DATABASE_URL`（或 Vercel Postgres 集成自动注入的 `POSTGRES_URL` / `DATABASE_URL`）：PostgreSQL 连接串。",
      "- `SUBGRAFT_STORAGE_KEY`：用于加密存储订阅源与发布配置的密钥（建议 32 字节以上随机字符串）。",
      "",
      "## 常用环境变量",
      "",
      "- `SUBGRAFT_ALLOWED_ORIGINS`：允许跨域访问的前端域名列表（例如 `https://your-frontend.pages.dev` 或 `*`）。",
      "- `SUBGRAFT_PUBLIC`：是否启用公开实例模式（默认 `0`）。",
      "- `SUBGRAFT_PUBLIC_URL`：可选，自定义对外生成的订阅链接域名。",
      "- `CRON_SECRET`：Vercel Cron 调用 `/api/cleanup` 时的校验密钥。",
      "",
    ].join("\n"),
  );
}

async function stageFrontend(rootDir, targetDir, rootPkg) {
  await copyFileEnsure(path.join(rootDir, "index.html"), path.join(targetDir, "index.html"));
  await copyFileEnsure(
    path.join(rootDir, "pnpm-workspace.yaml"),
    path.join(targetDir, "pnpm-workspace.yaml"),
  );
  await copyDirFiltered(path.join(rootDir, "public"), path.join(targetDir, "public"));
  await writeText(
    path.join(targetDir, "public", "_headers"),
    [
      "/*",
      "  Referrer-Policy: no-referrer",
      "  X-Content-Type-Options: nosniff",
      `  Content-Security-Policy: ${FRONTEND_CSP}`,
      "",
    ].join("\n"),
  );
  await copyDirFiltered(
    path.join(rootDir, "src"),
    path.join(targetDir, "src"),
    {
      excludeRel: new Set(["server", "scripts"]),
    },
  );

  await writeText(
    path.join(targetDir, "vite.config.js"),
    [
      'import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";',
      'import path from "node:path";',
      'import { fileURLToPath, URL } from "node:url";',
      'import { defineConfig, loadEnv } from "vite";',
      'import vue from "@vitejs/plugin-vue";',
      'import tailwindcss from "@tailwindcss/vite";',
      "",
      'const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));',
      "",
      "function normalizeBasePath(raw) {",
      '  const trimmed = String(raw || "").trim().replace(/^\\/+|\\/+$/g, "");',
      "  return trimmed ? `/${trimmed}/` : '/';",
      "}",
      "",
      "function optimizeStaticDist() {",
      '  let outDir = "dist";',
      "  return {",
      '    name: "subgraft-optimize-static-dist",',
      '    apply: "build",',
      "    configResolved(config) {",
      '      outDir = path.resolve(config.root, config.build.outDir || "dist");',
      "    },",
      "    closeBundle() {",
      '      rmSync(path.join(outDir, "defaults"), { recursive: true, force: true });',
      '      for (const doc of ["LUCIDE-LICENSE.txt", "SOURCES.md"]) {',
      '        rmSync(path.join(outDir, "client-icons", doc), { force: true });',
      "      }",
      '      const presetsDir = path.join(outDir, "presets");',
      "      if (existsSync(presetsDir)) {",
      "        for (const file of readdirSync(presetsDir)) {",
      '          if (!file.endsWith(".json")) continue;',
      "          const target = path.join(presetsDir, file);",
      '          const minified = JSON.stringify(JSON.parse(readFileSync(target, "utf8")));',
      '          writeFileSync(target, minified, "utf8");',
      "        }",
      "      }",
      "    },",
      "  };",
      "}",
      "",
      "export default defineConfig(({ mode }) => {",
      '  const env = loadEnv(mode, process.cwd(), ["VITE_"]);',
      "  return {",
      "    base: normalizeBasePath(env.VITE_BASE_PATH || process.env.VITE_BASE_PATH),",
      "    plugins: [vue(), tailwindcss(), optimizeStaticDist()],",
      "    define: {",
      "      __SUBGRAFT_TURNSTILE__: JSON.stringify(false),",
      '      __SUBGRAFT_VERSION__: JSON.stringify(pkg.version || "0.2.1"),',
      "    },",
      "    resolve: {",
      "      alias: {",
      '        "@": fileURLToPath(new URL("./src", import.meta.url)),',
      "      },",
      "    },",
      "    build: {",
      '      outDir: "dist",',
      "      rollupOptions: {",
      "        output: {",
      "          manualChunks(id) {",
      '            if (id.includes("/node_modules/yaml/")) return "yaml";',
      '            if (id.includes("/src/shared/section-sync")) return "section-sync";',
      "            if (",
      '              id.includes("/src/shared/compiler") ||',
      '              id.includes("/src/shared/xray.js")',
      "            ) {",
      '              return "compiler";',
      "            }",
      "          },",
      "        },",
      "      },",
      "    },",
      "  };",
      "});",
      "",
    ].join("\n"),
  );

  await writeJson(
    path.join(targetDir, "package.json"),
    createPackageMetadata(rootPkg, {
      name: "subgraft-web",
      scripts: {
        dev: "vite",
        build:
          "node --input-type=module -e \"process.env.VITE_SUBGRAFT_FRONTEND_ONLY ??= '1'; const { build } = await import('vite'); await build();\"",
      },
      dependencies: pickDeps(rootPkg, ["qrcode-generator", "vue", "yaml"]),
      devDependencies: pickDeps(rootPkg, [
        "@tailwindcss/vite",
        "@vitejs/plugin-vue",
        "tailwindcss",
        "vite",
      ]),
    }),
  );

  await writeJson(path.join(targetDir, "vercel.json"), {
    $schema: "https://openapi.vercel.sh/vercel.json",
    framework: "vite",
    buildCommand: "pnpm build",
    outputDirectory: "dist",
    headers: [
      {
        source: "/(.*)",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Content-Security-Policy", value: FRONTEND_CSP },
        ],
      },
    ],
  });

  await writeText(
    path.join(targetDir, "wrangler.toml"),
    [
      'name = "subgraft-web"',
      'compatibility_date = "2026-07-01"',
      "",
      "[build]",
      'command = "pnpm build"',
      "",
      "[assets]",
      'directory = "./dist"',
      "",
    ].join("\n"),
  );

  await writeText(
    path.join(targetDir, ".gitignore"),
    ["node_modules/", "dist/", ".vite/", ".vercel/", ".wrangler/", ""].join("\n"),
  );

  await writeText(
    path.join(targetDir, "README.md"),
    [
      "# SubGraft 纯静态前端部署分支",
      "",
      "本分支由主仓库自动同步生成，仅包含浏览器端静态应用，可直接部署至 Cloudflare Workers Static Assets / Pages、Vercel 或其他静态托管平台。",
      "",
      "## 可选构建环境变量",
      "",
      "- `VITE_SUBGRAFT_BACKEND_URL`：可选，预设纯后端 API 地址（例如 `https://api.example.com`）；留空时也可在网页「设置 → 后端」中随时填写。",
      "- `VITE_SUBGRAFT_BACKEND_NAME`：可选，预设后端显示名称。",
      "- `VITE_BASE_PATH`：可选，子路径部署前缀（默认 `/`）。",
      "",
      "所有配置编辑、规则编译、校验与预览均在浏览器本地完成；仅远程订阅拉取与发布管理需要连接后端。",
      "",
    ].join("\n"),
  );
}

async function stageDockerBackend(rootDir, targetDir, rootPkg) {
  await copyFileEnsure(
    path.join(rootDir, "deploy", "docker", "Dockerfile.backend"),
    path.join(targetDir, "Dockerfile"),
  );
  await copyFileEnsure(
    path.join(rootDir, "railway.json"),
    path.join(targetDir, "railway.json"),
  );
  await copyDirFiltered(
    path.join(rootDir, "src", "server"),
    path.join(targetDir, "src", "server"),
    {
      excludeRel: new Set([
        "presets.mjs",
        "worker-core.mjs",
        "server.mjs",
        "csp.mjs",
      ]),
    },
  );
  await copyServerSharedSubset(rootDir, targetDir);

  await writeJson(
    path.join(targetDir, "package.json"),
    createPackageMetadata(rootPkg, {
      name: "subgraft-docker-backend",
      scripts: {
        start: "node --env-file-if-exists=.env src/server/api-server.mjs",
      },
      dependencies: pickDeps(rootPkg, ["postgres", "yaml"]),
    }),
  );

  await writeText(
    path.join(targetDir, ".dockerignore"),
    [
      ".git",
      ".gitignore",
      ".dockerignore",
      "Dockerfile",
      "railway.json",
      "README.md",
      "node_modules",
      ".runtime",
      ".env",
      ".env.*",
      "",
    ].join("\n"),
  );

  await writeText(
    path.join(targetDir, ".gitignore"),
    ["node_modules/", ".runtime/", ".env", ".env.*", ""].join("\n"),
  );

  await writeText(
    path.join(targetDir, "README.md"),
    [
      "# SubGraft Docker / Railway 纯后端部署分支",
      "",
      "本分支由主仓库自动同步生成，仅包含纯后端 Node.js 服务（`src/server/api-server.mjs`）、瘦身 `Dockerfile` 与 `railway.json`，适用于 Railway 或 Docker 一键部署。",
      "",
      "## 常用环境变量",
      "",
      "- `SUBGRAFT_ALLOWED_ORIGINS`：允许跨域访问的前端域名列表（纯后端建议设为你的前端地址或 `*`）。",
      "- `SUBGRAFT_STORAGE_KEY`：用于加密存储订阅源与发布配置的密钥（建议 32 字节以上随机字符串）。",
      "- `SUBGRAFT_PUBLIC_URL`：可选，自定义对外生成的订阅链接域名。",
      "- `SUBGRAFT_DATABASE_URL`：可选，连接外部 PostgreSQL；留空时默认使用持久化卷 `/data/subgraft.sqlite`。",
      "- `SUBGRAFT_PUBLIC`：是否启用公开实例模式（默认 `0`）。",
      "",
      "健康检查路径为 `/api/health`，持久化数据目录为 `/data`。",
      "",
    ].join("\n"),
  );
}

const TARGET_BUILDERS = {
  "deploy-workers-backend": stageWorkersBackend,
  "deploy-workers-full": stageWorkersFull,
  "deploy-vercel-backend": stageVercelBackend,
  "deploy-frontend": stageFrontend,
  "deploy-docker-backend": stageDockerBackend,
};

export async function stageDeployTargets({
  rootDir = DEFAULT_ROOT,
  outDir,
  targets = DEPLOY_TARGETS,
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedOut = path.resolve(outDir || path.join(resolvedRoot, ".runtime", "deploy-stage"));
  const targetList = Array.isArray(targets) && targets.length ? targets : [...DEPLOY_TARGETS];

  for (const name of targetList) {
    if (!Object.hasOwn(TARGET_BUILDERS, name)) {
      throw new Error(`未知部署目标：${name}（可选：${DEPLOY_TARGETS.join(", ")}）`);
    }
  }

  const rootPkg = JSON.parse(await readFile(path.join(resolvedRoot, "package.json"), "utf8"));
  await mkdir(resolvedOut, { recursive: true });

  const results = [];
  for (const name of targetList) {
    const targetDir = path.resolve(resolvedOut, name);
    if (!targetDir.startsWith(resolvedOut + path.sep)) {
      throw new Error(`部署输出路径越界：${targetDir}`);
    }
    await rm(targetDir, { recursive: true, force: true });
    await mkdir(targetDir, { recursive: true });
    await TARGET_BUILDERS[name](resolvedRoot, targetDir, rootPkg);
    if (await exists(path.join(resolvedRoot, "LICENSE"))) {
      await copyFileEnsure(path.join(resolvedRoot, "LICENSE"), path.join(targetDir, "LICENSE"));
    }
    results.push({ name, dir: targetDir });
  }

  return { outDir: resolvedOut, targets: results };
}

function parseCliArgs(argv) {
  let outDir;
  const targets = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") {
      outDir = argv[++i];
      if (!outDir) throw new Error("参数 --out 缺少目录值");
    } else if (arg.startsWith("--out=")) {
      outDir = arg.slice("--out=".length);
      if (!outDir) throw new Error("参数 --out 缺少目录值");
    } else if (arg === "--target") {
      const value = argv[++i];
      if (!value) throw new Error("参数 --target 缺少目标名称");
      targets.push(...value.split(",").map((item) => item.trim()).filter(Boolean));
    } else if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length);
      if (!value) throw new Error("参数 --target 缺少目标名称");
      targets.push(...value.split(",").map((item) => item.trim()).filter(Boolean));
    } else if (arg === "--help" || arg === "-h") {
      console.log(`用法：node src/scripts/stage-deploy-targets.mjs [--out <dir>] [--target <name>]\n可选目标：${DEPLOY_TARGETS.join(", ")}`);
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { outDir, targets };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outDir, targets } = parseCliArgs(process.argv.slice(2));
  const result = await stageDeployTargets({
    outDir,
    targets: targets.length ? targets : DEPLOY_TARGETS,
  });
  for (const item of result.targets) {
    console.log(`已生成部署目录：${item.name} -> ${item.dir}`);
  }
}
