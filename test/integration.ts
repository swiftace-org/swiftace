// Runs a built binary end to end against a real Postgres and the fake services, driving the site in
// headless Chromium: server rendering and hydration, signing in with an emailed code (rendered by
// react-email), making an admin, a certificate's PDF and preview (pdf-lib, PDFium and Jimp), the
// AI tutor's streamed reply, and Stripe's client. It needs an empty database it may fill.
//
//   DATABASE_URL=postgres://… bun test/integration.ts dist/swiftace
//
// Chromium comes from `vp exec playwright install chromium`.
import { createHmac } from "node:crypto"
import { resolve } from "node:path"

import { drizzle } from "drizzle-orm/node-postgres"
import { Jimp } from "jimp"
import jwt from "jsonwebtoken"
import pg from "pg"
import { chromium, type Browser, type Locator, type Page } from "playwright"

import { setupDeployment } from "../src/cli/deploy-setup.ts"
import { FAKE_TUTOR_REPLY, fakeServiceEnv, startFakeServices } from "./fake-services.ts"

const binary = resolve(process.argv[2] ?? "dist/swiftace")
const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) throw new Error("Set DATABASE_URL to an empty database the test may fill")
const PORT = Number(process.env.TEST_PORT ?? 4311)
const PREVIEW_PORT = PORT + 1
const base = `http://127.0.0.1:${PORT}`
const EMAIL = "learner@example.com"
const COURSE = "integration-course"

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Integration test failed: ${message}`)
  console.log(`ok - ${message}`)
}

// The tutor thinks for longer than Bun's default idle timeout before it streams, as a reasoning
// model can, so a server that cut quiet connections off would lose the reply.
const fakes = await startFakeServices({ tutorThinkMs: 11_000 })
const env: Record<string, string | undefined> = {
  ...process.env,
  ...fakeServiceEnv(fakes.url),
  DATABASE_URL,
  JWT_SECRET_KEY: "integration-jwt-secret",
  HASH_SECRET_KEY: "integration-hash-secret",
  HOST: "127.0.0.1",
  PORT: String(PORT),
  PREVIEW_PORT: String(PREVIEW_PORT),
  PREVIEW_ALLOWED_PARENT_ORIGINS: base,
}

const migrated = Bun.spawnSync([binary, "migrate"], { env })
check(migrated.exitCode === 0, `swiftace migrate: ${migrated.stdout.toString().trim()}`)
delete env.JWT_SECRET_KEY
delete env.HASH_SECRET_KEY
const db = new pg.Client({ connectionString: DATABASE_URL })
await db.connect()
const { rows: authentication } = await db.query(
  "select data from site_config where section = 'authentication'",
)
check(
  authentication[0]?.data.signingKey === "integration-jwt-secret" &&
    authentication[0]?.data.hashKey === "integration-hash-secret",
  "existing environment keys are imported into Postgres",
)
await setupDeployment(
  drizzle(db),
  async (question) =>
    ({
      "Admin email address": EMAIL,
      "SES AWS region": "us-east-1",
      "SES access key ID": "fake",
      "SES secret access key": "fake",
      "SES verified sender email address": "notify@example.com",
    })[question] ?? "",
)
await seed(db)

const server = Bun.spawn([binary, "start"], { env, stdout: "inherit", stderr: "inherit" })
let browser: Browser | undefined
let page: Page | undefined
try {
  browser = await chromium.launch()
  for (let i = 0; !(await fetch(`${base}/status`).catch(() => null))?.ok; i++) {
    if (i > 300) throw new Error("The server didn't start")
    await Bun.sleep(100)
  }
  page = await (await browser.newContext()).newPage()
  // Holds back the client's scripts, so each page's server HTML shows well before React hydrates
  // it, as on a slow machine. CI sets it, so every step has to wait for its controls to hydrate.
  const scriptDelay = Number(process.env.TEST_SCRIPT_DELAY_MS ?? 0)
  if (scriptDelay) {
    await page.route(/\/assets\/.*\.js$/, async (route) => {
      await Bun.sleep(scriptDelay)
      await route.continue()
    })
  }
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })

  // Server rendering, then hydration: a client-side navigation keeps the page's window.
  const html = await (await fetch(base)).text()
  check(
    !html.includes("integration-jwt-secret") && !html.includes("integration-hash-secret"),
    "authentication keys never enter the public page",
  )
  check(html.includes("Hands-On Courses"), "the home page is rendered on the server")
  await page.goto(base)
  await page.waitForLoadState("networkidle")
  await page.evaluate(() => ((window as unknown as { marker: number }).marker = 1))
  await (await hydrated(page.getByRole("link", { name: /log in|sign in/i }).first())).click()
  await page.waitForURL(/\/login/)
  check(
    await page.evaluate(() => (window as unknown as { marker?: number }).marker === 1),
    "the page hydrates and navigates on the client",
  )

  // The notebook preview runs posted code, framed as the app frames it, with an opaque origin.
  await page.goto(`${base}/status`)
  const sandboxed = await page.evaluate(async (src) => {
    const iframe = document.createElement("iframe")
    iframe.sandbox.add("allow-scripts")
    iframe.src = src
    const reply = new Promise<{ cookie: string; origin: string }>((resolve) =>
      addEventListener("message", (event) => {
        if (event.source === iframe.contentWindow && event.data?.cookie) resolve(event.data)
      }),
    )
    iframe.onload = () =>
      iframe.contentWindow!.postMessage(
        {
          iframeEvaluation: `let cookie = "readable"
            try { document.cookie } catch { cookie = "blocked" }
            parent.postMessage({ cookie, origin: self.origin }, "*")`,
        },
        "*",
      )
    document.body.append(iframe)
    return reply
  }, `http://127.0.0.1:${PREVIEW_PORT}`)
  check(
    sandboxed.origin === "null" && sandboxed.cookie === "blocked",
    "the notebook preview runs posted code with an opaque origin and no cookies",
  )

  const { rows: firstAdmin } = await db.query("select id from accounts where email = $1", [EMAIL])
  await page.context().addCookies([
    {
      name: "AUTH_TOKEN",
      value: jwt.sign({ accountId: Number(firstAdmin[0].id) }, "integration-jwt-secret", {
        expiresIn: "1h",
      }),
      url: base,
      httpOnly: true,
    },
  ])
  await page.goto(`${base}/manage/config?tab=integrations`)
  await page.getByLabel("AWS region").waitFor()
  check(
    page.url().includes("/manage/config"),
    "an existing session signed with the imported env key remains valid",
  )
  await page.context().clearCookies()
  await signIn(page)
  await page.goto(`${base}/manage/config?tab=integrations`)
  await page.getByLabel("AWS region").waitFor()
  check(
    !(await page.content()).includes("integration-jwt-secret") &&
      !(await page.content()).includes("integration-hash-secret"),
    "authentication keys are excluded from manage config",
  )
  check(
    page.url().includes("/manage/config"),
    "the deploy-created first admin signs in with admin access",
  )
  const made = Bun.spawnSync([binary, "make-admin", EMAIL], { env })
  check(made.exitCode === 0, `swiftace make-admin: ${made.stdout.toString().trim()}`)
  await db.query(
    `insert into course_enrollments (created_at, updated_at, course_id, enrollee_id, deleted)
     select now(), now(), c.id, a.id, false from courses c, accounts a where c.name = $1 and a.email = $2`,
    [COURSE, EMAIL],
  )

  // Two tabs can both have an enabled Submit button before either attempt reaches the server.
  const assignmentUrl = `${base}/course/${COURSE}/assignment/notebook-review/submit`
  const concurrentPage = await page.context().newPage()
  try {
    const tabs = [page, concurrentPage]
    await Promise.all(
      tabs.map(async (tab) => {
        await tab.goto(assignmentUrl)
        await (
          await hydrated(tab.getByLabel("Notebook link", { exact: false }))
        ).fill("https://example.com/work")
      }),
    )
    await Promise.all(
      tabs.map((tab) => tab.getByRole("button", { name: "Submit", exact: true }).click()),
    )
    await Promise.all(
      tabs.map((tab) =>
        tab
          .getByText(/You can submit again in|Your submissions/)
          .first()
          .waitFor(),
      ),
    )
    const attempts = await db.query(
      "select id from course_assignment_submissions where is_draft = false",
    )
    check(attempts.rowCount === 1, "concurrent final submissions respect the default cooldown")
    const waiting = (await page.getByText(/You can submit again in/).isVisible())
      ? page
      : concurrentPage
    await waiting.getByRole("button", { name: "Save as draft" }).click()
    await waiting.getByText("Draft", { exact: true }).waitFor()
    const drafts = await db.query("select id from course_assignment_submissions where is_draft")
    check(drafts.rowCount === 1, "drafts can still be saved during the cooldown")
  } finally {
    await concurrentPage.close()
  }

  // An expired claim can be recovered after a restart and follows the same cooldown as any attempt.
  await db.query(
    `update course_assignment_submissions set created_at = (now() at time zone 'utc') - interval '25 hours'`,
  )
  const stalled = await db.query(
    `insert into course_assignment_submissions
         (course_id, section_id, enrollee_id, assignment, assignment_status, internal_status, internal_comments, updated_at)
     select s.course_id, s.id, a.id, '{}'::json, 'PROCESSING', 'AI_RUNNING:expired', $2,
            (now() at time zone 'utc') - interval '6 minutes'
     from course_sections s, accounts a
     where s.slug = 'notebook-review' and a.email = $1 returning id`,
    [EMAIL, base],
  )
  await page.goto(assignmentUrl)
  await page.getByText(/This assignment no longer uses AI grading/).waitFor()
  const recovered = await db.query(
    "select assignment_status, internal_status from course_assignment_submissions where id = $1",
    [stalled.rows[0].id],
  )
  check(
    recovered.rows[0].assignment_status === "FAIL" &&
      recovered.rows[0].internal_status === "AI_GRADED",
    "an expired AI grading claim resolves to Fail with a saved reason",
  )

  await (
    await hydrated(page.getByLabel("Notebook link", { exact: false }))
  ).fill("https://example.com/corrected")
  await page.getByRole("button", { name: "Submit", exact: true }).click()
  await page.getByText(/You can submit again in .*hours/).waitFor()
  check(
    (await db.query("select id from course_assignment_submissions where is_draft = false"))
      .rowCount === 2,
    "a grading failure uses the normal submission cooldown",
  )

  const receivedFailureEmail = () =>
    fakes.state.emails.some(
      (email) =>
        email.to.includes(EMAIL) &&
        email.subject.startsWith("Evaluation result for Notebook Review") &&
        email.text.includes("AI grading could not complete") &&
        email.text.includes("reply to this email"),
    )
  for (let i = 0; i < 30 && !receivedFailureEmail(); i++) await Bun.sleep(100)
  check(receivedFailureEmail(), "a technical failure sends a grading email with reply instructions")

  await db.query(
    `update course_assignment_submissions
     set created_at = (now() at time zone 'utc') - interval '24 hours 1 minute' where id = $1`,
    [stalled.rows[0].id],
  )
  await page.getByRole("button", { name: "Submit", exact: true }).click()
  await page.getByText("Submission received.", { exact: true }).waitFor()
  check(
    (await db.query("select id from course_assignment_submissions where is_draft = false"))
      .rowCount === 3,
    "the learner can resubmit after 24 hours",
  )

  // A certificate: pdf-lib draws on the template, PDFium renders the preview, Jimp encodes it.
  await page.goto(`${base}/course/${COURSE}/manage/participants`)
  await (await hydrated(page.getByRole("button", { name: "Generate certificate" }).first())).click()
  await page.getByLabel("Name on the certificate").fill("Ada Lovelace")
  await page.getByLabel("Hours of coursework").fill("12")
  await page.getByRole("button", { name: "Generate", exact: true }).click()
  await page.getByRole("button", { name: "Regenerate certificate" }).first().waitFor()
  const stored = [...fakes.state.objects.entries()]
  const pdf = stored.find(([key]) => key.endsWith(".pdf"))?.[1].body
  const jpeg = stored.find(([key]) => /\.jpe?g$/.test(key))?.[1].body
  check(
    pdf && new TextDecoder().decode(pdf.subarray(0, 5)) === "%PDF-",
    "the certificate's PDF is stored",
  )
  const preview = jpeg ? await Jimp.read(Buffer.from(jpeg)) : undefined
  check(preview && preview.width > 1000, `its ${preview?.width}px preview is rendered by PDFium`)

  // The AI tutor's reply, streamed from the fake model through the server.
  await page.goto(`${base}/course/${COURSE}`)
  const message = page.getByLabel("Message AI Tutor")
  const open = page.getByRole("button", { name: "Ask AI Tutor" }).first()
  // Desktop layouts open the panel by default, hiding the button that opens it.
  await hydrated(message.or(open).first())
  if (!(await message.isVisible())) await open.click()
  await (await hydrated(message)).fill("What is a list in Python?")
  await page.getByRole("button", { name: "Send" }).click()
  await page.getByText(FAKE_TUTOR_REPLY).waitFor({ timeout: 40_000 })
  const tutorRequest = fakes.state.openaiRequests.find((body) => body.stream)
  check(tutorRequest, "the AI tutor streams the model's reply, after 11 quiet seconds")

  // Stripe's client, with a key Stripe refuses: the failure is Stripe's answer, not a crash.
  await page.goto(`${base}/pricing`)
  await page.waitForLoadState("networkidle")
  check((await page.title()).length > 0, "the pricing page renders with Stripe billing on")

  check(
    errors.length === 0,
    `no errors in the browser${errors.length ? `: ${errors.join("; ")}` : ""}`,
  )
  console.log(
    `Memory: ${Math.round(Number(Bun.spawnSync(["ps", "-o", "rss=", "-p", String(server.pid)]).stdout.toString()) / 1024)} MB RSS`,
  )
} catch (error) {
  // What the page showed, to see why.
  await page?.screenshot({ path: "integration-failure.png", fullPage: true }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  server.kill()
  await server.exited
  await db.end()
  await fakes.stop()
}
console.log("All good")

/**
 * A control once React has hydrated it. Before then the page is only the server's HTML, where a
 * click does nothing and a typed value is lost when React takes over (as on a slow CI runner).
 */
async function hydrated(locator: Locator): Promise<Locator> {
  await locator.waitFor()
  // React keeps each hydrated element's props on it, under a key like `__reactProps$…`.
  await locator
    .page()
    .waitForFunction(
      (element) => !!element && Object.keys(element).some((key) => key.startsWith("__reactProps$")),
      await locator.elementHandle(),
    )
  return locator
}

async function signIn(page: Page) {
  await page.goto(`${base}/login`)
  await (await hydrated(page.getByLabel("Email"))).fill(EMAIL)
  await page.getByRole("button", { name: "Continue with Email" }).click()
  await page.waitForURL(/\/login\/verify/)
  const email = fakes.state.emails.at(-1)
  const code = /\b(\d{6})\b/.exec(email?.text ?? "")?.[1]
  check(
    email?.to.includes(EMAIL) && code,
    `the sign-in email is rendered and sent: "${email?.subject}"`,
  )
  const { rows: attempts } = await db.query(
    "select code_hash from email_account_attempts where email = $1 order by id desc limit 1",
    [EMAIL],
  )
  check(
    attempts[0]?.code_hash ===
      createHmac("sha256", "integration-hash-secret").update(code).digest("hex"),
    "verification codes use the imported database hash key",
  )
  await page
    .locator("input[autocomplete='one-time-code'], input[data-input-otp]")
    .first()
    .fill(code)
  const name = page.getByLabel("Full name")
  if (await name.isVisible()) await name.fill("Ada Lovelace")
  await page.getByRole("button", { name: "Verify" }).click()
  await page.waitForURL((url) => !url.pathname.startsWith("/login"))
  const cookies = await page.context().cookies()
  check(
    cookies.some((cookie) => cookie.name === "AUTH_TOKEN"),
    "signing in with the code works",
  )
}

/** A published course with a lesson and a certificate template, and the integrations on. */
async function seed(client: pg.Client) {
  const integrations = {
    objectStorage: {
      enabled: true,
      endpoint: fakes.url,
      region: "auto",
      accessKeyId: "fake",
      secretAccessKey: "fake",
      bucket: "swiftace-test",
    },
    notebookPreview: { enabled: true, url: `http://127.0.0.1:${PREVIEW_PORT}` },
    googleLogin: { enabled: false, clientId: "", clientSecret: "" },
    githubLogin: { enabled: false, clientId: "", clientSecret: "" },
    billing: {
      enabled: true,
      stripeSecretKey: "sk_test_integration_not_a_real_key",
      stripeWebhookSecret: "whsec_integration",
      monthlyPriceId: "price_monthly",
      annualPriceId: "price_annual",
    },
    turnstile: { enabled: false, siteKey: "", secretKey: "" },
    posthog: { enabled: false, projectToken: "", host: "https://us.i.posthog.com" },
    openai: { enabled: true, apiKey: "sk-integration-fake" },
  }
  for (const [section, data] of Object.entries({ integrations, aiTutor: { enabled: true } })) {
    await client.query(
      "insert into site_config (section, data) values ($1, $2) on conflict (section) do update set data = site_config.data || excluded.data",
      [section, JSON.stringify(data)],
    )
  }
  const { rows } = await client.query<{ id: number }>(
    `insert into accounts (created_at, updated_at, name, username, email, is_admin, flagged_as_spammer)
     values (now(), now(), 'Course Owner', 'owner', 'owner@example.com', true, false) returning id`,
  )
  const ownerId = rows[0]!.id
  const course = await client.query<{ id: number }>(
    `insert into courses (created_at, updated_at, owner_id, name, title, short_description, published, visibility,
       certificate_template, offers_certificate, is_paid, deleted, sections)
     values (now(), now(), $1, $2, 'Integration Course', 'A course for the integration test', true, 'PUBLIC',
       $3, true, false, false, '["first-lesson","notebook-review"]') returning id`,
    [ownerId, COURSE, `${fakes.url}/certificate-template.pdf`],
  )
  await client.query(
    `insert into course_sections (created_at, updated_at, course_id, slug, title, section_type, deleted, visibility)
     values (now(), now(), $1, 'first-lesson', 'First Lesson', 'LESSON', false, 'PUBLIC')`,
    [course.rows[0]!.id],
  )
  await client.query(
    `insert into course_sections (course_id,slug,title,section_type,visibility,allow_draft,submission_requirements)
     values ($1,'notebook-review','Notebook Review','ASSIGNMENT','VISIBLE',true,$2)`,
    [
      course.rows[0]!.id,
      JSON.stringify([
        { id: "notebook", title: "Notebook link", required: true, validation: "URL" },
      ]),
    ],
  )
}
