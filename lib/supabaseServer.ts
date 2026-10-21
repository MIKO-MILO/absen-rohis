/**
 * lib/supabaseServer.ts
 * MySQL adapter yang meniru interface Supabase client.
 *
 * createClient()        → anon-equivalent (semua query biasa)
 * createServiceClient() → service-role-equivalent (bypass, sama saja di MySQL)
 *
 * Builder mendukung: from / select / eq / neq / or / ilike / in / gte / lte /
 *   gt / lt / order / limit / range / maybeSingle / single / insert / update /
 *   delete / upsert / rpc / count (head)
 */

import { getPool } from "./db"

type DbPool = ReturnType<typeof getPool>
type DbExecuteValues = NonNullable<Parameters<DbPool["execute"]>[1]>
type Row = Record<string, unknown>

// ─── Types ────────────────────────────────────────────────────────────────────
export type SupabaseServerClient = ReturnType<typeof buildClient>
export type SupabaseServiceClient = ReturnType<typeof buildClient>

interface QueryResult<T> {
  data: T | null
  error: {
    message: string
    code?: string
    details?: string
    hint?: string
  } | null
  count?: number | null
}

// ─── Column parser ────────────────────────────────────────────────────────────
// Mengubah "id, nama, kelas, users ( nama, nis )" menjadi kolom flat dan join info.
interface ParsedColumns {
  mainCols: string[] // kolom dari tabel utama
  joins: JoinDef[] // relasi yang perlu LEFT JOIN
}

interface JoinDef {
  relation: string // e.g. "users"
  alias: string // prefix pada hasil, e.g. "users"
  cols: string[] // kolom dari relasi
}

/** Tabel → kolom FK yang dipakai untuk JOIN */
const RELATION_FK: Record<string, { fk: string; pk: string }> = {
  users: { fk: "user_id", pk: "id" },
  panitia: { fk: "panitia_id", pk: "id" },
  admin: { fk: "admin_id", pk: "id" },
}

// ISO datetime regex: YYYY-MM-DDTHH:MM:SS(.sss)(Z|+HH:MM|-HH:MM)
// MySQL DATETIME/TIMESTAMP hanya menerima 'YYYY-MM-DD HH:MM:SS', bukan ISO.
const ISO_DATETIME_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/

/**
 * Normalisasi nilai untuk kolom MySQL datetime/timestamp.
 * Date instance dan ISO datetime string dikonversi ke 'YYYY-MM-DD HH:MM:SS'.
 * Nilai lain dikembalikan apa adanya.
 */
function normalizeDbValue(value: unknown): unknown {
  if (value instanceof Date) {
    // MySQL DATETIME di proyek ini menggunakan WIB (UTC+7).
    // Tambahkan offset 7 jam sebelum konversi ke string 'YYYY-MM-DD HH:MM:SS'.
    const wib = new Date(value.getTime() + 7 * 60 * 60 * 1000)
    return wib.toISOString().slice(0, 19).replace("T", " ")
  }
  if (typeof value === "string") {
    const m = value.match(ISO_DATETIME_RE)
    if (m) {
      // Jika string ISO memiliki penanda timezone (Z atau offset),
      // parse menjadi Date dulu agar offset 7 jam bisa diterapkan secara konsisten.
      const hasTz = m[4] !== undefined
      if (hasTz) {
        const d = new Date(value)
        const wib = new Date(d.getTime() + 7 * 60 * 60 * 1000)
        return wib.toISOString().slice(0, 19).replace("T", " ")
      }
      return `${m[1]} ${m[2]}`
    }
  }
  return value
}

function parseColumns(selectStr: string, mainTable: string): ParsedColumns {
  // Hapus newline & spasi berlebih
  const clean = selectStr.replace(/\s+/g, " ").trim()

  const mainCols: string[] = []
  const joins: JoinDef[] = []

  // Pisahkan per koma, perhatikan bagian dalam kurung
  const parts: string[] = []
  let depth = 0
  let buf = ""
  for (const ch of clean) {
    if (ch === "(") depth++
    if (ch === ")") depth--
    if (ch === "," && depth === 0) {
      parts.push(buf.trim())
      buf = ""
    } else {
      buf += ch
    }
  }
  if (buf.trim()) parts.push(buf.trim())

  for (const part of parts) {
    // Dukung sintaks Supabase: "relation ( col1, col2 )" atau
    // "relation:fk_column ( col1, col2 )".
    // Nama properti hasil = bagian sebelum ':' (relation).
    const m = part.match(/^([\w]+)(?::[\w]+)?\s*\(([^)]+)\)$/)
    if (m) {
      const relation = m[1].trim()
      const cols = m[2]
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
      joins.push({ relation, alias: relation, cols })
    } else {
      // Bisa "id" atau "*"
      const col = part.trim()
      if (col) mainCols.push(col)
    }
  }

  void mainTable
  return { mainCols, joins }
}

