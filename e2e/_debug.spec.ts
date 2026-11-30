import { test } from "@playwright/test"

test("debug: muat halaman login & tangkap error", async ({ page }) => {
  page.on("console", (m) => console.log("CONSOLE:", m.type(), m.text()))
  page.on("pageerror", (e) => console.log("PAGEERROR:", e.message))

  const resp = await page.goto("/", {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  })
  console.log("STATUS:", resp?.status())

  await page.waitForTimeout(20_000)

  const html = await page.content()
  console.log("HTML_LEN:", html.length)
  console.log("HAS_MASUK:", html.includes("Masuk Akun"))
  console.log("HAS_MEMUAT:", html.includes("Memuat"))
  console.log("SNIPPET:", html.slice(0, 800))
})
