/**
 * lib/supabaseClient.ts
 * Setelah migrasi ke MySQL, semua query yang dulunya lewat supabase client-side
 * harus lewat API route. File ini di-export sebagai stub agar tidak break import.
 *
 * Route yang dulunya import `supabase` dari sini sudah diganti ke createClient()
 * dari supabaseServer.ts (server-side only).
 */

// Stub object agar import lama tidak error sebelum semua route diupdate.
// Jangan gunakan ini untuk query baru.
export const supabase = {
  from: () => {
    throw new Error(
      "[supabaseClient] Jangan gunakan supabase client langsung. Gunakan createClient() dari lib/supabaseServer.ts di API routes."
    )
  },
}