/** Bangun SELECT sql dan kumpulkan kolom yg butuh LEFT JOIN */
function buildSelectSQL(
  table: string,
  selectStr: string,
  headOnly: boolean
): { sql: string; joinClauses: string[]; joinedRelations: JoinDef[] } {
  if (headOnly) {
    return {
      sql: `SELECT COUNT(*) AS \`__count\``,
      joinClauses: [],
      joinedRelations: [],
    }
  }

  const { mainCols, joins } = parseColumns(selectStr, table)

  const selectParts: string[] = []

  // Kolom tabel utama
  if (mainCols.includes("*") || mainCols.length === 0) {
    selectParts.push(`\`${table}\`.*`)
  } else {
    for (const col of mainCols) {
      if (col === "*") {
        selectParts.push(`\`${table}\`.*`)
      } else {
        selectParts.push(`\`${table}\`.\`${col}\``)
      }
    }
  }

  const joinClauses: string[] = []
  for (const j of joins) {
    const fkInfo = RELATION_FK[j.relation]
    if (!fkInfo) continue // skip relasi tidak dikenal

    // Kolom joined
    for (const col of j.cols) {
      selectParts.push(`\`${j.relation}\`.\`${col}\` AS \`${j.alias}__${col}\``)
    }

    joinClauses.push(
      `LEFT JOIN \`${j.relation}\` ON \`${table}\`.\`${fkInfo.fk}\` = \`${j.relation}\`.\`${fkInfo.pk}\``
    )
  }

  return {
    sql: `SELECT ${selectParts.join(", ")}`,
    joinClauses,
    joinedRelations: joins,
  }
}

/** Rekonstruksi baris flat MySQL menjadi nested object seperti Supabase. */
function nestJoinedRows(rows: Row[], joins: JoinDef[]): Row[] {
  if (joins.length === 0) return rows
  return rows.map((row) => {
    const result: Row = {}
    const relationData: Record<string, Row> = {}

    for (const [key, val] of Object.entries(row)) {
      let matched = false
      for (const j of joins) {
        const prefix = `${j.alias}__`
        if (key.startsWith(prefix)) {
          const colName = key.slice(prefix.length)
          if (!relationData[j.alias]) relationData[j.alias] = {}
          relationData[j.alias][colName] = val
          matched = true
          break
        }
      }
      if (!matched) result[key] = val
    }

    for (const j of joins) {
      const data = relationData[j.alias]
      // Jika semua kolom null → relasi tidak ada
      if (data && Object.values(data).some((v) => v !== null)) {
        result[j.alias] = data
      } else {
        result[j.alias] = null
      }
    }

    return result
  })
}

// ─── OR clause parser ─────────────────────────────────────────────────────────
// Format Supabase: "nama.ilike.%x%,nis.ilike.%x%" atau "action.ilike.%x%,description.ilike.%x%"
// juga format "col.eq.val"
interface OrClause {
  col: string
  op: string
  val: string
}

function parseOrClauses(orStr: string): OrClause[] {
  const result: OrClause[] = []
  // Pisah dengan koma, tapi hanya di luar kurung (jaga-jaga)
  const parts = orStr.split(",")
  for (const part of parts) {
    const trimmed = part.trim()
    // format: col.op.value  — value bisa mengandung titik
    const dotIdx = trimmed.indexOf(".")
    if (dotIdx === -1) continue
    const col = trimmed.slice(0, dotIdx)
    const rest = trimmed.slice(dotIdx + 1)
    const dotIdx2 = rest.indexOf(".")
    if (dotIdx2 === -1) continue
    const op = rest.slice(0, dotIdx2)
    const val = rest.slice(dotIdx2 + 1)
    result.push({ col, op, val })
  }
  return result
}

