// Opens every page of the built app in a real browser against seeded data, opens every menu, dialog and tab,
// and fails on any console error or blank screen. Run after `npm run build` and `uv sync`: npm run smoke
import { spawn, execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { homedir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { chromium } from "playwright-core"

const web = resolve(import.meta.dirname, "..")
const root = resolve(web, "../..")
// Not under /tmp: the engine does not count folders there as projects.
const work = join(homedir(), ".capy", "work")
mkdirSync(work, { recursive: true })
const scratch = mkdtempSync(join(work, "gyoza-smoke-"))
const home = join(scratch, "home")
const python = join(root, ".venv/bin/python")
const WORKERS = 2

rmSync(home, { recursive: true, force: true })
mkdirSync(home, { recursive: true })
const env = {
  PATH: [join(home, "bin"), process.env.PATH].join(delimiter), HOME: home, SHELL: join(home, "bin/sh"),
  GIT_CONFIG_NOSYSTEM: "1", PYTHONPATH: join(root, "src"), LANG: "C.UTF-8",
}
const seeded = JSON.parse(execFileSync(python, [join(web, "e2e/seed.py")], { env, encoding: "utf8" }))

const port = await new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)) })
})
const server = spawn(python, ["-m", "gyoza.cli", "web", "--port", String(port), "--no-open"], { env, stdio: ["ignore", "pipe", "inherit"] })
process.once("exit", () => { server.kill(); rmSync(scratch, { recursive: true, force: true }) })
const address = await new Promise((done, fail) => {
  server.stdout.on("data", (d) => { const found = String(d).match(/http:\S+/); if (found) done(found[0]) })
  server.on("exit", (code) => fail(new Error(`gyoza web exited with ${code}`)))
})

const thread = (id) => `/thread/${encodeURIComponent(id)}`
const folder = encodeURIComponent(seeded.shop)
const routes = [
  "/", "/start", "/threads", "/knowledge", "/memory", "/needs", "/pulls", "/learning", "/agents", "/templates",
  "/agent/shop-lead", "/agent/news", "/personal/assistant", "/shared/none", "/team/org",
  `/project/${folder}`, `/project/${folder}?tab=todo`, `/project/${folder}?tab=automations`, `/screen/${folder}`, thread(seeded.claude), thread(seeded.codex), `/conversation/${seeded.conversation}`, thread("new:smoke"),
  ...["general", "connections", "devices", "team", "vault", "usage", "privacy"].map((s) => `/settings/${s}`),
]

// A page added to the router must be added above.
const patterns = [...readFileSync(join(web, "src/app/pages-routes.ts"), "utf8").matchAll(/\["(\/[^"]*)",/g)].map((m) => m[1])
const missing = patterns.filter((p) => {
  const match = new RegExp("^" + p.replace(/:\w+\?/g, "([^/]+)?").replace(/:\w+/g, "[^/]+") + "(\\?.*)?$")
  return !routes.some((r) => match.test(r.split("?")[0]))
})

const failures = missing.map((p) => `${p}: the smoke test does not open this page`)
const opened = new Set()

const TRIGGERS = '[aria-haspopup]:not([aria-haspopup="false"]), [role="tab"]'
const OPENERS = /^(add|add a project|new agent|new automation|add provider|new team|rename|edit|delete)$/i
const POPUPS = '[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]'
// Leaves the page or changes the layout under the test instead of opening something.
const SKIP = /toggle sidebar|resize sidebar/i

/** Marks the visible controls inside `scope` that open something, and returns what each one is called. */
function mark([selector, openers, scope]) {
  const opens = new RegExp(openers, "i")
  const within = scope ? [...document.querySelectorAll(scope)].at(-1) : document
  if (!within) return []
  for (const el of document.querySelectorAll("[data-smoke]")) el.removeAttribute("data-smoke")
  const seen = new Map()
  const found = []
  for (const el of within.querySelectorAll(`${selector}, button, [role="menuitem"]`)) {
    const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 60)
    if (!el.matches(selector) && !opens.test(name)) continue
    if (el.getAttribute("type") === "submit" || el.closest('[role="alertdialog"]')) continue
    if (el.disabled || el.getAttribute("aria-disabled") === "true" || el.closest("[inert]") || !el.checkVisibility({ visibilityProperty: true })) continue
    const where = el.closest('[data-slot="sidebar"]') ? "sidebar" : "page"
    const kind = `${el.getAttribute("role") || el.tagName} "${name}"`
    const n = seen.get(kind) ?? 0
    seen.set(kind, n + 1)
    el.setAttribute("data-smoke", String(found.length))
    found.push({ n: found.length, where, name, key: `${kind} #${n}`, submenu: el.matches('[role="menuitem"][aria-haspopup]') })
  }
  return found
}

