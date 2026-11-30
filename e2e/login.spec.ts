import { test, expect } from "@playwright/test"

// Catatan: spec ini sengaja hanya menguji hal yang TIDAK butuh database,
// sehingga bisa jalan walau MySQL sedang offline.

test.describe("Halaman login", () => {
  // Halaman menampilkan "Memuat..." sambil memeriksa sesi; tunggu form muncul.
  async function gotoLogin(page: import("@playwright/test").Page) {
    await page.goto("/")
    await expect(page.getByRole("heading", { name: "Masuk Akun" })).toBeVisible({
      timeout: 30_000,
    })
  }

  test("menampilkan form login dengan elemen utama", async ({ page }) => {
    await gotoLogin(page)
    await expect(page.getByLabel("Username / Email / NIS")).toBeVisible()
    await expect(page.getByLabel("Password")).toBeVisible()
    await expect(page.getByRole("button", { name: "Masuk" })).toBeVisible()
  })

  test("menampilkan error validasi saat submit kosong", async ({ page }) => {
    await gotoLogin(page)
    await page.getByRole("button", { name: "Masuk" }).click()
    await expect(
      page.getByText("Username/Email/NIS dan password wajib diisi.")
    ).toBeVisible()
  })

  test("tombol mata mengubah visibilitas password", async ({ page }) => {
    await gotoLogin(page)
    const password = page.getByLabel("Password")
    await expect(password).toHaveAttribute("type", "password")

    await page.locator("#password + button").click()
    await expect(password).toHaveAttribute("type", "text")

    await page.locator("#password + button").click()
    await expect(password).toHaveAttribute("type", "password")
  })

  test("judul tab & brand tampil", async ({ page }) => {
    await gotoLogin(page)
    await expect(
      page.getByRole("heading", { name: "Absen Rohis" })
    ).toBeVisible()
  })
})