// ─── Query Builder ────────────────────────────────────────────────────────────
type CountMode = "exact" | "planned" | "estimated"

interface SelectOptions {
  count?: CountMode
  head?: boolean
}

interface OrderOpt {
  ascending: boolean
  nullsFirst?: boolean
}
interface UpsertOpt {
  onConflict?: string
  ignoreDuplicates?: boolean
}

function buildClient() {
  function from(table: string) {
    return new QueryBuilder(table)
  }

  /** RPC handler — map ke stored procedure atau fungsi custom */
  async function rpc(
    fnName: string,
    params?: Record<string, unknown>
  ): Promise<QueryResult<unknown>> {
    try {
      const pool = getPool()
      // Map RPC nama ke implementasi MySQL
      if (fnName === "upsert_request_metrics") {
        return await rpcUpsertRequestMetrics(params ?? {})
      }
      if (fnName === "cleanup_system_monitoring") {
        return await rpcCleanupSystemMonitoring(params ?? {})
      }
      if (fnName === "get_active_alerts_metrics") {
        return await rpcGetActiveAlertsMetrics(pool, params ?? {})
      }
      // cron_try_claim_lock ditangani langsung di cost-guard.ts
      console.warn(`[DB] rpc "${fnName}" tidak diimplementasikan`)
      return {
        data: null,
        error: { message: `RPC ${fnName} tidak diimplementasikan` },
      }
    } catch (err) {
      return { data: null, error: { message: String(err) } }
    }
  }

  return { from, rpc }
}

// ─── Query Builder class ───────────────────────────────────────────────────────
class QueryBuilder {
  private table: string
  private _select: string = "*"
  private _selectOpts: SelectOptions = {}
  private _where: string[] = []
  private _params: unknown[] = []
  private _orderBy: string[] = []
  private _limit: number | null = null
  private _offset: number | null = null
  private _rangeFrom: number | null = null
  private _rangeTo: number | null = null
  private _joins: JoinDef[] = []
  private _mode: "select" | "insert" | "update" | "delete" | "upsert" = "select"
  private _insertData: Row | Row[] | null = null
  private _updateData: Row | null = null
  private _upsertOpt: UpsertOpt = {}
  private _returning: string = "*"

  constructor(table: string) {
    this.table = table
  }

  // ── SELECT ──────────────────────────────────────────────────────────────────
  select(columns: string = "*", opts: SelectOptions = {}): this {
    this._select = columns
    this._selectOpts = opts
    // Jangan timpa mode mutasi (insert/update/delete/upsert).
    // Dalam konteks Supabase, .select() setelah mutasi berfungsi sebagai RETURNING clause.
    if (
      this._mode !== "insert" &&
      this._mode !== "update" &&
      this._mode !== "delete" &&
      this._mode !== "upsert"
    ) {
      this._mode = "select"
    }
    return this
  }

  // ── INSERT ──────────────────────────────────────────────────────────────────
  insert(data: Row | Row[]): this {
    this._mode = "insert"
    this._insertData = data
    return this
  }

  // ── UPDATE ──────────────────────────────────────────────────────────────────
  update(data: Row): this {
    this._mode = "update"
    this._updateData = data
    return this
  }

  // ── DELETE ──────────────────────────────────────────────────────────────────
  delete(): this {
    this._mode = "delete"
    return this
  }

  // ── UPSERT ──────────────────────────────────────────────────────────────────
  upsert(data: Row | Row[], opts: UpsertOpt = {}): this {
    this._mode = "upsert"
    this._insertData = data
    this._upsertOpt = opts
    return this
  }

  // ── Returning (chainable after insert/update) ────────────────────────────────
  select_returning(cols: string = "*"): this {
    this._returning = cols
    return this
  }

  // ── WHERE conditions ─────────────────────────────────────────────────────────
  eq(col: string, val: unknown): this {
    this._where.push(`\`${this.table}\`.\`${col}\` = ?`)
    this._params.push(val)
    return this
  }

  neq(col: string, val: unknown): this {
    this._where.push(`\`${this.table}\`.\`${col}\` != ?`)
    this._params.push(val)
    return this
  }