async function run(browser, route) {
  const context = await browser.newContext({ viewport: { width: Number(process.env.SMOKE_WIDTH) || 1440, height: 900 }, reducedMotion: "reduce" })
  await context.addInitScript(() => {
    localStorage.setItem("start:skipped", "1")
    localStorage.setItem("ownCopy", "1")
    localStorage.setItem("backdrop", '{"kind":"none"}')
    for (const surface of ["knowledge", "learning", "team", "host", "vault"]) localStorage.setItem(`more:${surface}`, "on")
  })
  await context.route((url) => url.hostname !== "127.0.0.1", (r) => r.abort())
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  let doing = "opening the page"
  let broken = false
  const fail = (what) => { broken = true; failures.push(`${route} (${doing}): ${what.slice(0, 1600)}`) }
  page.on("pageerror", (e) => fail(`page error: ${e.message}`))
  page.on("console", (m) => { if (m.type() === "error") fail(`console error: ${m.text()} ${m.location().url}`) })
  page.on("response", (r) => {
    if (r.status() >= 400 && r.url().endsWith("/api")) console.error("API error", r.status(), r.request().postData())
  })
  let pending = 0, last = Date.now()
  page.on("request", () => { pending++; last = Date.now() })
  for (const done of ["requestfinished", "requestfailed"]) page.on(done, () => { pending--; last = Date.now() })
  /** Waits until the engine has answered and the page has had a moment to draw it. */
  const settle = async (quiet = 80) => {
    const end = Date.now() + 1500
    do await page.waitForTimeout(40)
    while ((pending > 0 || Date.now() - last < quiet) && Date.now() < end)
  }
  const blank = async () => {
    const text = await page.evaluate(() => document.querySelector('[data-slot="sidebar-inset"]')?.innerText ?? "")
    if (!text.trim()) fail("blank screen")
  }
  const load = async () => {
    doing = "opening the page"
    const [path, query] = route.split("?")
    await page.goto(`${address}#${path}${query ? `?${query}` : ""}`)
    await page.locator("#root > *").first().waitFor()
    await settle(200)
    await blank()
  }
  const popups = () => page.locator(POPUPS).filter({ visible: true }).count()
  const close = async () => {
    for (let i = 0; i < 4 && await popups(); i++) {
      await page.keyboard.press("Escape")
      await page.waitForTimeout(250)
    }
    await page.locator('div[role="presentation"][data-base-ui-inert]').first().waitFor({ state: "hidden", timeout: 2000 }).catch(() => {})
    return !(await popups())
  }

  /** Clicks each control in `scope` once, and whatever those open in turn. */
  const explore = async (scope, trail) => {
    for (let i = 0; i < 80 && !broken; i++) {
      const controls = await page.evaluate(mark, [TRIGGERS, OPENERS.source, scope])
      const next = controls.map((c) => ({ ...c, id: `${c.where === "sidebar" ? "sidebar" : route} > ${trail.join(" > ")} > ${c.key}` }))
        .find((c) => !SKIP.test(c.name) && !opened.has(c.id))
      if (!next) return
      opened.add(next.id)
      doing = [...trail, next.key].join(" > ")
      const before = await popups()
      const url = page.url()
      const control = page.locator(`[data-smoke="${next.n}"]`).first()
      try {
        if (next.submenu) {
          await control.hover()
          await page.waitForTimeout(250)
        } else await control.click()
      } catch (e) {
        fail(`could not open ${next.key}: ${e.message}`)
        continue
      }
      await page.waitForTimeout(200)
      await settle()
      await blank()
      if (await popups() > before) {
        if (trail.length < 2) await explore(POPUPS, [...trail, next.key])
        if (!scope) {
          if (!(await close()) && !broken) await load()
        } else if (await popups() > before) {
          await page.keyboard.press("Escape")
          await page.waitForTimeout(250)
        }
      } else if (!scope && !next.key.startsWith("tab ")) {
        await page.keyboard.press("Escape")
        await page.waitForTimeout(200)
      }
      if (!scope && new URL(page.url()).hash.split("?")[0] !== new URL(url).hash.split("?")[0]) await load()
      if (scope && !(await popups())) return
    }
  }

  try {
    await load()
    if (route === thread("new:smoke")) {
      doing = "resolved model picker"
      await page.getByRole("button", { name: "Model: Default · Claude Opus 5.6" }).click()
      const menu = page.getByRole("menu")
      for (const [id, label] of [["claude-opus-5-6", "Default · Claude Opus 5.6"], ["claude-sonnet-5-6", "Claude Sonnet 5.6"],
        ["gpt-6.3-astra", "GPT-6.3 Astra"], ["grok-4.6", "Default · Grok 4.6"]]) {
        await menu.getByTitle(id, { exact: true }).filter({ hasText: label }).waitFor()
      }
      for (const label of await menu.locator('[role="menuitem"]').allTextContents()) {
        if (/\b(?:claude|grok|codex)-|\bgpt-\d[\d.]*-|^(default|opus|sonnet|haiku|fable)$/i.test(label.trim())) fail(`Unresolved model: ${label}`)
      }
      await menu.getByText("Claude Sonnet 5.6", { exact: true }).hover()
      await page.getByRole("menuitemradio", { name: "High", exact: true }).click()
      await page.getByRole("button", { name: "Model: Claude Sonnet 5.6" }).waitFor()
      await close()
      doing = "More options"
      await page.getByRole("button", { name: "More options" }).click()
      await page.getByRole("menu").getByText("Browser", { exact: true }).waitFor()
      await blank()
      await close()
      doing = "provider availability"
      for (const installed of [true, false]) {
        const availability = async (request) => {
          const args = request.request().postDataJSON()?.args
          if (args?.join(" ") !== "view models") return request.continue()
          const response = await request.fetch()
          const plans = await response.json()
          await request.fulfill({ json: plans.map((p) => ({ ...p, installed, signed_in: false, models: [] })) })
        }
        await page.route("**/api", availability)
        await page.reload()
        await page.locator('button[aria-label^="Model:"]').first().click()
        if (installed) {
          for (const name of ["Claude", "Codex", "Grok Build"]) {
            await menu.getByText(`Sign in to ${name}`, { exact: true }).waitFor()
          }
        } else {
          await menu.getByText("Not installed", { exact: true }).nth(2).waitFor()
        }
        await close()
        await page.unroute("**/api", availability)
      }
      await page.reload()
      await settle()
    }
    await explore("", [])
    for (const [keys, name] of route === "/" ? [["ControlOrMeta+k", "search"], ["ControlOrMeta+/", "shortcuts"]] : []) {
      doing = name
      await page.keyboard.press(keys)
      await settle()
      if (!(await popups())) fail("did not open")
      await blank()
      await close()
    }
  } catch (e) {
    fail(e.message)
  }
  await context.close()
}

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
  args: ["--use-mock-keychain", "--password-store=basic"],
  env: { ...process.env, HOME: home, TMPDIR: scratch },
})
const started = Date.now()
try {
  const queue = process.env.SMOKE_ONLY ? routes.filter((route) => route.includes(process.env.SMOKE_ONLY)) : [...routes]
  if (!queue.length) throw new Error("SMOKE_ONLY did not match a route")
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    while (queue.length) await run(browser, queue.shift())
  }))
} finally {
  await browser.close()
  server.kill()
  rmSync(scratch, { recursive: true, force: true })
}

if (process.env.SMOKE_LIST) console.log([...opened].sort().join("\n"))
console.log(`${routes.length} pages, ${opened.size} menus, dialogs and tabs, ${Math.round((Date.now() - started) / 1000)}s`)
if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.join("\n")}`)
  process.exit(1)
}
