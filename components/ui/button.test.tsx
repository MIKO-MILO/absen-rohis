import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import { Button } from "@/components/ui/button"

describe("<Button />", () => {
  it("merender teks anaknya", () => {
    render(<Button>Simpan</Button>)
    expect(screen.getByRole("button", { name: "Simpan" })).toBeInTheDocument()
  })

  it("memiliki type='button' secara default", () => {
    render(<Button>Klik</Button>)
    expect(screen.getByRole("button")).toHaveAttribute("type", "button")
  })

  it("menandai variant & size lewat data attribute", () => {
    render(
      <Button variant="destructive" size="lg">
        Hapus
      </Button>
    )
    const btn = screen.getByRole("button")
    expect(btn).toHaveAttribute("data-variant", "destructive")
    expect(btn).toHaveAttribute("data-size", "lg")
  })

  it("menggabungkan className kustom", () => {
    render(<Button className="custom-class">X</Button>)
    expect(screen.getByRole("button")).toHaveClass("custom-class")
  })
})