  gt(col: string, val: unknown): this {
    this._where.push(`\`${this.table}\`.\`${col}\` > ?`)
    this._params.push(val)
    return this
  }

  gte(col: string, val: unknown): this {
    this._where.push(`\`${this.table}\`.\`${col}\` >= ?`)
    this._params.push(val)
    return this
  }

  lt(col: string, val: unknown): this {
    this._where.push(`\`${this.table}\`.\`${col}\` < ?`)
    this._params.push(val)
    return this
  }

  lte(col: string, val: unknown): this {
    this._where.push(`\`${this.table}\`.\`${col}\` <= ?`)
    this._params.push(val)
    return this
  }

  ilike(col: string, pattern: string): this {
    // MySQL LIKE sudah case-insensitive by default pada utf8mb4_general_ci
    this._where.push(`\`${this.table}\`.\`${col}\` LIKE ?`)
    this._params.push(pattern)
    return this
  }

  in(col: string, vals: unknown[]): this {
    if (vals.length === 0) {
      this._where.push("1 = 0") // no match
      return this
    }
    const placeholders = vals.map(() => "?").join(", ")
    this._where.push(`\`${this.table}\`.\`${col}\` IN (${placeholders})`)
    this._params.push(...vals)
    return this
  }

  /** Format Supabase: "col.op.val,col2.op2.val2" atau "col.ilike.%x%,col2.ilike.%x%" */
  or(clause: string): this {
    const parts = parseOrClauses(clause)
    if (parts.length === 0) return this

    const ors: string[] = []
    for (const { col, op, val } of parts) {
      // Support joined relation: "admin.nama.ilike.%x%"
      // col bisa "col" atau "relation.col" (Supabase nested filter)
      const dotIdx = col.indexOf(".")
      if (dotIdx !== -1) {
        const rel = col.slice(0, dotIdx)
        const relCol = col.slice(dotIdx + 1)
        if (op === "ilike") {
          ors.push(`\`${rel}\`.\`${relCol}\` LIKE ?`)
          this._params.push(val)
        } else if (op === "eq") {
          ors.push(`\`${rel}\`.\`${relCol}\` = ?`)
          this._params.push(val)
        } else {
          ors.push(`\`${rel}\`.\`${relCol}\` LIKE ?`)
          this._params.push(val)
        }
      } else {
        if (op === "ilike") {
          ors.push(`\`${this.table}\`.\`${col}\` LIKE ?`)
          this._params.push(val)
        } else if (op === "eq") {
          ors.push(`\`${this.table}\`.\`${col}\` = ?`)
          this._params.push(val)
        } else if (op === "neq") {
          ors.push(`\`${this.table}\`.\`${col}\` != ?`)
          this._params.push(val)
        } else {
          // fallback ke LIKE
          ors.push(`\`${this.table}\`.\`${col}\` LIKE ?`)
          this._params.push(val)
        }
      }
    }
    this._where.push(`(${ors.join(" OR ")})`)
    return this
  }

  // ── ORDER ────────────────────────────────────────────────────────────────────
  order(col: string, opts: OrderOpt = { ascending: true }): this {
    const dir = opts.ascending ? "ASC" : "DESC"
    this._orderBy.push(`\`${this.table}\`.\`${col}\` ${dir}`)
    return this
  }

  // ── LIMIT / RANGE ────────────────────────────────────────────────────────────
  limit(n: number): this {
    this._limit = n
    return this
  }

  /** range(from, to) → LIMIT to-from+1 OFFSET from */
  range(from: number, to: number): this {
    this._rangeFrom = from
    this._rangeTo = to
    return this
  }

