/** @type {import('next').NextConfig} */
const nextConfig = {
  allowedDevOrigins: [
    "probiotic-dad-suggest.ngrok-free.dev",
    "127.0.0.1",
    "localhost",
  ],

  async headers() {
    return [
      {
        // Terapkan ke semua route
        source: "/(.*)",
        headers: [
          {
            // Izinkan akses kamera (diperlukan iOS Safari)
            key: "Permissions-Policy",
            value: "camera=*, microphone=()",
          },
          // Pastikan koneksi selalu secure (iOS butuh HTTPS untuk kamera)
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
              "worker-src 'self' blob:",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: blob:",
              "media-src 'self' blob:",
              "connect-src 'self'",
              "font-src 'self' data:",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
        ],
      },
      {
        // Khusus halaman scan — pastikan tidak di-cache agar stream segar
        source: "/user/scan",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, must-revalidate",
          },
        ],
      },
    ]
  },
}

export default nextConfig
