import { NextResponse, type NextRequest } from "next/server"

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

/**
 * Validates Origin / Referer on state-changing API requests to prevent CSRF.
 * Returns a 403 NextResponse if the request is cross-origin or missing origin headers,
 * or null if the request is allowed.
 */
export function verifyCsrfOrigin(request: NextRequest): NextResponse | null {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
    return null
  }

  // Non-cookie machine-to-machine requests (e.g. cron with Bearer token) are exempt
  const authHeader = request.headers.get("authorization")
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return null
  }

  const expectedHost =
    (process.env.TRUST_PROXY === "true"
      ? request.headers.get("x-forwarded-host")
      : null) ||
    request.headers.get("host") ||
    request.nextUrl.host

  const originHeader = request.headers.get("origin")
  const refererHeader = request.headers.get("referer")

  let sourceHost: string | null = null
  if (originHeader) {
    try {
      sourceHost = new URL(originHeader).host
    } catch {
      return NextResponse.json(
        { error: "Forbidden: Invalid Origin header" },
        { status: 403 }
      )
    }
  } else if (refererHeader) {
    try {
      sourceHost = new URL(refererHeader).host
    } catch {
      return NextResponse.json(
        { error: "Forbidden: Invalid Referer header" },
        { status: 403 }
      )
    }
  }

  if (!sourceHost) {
    return NextResponse.json(
      { error: "Forbidden: Missing Origin or Referer" },
      { status: 403 }
    )
  }

  if (sourceHost !== expectedHost) {
    return NextResponse.json(
      { error: "Forbidden: Cross-origin request blocked" },
      { status: 403 }
    )
  }

  return null
}