  // ── Terminator: execute ───────────────────────────────────────────────────────
  // Mengembalikan Promise<QueryResult> secara implicit saat di-await
  //
  then<TResult1 = QueryResult<Row[]>, TResult2 = never>(
    onfulfilled?:
      | ((value: QueryResult<Row[]>) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return (this._execute() as Promise<QueryResult<Row[]>>).then(
      onfulfilled,
      onrejected
    )
  }

  // ── Terminators ──────────────────────────────────────────────────────────────
  async maybeSingle(): Promise<QueryResult<Row | null>> {
    this._limit = 1
    const result = await this._execute()
    if (result.error) return { data: null, error: result.error }
    const rows = result.data as Row[] | null
    return { data: rows && rows.length > 0 ? rows[0] : null, error: null }
  }

  async single(): Promise<QueryResult<Row>> {
    this._limit = 1
    const result = await this._execute()
    if (result.error)
      return { data: null as unknown as Row, error: result.error }
    const rows = result.data as Row[] | null
    if (!rows || rows.length === 0) {
      return {
        data: null as unknown as Row,
        error: { message: "No rows returned", code: "PGRST116" },
      }
    }
    return { data: rows[0], error: null }
  }

  // ── Internal execute ──────────────────────────────────────────────────────────
  private async _execute(): Promise<QueryResult<unknown>> {
    try {
      //
      const pool = getPool()

      // Normalisasi params WHERE (Date/ISO string → MySQL datetime)
      this._params = this._params.map((p) => normalizeDbValue(p))

      if (this._mode === "insert") {
        return this._execInsert(pool)
      }
      if (this._mode === "update") {
        return this._execUpdate(pool)
      }
      if (this._mode === "delete") {
        return this._execDelete(pool)
      }
      if (this._mode === "upsert") {
        return this._execUpsert(pool)
      }
      return this._execSelect(pool)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[DB] ${this._mode} ${this.table} error:`, msg)
      return { data: null, error: { message: msg } }
    }
  }

  // ── SELECT exec ───────────────────────────────────────────────────────────────
  //
  private async _execSelect(pool: DbPool): Promise<QueryResult<unknown>> {
    const headOnly = this._selectOpts.head === true
    const needsCount = !!this._selectOpts.count

    const {
      sql: selectSQL,
      joinClauses,
      joinedRelations,
    } = buildSelectSQL(this.table, this._select, headOnly)
    this._joins = joinedRelations

    const whereSql =
      this._where.length > 0 ? `WHERE ${this._where.join(" AND ")}` : ""
    const joinSql = joinClauses.join(" ")
    const orderSql =
      this._orderBy.length > 0 ? `ORDER BY ${this._orderBy.join(", ")}` : ""

    let limitSql = ""
    if (this._rangeFrom !== null && this._rangeTo !== null) {
      const count = this._rangeTo - this._rangeFrom + 1
      limitSql = `LIMIT ${count} OFFSET ${this._rangeFrom}`
    } else if (this._limit !== null) {
      limitSql = `LIMIT ${this._limit}`
    }

    const sql = [
      `${selectSQL}`,
      `FROM \`${this.table}\``,
      joinSql,
      whereSql,
      orderSql,
      limitSql,
    ]
      .filter(Boolean)
      .join(" ")

    const [rows] = await pool.execute(sql, this._params as DbExecuteValues)

    if (headOnly) {
      const countRow = (rows as Row[])[0]
      const count = Number(countRow?.__count ?? 0)
      return { data: null, error: null, count }
    }

    if (needsCount) {
      // Hitung total untuk paginasi
      const countSql = [
        `SELECT COUNT(*) AS \`__count\``,
        `FROM \`${this.table}\``,
        joinSql,
        whereSql,
      ]
        .filter(Boolean)
        .join(" ")
      const [countRows] = await pool.execute(
        countSql,
        this._params as DbExecuteValues
      )
      const total = Number((countRows as Row[])[0]?.__count ?? 0)
      const nested = nestJoinedRows(rows as Row[], this._joins)
      return { data: nested, error: null, count: total }
    }

    const nested = nestJoinedRows(rows as Row[], this._joins)
    return { data: nested, error: null }
  }

  // ── INSERT exec ───────────────────────────────────────────────────────────────
  //
  private async _execInsert(pool: DbPool): Promise<QueryResult<unknown>> {
    const rows = Array.isArray(this._insertData)
      ? this._insertData
      : [this._insertData!]
    if (rows.length === 0) return { data: [], error: null }

    const keys = Object.keys(rows[0])
    const cols = keys.map((k) => `\`${k}\``).join(", ")
    const placeholders = rows
      .map(() => `(${keys.map(() => "?").join(", ")})`)
      .join(", ")
    const values = rows.flatMap((r) =>
      keys.map((k) => normalizeDbValue(r[k] ?? null))
    )

    const sql = `INSERT INTO \`${this.table}\` (${cols}) VALUES ${placeholders}`
    const [result] = (await pool.execute(sql, values as DbExecuteValues)) as [
      import("mysql2").ResultSetHeader,
      unknown,
    ]
    // Fetch inserted rows
    const insertId = result.insertId
    const affectedRows = result.affectedRows ?? 1
    const ids = Array.from({ length: affectedRows }, (_, i) => insertId + i)
    const whereSql = `WHERE \`${this.table}\`.\`id\` IN (${ids.map(() => "?").join(", ")})`
    return this._fetchReturning(pool, whereSql, ids)
  }

  // ── UPDATE exec ───────────────────────────────────────────────────────────────
  //
  private async _execUpdate(pool: DbPool): Promise<QueryResult<unknown>> {
    if (!this._updateData)
      return { data: null, error: { message: "No update data" } }

    const keys = Object.keys(this._updateData)
    if (keys.length === 0)
      return { data: null, error: { message: "Update data kosong" } }

    const setClauses = keys.map((k) => `\`${k}\` = ?`).join(", ")
    const setValues = keys.map((k) =>
      normalizeDbValue(this._updateData![k] ?? null)
    )

    const whereSql =
      this._where.length > 0 ? `WHERE ${this._where.join(" AND ")}` : ""
    const sql = `UPDATE \`${this.table}\` SET ${setClauses} ${whereSql}`

    await pool.execute(sql, [...setValues, ...this._params] as DbExecuteValues)

    // Fetch updated rows (RETURNING via .select())
    return this._fetchReturning(pool, whereSql, this._params)
  }

  // ── DELETE exec ───────────────────────────────────────────────────────────────
  private async _execDelete(pool: DbPool): Promise<QueryResult<unknown>> {
    const whereSql =
      this._where.length > 0 ? `WHERE ${this._where.join(" AND ")}` : ""
    // Ambil baris yang akan dihapus DULU (untuk mendukung RETURNING via .select())
    const returning = await this._fetchReturning(pool, whereSql, this._params)
    const sql = `DELETE FROM \`${this.table}\` ${whereSql}`
    await pool.execute(sql, this._params as DbExecuteValues)
    return returning
  }

  // ── RETURNING helper (dipakai insert/update/delete untuk .select()) ───────────
  private async _fetchReturning(
    pool: DbPool,
    whereSql: string,
    params: unknown[]
  ): Promise<QueryResult<unknown>> {
    const {
      sql: selectSQL,
      joinClauses,
      joinedRelations,
    } = buildSelectSQL(this.table, this._select, false)
    this._joins = joinedRelations
    const joinSql = joinClauses.join(" ")
    const sql = [selectSQL, `FROM \`${this.table}\``, joinSql, whereSql]
      .filter(Boolean)
      .join(" ")
    const [rows] = await pool.execute(sql, params as DbExecuteValues)
    const nested = nestJoinedRows(rows as Row[], this._joins)
    return { data: nested, error: null }
  }

  // ── UPSERT exec ───────────────────────────────────────────────────────────────
  private async _execUpsert(pool: DbPool): Promise<QueryResult<unknown>> {
    const rowsRaw = Array.isArray(this._insertData)
      ? this._insertData
      : [this._insertData!]
    if (rowsRaw.length === 0) return { data: [], error: null }

    const keys = Object.keys(rowsRaw[0])
    const cols = keys.map((k) => `\`${k}\``).join(", ")

    // Tentukan kolom yang diupdate saat conflict
    // onConflict bisa "user_id,tanggal" → kolom tersebut diabaikan dari UPDATE
    const conflictCols = new Set(
      (this._upsertOpt.onConflict ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
    )
    const updateKeys = this._upsertOpt.ignoreDuplicates
      ? []
      : keys.filter((k) => !conflictCols.has(k) && k !== "id")

    const updateClause =
      updateKeys.length > 0
        ? `ON DUPLICATE KEY UPDATE ${updateKeys.map((k) => `\`${k}\` = VALUES(\`${k}\`)`).join(", ")}`
        : `ON DUPLICATE KEY UPDATE \`id\` = \`id\`` // no-op

    const allValues: unknown[] = []
    const valuePlaceholders = rowsRaw.map((r) => {
      allValues.push(...keys.map((k) => normalizeDbValue(r[k] ?? null)))
      return `(${keys.map(() => "?").join(", ")})`
    })

    const sql = `INSERT INTO \`${this.table}\` (${cols}) VALUES ${valuePlaceholders.join(", ")} ${updateClause}`
    await pool.execute(sql, allValues as DbExecuteValues)

    return { data: null, error: null }
  }
}

// ─── RPC implementations ───────────────────────────────────────────────────────

async function rpcUpsertRequestMetrics(
  params: Record<string, unknown>
): Promise<QueryResult<null>> {
  try {
    const pool = getPool()
    const {
      p_bucket_date,
      p_bucket_hour,
      p_endpoint,
      p_method,
      p_inc_total,
      p_inc_success,
      p_inc_error,
      p_inc_rt,
    } = params

    const sql = `
      INSERT INTO \`request_metrics\`
        (bucket_date, bucket_hour, endpoint, method, total_requests, success_count, error_count, total_response_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        total_requests      = total_requests + VALUES(total_requests),
        success_count       = success_count  + VALUES(success_count),
        error_count         = error_count    + VALUES(error_count),
        total_response_time = total_response_time + VALUES(total_response_time),
        updated_at          = CURRENT_TIMESTAMP
    `
    await pool.execute(sql, [
      p_bucket_date,
      p_bucket_hour,
      p_endpoint,
      p_method,
      p_inc_total,
      p_inc_success,
      p_inc_error,
      p_inc_rt,
    ] as DbExecuteValues)
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: String(err) } }
  }
}

async function rpcCleanupSystemMonitoring(
  params: Record<string, unknown>
): Promise<QueryResult<number>> {
  try {
    //
    const pool = getPool()
    const retentionDays = Number(params.retention_days ?? 90)
    let total = 0

    const tables = ["request_metrics", "audit_logs"]
    for (const tbl of tables) {
      const col = tbl === "audit_logs" ? "created_at" : "bucket_date"
      const [res] = (await pool.execute(
        `DELETE FROM \`${tbl}\` WHERE \`${col}\` < DATE_SUB(CURDATE(), INTERVAL ? DAY)`,
        [retentionDays]
      )) as [import("mysql2").ResultSetHeader, unknown]
      total += res.affectedRows ?? 0
    }

    return { data: total, error: null }
  } catch (err) {
    return { data: null, error: { message: String(err) } }
  }
}

async function rpcGetActiveAlertsMetrics(
  pool: DbPool,
  params: Record<string, unknown>
): Promise<QueryResult<Row[]>> {
  try {
    const {
      p_start_date,
      p_end_date,
      p_start_hour,
      p_end_hour,
      p_is_same_day,
    } = params

    let sql = `
      SELECT
        endpoint,
        method,
        SUM(total_requests)      AS total_requests,
        SUM(error_count)         AS error_count,
        SUM(success_count)       AS success_count,
        SUM(total_response_time) AS total_response_time,
        CASE WHEN SUM(total_requests) > 0
          THEN (SUM(error_count) / SUM(total_requests)) * 100
          ELSE 0
        END AS error_rate,
        CASE WHEN SUM(total_requests) > 0
          THEN ROUND(SUM(total_response_time) / SUM(total_requests))
          ELSE 0
        END AS avg_response_time
      FROM \`request_metrics\`
      WHERE \`bucket_date\` BETWEEN ? AND ?
    `
    const queryParams: unknown[] = [p_start_date, p_end_date]

    if (p_is_same_day) {
      sql += ` AND \`bucket_hour\` BETWEEN ? AND ?`
      queryParams.push(p_start_hour, p_end_hour)
    }

    sql += ` GROUP BY endpoint, method`

    const [rows] = await pool.execute(sql, queryParams as DbExecuteValues)
    return { data: rows as Row[], error: null }
  } catch (err) {
    return { data: null, error: { message: String(err) } }
  }
}

// ─── Exported factory functions ────────────────────────────────────────────────

/** Equivalent to Supabase createClient() — untuk query biasa */
export async function createClient(): Promise<SupabaseServerClient> {
  return buildClient()
}

/** Equivalent to Supabase createServiceClient() — bypass RLS (sama saja di MySQL) */
export async function createServiceClient(): Promise<SupabaseServiceClient> {
  return buildClient()
}
