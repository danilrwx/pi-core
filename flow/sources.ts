// Read existing evidence only. The caller owns dispatch and external ID binding.
import { createHash } from 'node:crypto'
import { constants as fs, open, type FileHandle } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export type Outcome = 'unknown' | 'fail' | 'pass'
export type Observed = Record<string, unknown> & { conditions?: Record<string, Outcome> }
type Verdict = [outcome: Outcome, observed: Observed]
export type Observation = [...Verdict, source_ref: string]
export type EvidenceKey = {
  run_id: string
  contract_rev: number
  attempt: number
  candidate_ref: string | null
  check_id: string
  environment_ref: string
  external_id: string | number
}
type BoundKey = EvidenceKey & { candidate_ref: string }
export interface Check {
  id: string
  source: string
  environment_ref: string
  expected: string
  project?: string | number
  job?: string
  reviewer?: string
  scenario?: string
}
export type Policy = Partial<Check> & {
  base_url?: string
  token_env?: string
  receipt_dir?: string
  external_id?: string | number
}
export type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Row = Record<string, unknown>

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const limit = 256 * 1024
const keyFields = ['attempt', 'candidate_ref', 'check_id', 'contract_rev', 'environment_ref', 'external_id', 'run_id'] as const
const fields = new Map<string, (keyof Check)[]>([
  ['ci', ['project', 'job']], ['stand', []], ['human', ['reviewer']], ['local:junit', ['scenario']],
])

function requireEvidence(ok: unknown): asserts ok {
  if (!ok) throw new Error('invalid evidence')
}

export function admitted(check: Check, policy: Policy): boolean {
  const extra = fields.get(check?.source)
  if (!extra) return false
  const required: (keyof Check)[] = ['source', 'environment_ref', 'expected', ...extra]
  return required.every(field => {
    const value = policy?.[field]
    return value === check[field] && (typeof value === 'string' ? value.trim().length > 0 :
      field === 'project' && typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  })
}

function parseEvidence(bytes: Uint8Array): Row {
  requireEvidence(bytes.length <= limit)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const obj: unknown = JSON.parse(text)
  requireEvidence(isRow(obj))
  // JSON.parse validates syntax but silently overwrites duplicate object keys.
  const stack: Set<string>[] = []
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"(?:\s*:)?|[{}]/g)) {
    if (token === '{') stack.push(new Set())
    else if (token === '}') stack.pop()
    else if (token.endsWith(':')) {
      const key: string = JSON.parse(token.slice(0, -1))
      const keys = stack.at(-1)
      requireEvidence(keys && !keys.has(key))
      keys.add(key)
    }
  }
  return obj
}

async function gitlab(key: BoundKey, policy: Policy, timeout: number, fetchImpl: Fetch): Promise<Verdict> {
  const id = String(key.external_id)
  const project = String(policy.project)
  requireEvidence(typeof policy.base_url === 'string' && typeof policy.token_env === 'string')
  const origin = new URL(policy.base_url)
  requireEvidence(/^[1-9]\d{0,18}$/.test(id) && !['.', '..'].includes(project) &&
    origin.protocol === 'https:' && !origin.username && !origin.password &&
    origin.href === `${origin.origin}/` && timeout > 0 && Number.isFinite(timeout))
  const token = process.env[policy.token_env]
  requireEvidence(token)
  const url = `${origin.origin}/api/v4/projects/${encodeURIComponent(project)}/jobs/${id}`
  const response = await fetchImpl(url, {
    method: 'GET', headers: { 'PRIVATE-TOKEN': token }, redirect: 'error',
    signal: AbortSignal.timeout(Math.min(2147483647, Math.ceil(timeout * 1000))),
  })
  if (response.status !== 200 || response.redirected) {
    await response.body?.cancel()
    throw new Error('unavailable job')
  }
  requireEvidence(response.body)
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    requireEvidence(length <= limit)
    chunks.push(chunk)
  }
  const job = parseEvidence(Buffer.concat(chunks))
  const sha = key.candidate_ref.slice(4)
  const { pipeline = {}, status } = job
  requireEvidence(Number.isSafeInteger(job.id) && String(job.id) === id &&
    job.name === policy.job && isRow(job.commit) && job.commit.id === sha &&
    isRow(pipeline) &&
    (!Object.hasOwn(pipeline, 'sha') || pipeline.sha === sha))
  if (/^\d+$/.test(project)) requireEvidence(pipeline.project_id === project ||
    (Number.isSafeInteger(pipeline.project_id) && String(pipeline.project_id) === project))
  if (status === 'success') return ['pass', { status }]
  if (status === 'failed' && job.failure_reason === 'script_failure') {
    return ['fail', { status, failure_reason: 'script_failure' }]
  }
  return ['unknown', { reason: 'job_not_conclusive' }]
}

async function protectedStat(handle: FileHandle) {
  const info = await handle.stat()
  requireEvidence(process.geteuid && [0, process.geteuid()].includes(info.uid) && !(info.mode & 0o022))
  return info
}

export async function receipt(policy: Policy, key: EvidenceKey): Promise<Row> {
  const id = String(key.external_id)
  requireEvidence(typeof policy.receipt_dir === 'string' && isAbsolute(policy.receipt_dir) && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(id))
  const flags = fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK
  const parent = await open(policy.receipt_dir, flags | fs.O_DIRECTORY)
  try {
    await protectedStat(parent)
    // Node has no openat. On Linux, resolve relative to the verified directory FD.
    const file = await open(`/proc/self/fd/${parent.fd}/${id}.json`, flags)
    try {
      const info = await protectedStat(file)
      requireEvidence(info.isFile() && info.nlink === 1 && info.size <= limit)
      const bytes = Buffer.alloc(info.size + 1)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      requireEvidence(offset === info.size)
      const row = parseEvidence(bytes.subarray(0, offset))
      requireEvidence(isDeepStrictEqual(row.key, key) && row.source === policy.source && row.expected === policy.expected)
      return row
    } finally {
      await file.close()
    }
  } finally {
    await parent.close()
  }
}

function condition(value: unknown, expected = true): Outcome {
  if (typeof value !== 'boolean') return 'unknown'
  return value === expected ? 'pass' : 'fail'
}

function migration(row: Row, candidate: string): Verdict {
  const log = row.ownership
  const conditions: Record<string, Outcome> = {
    build: row.build_ref === candidate ? 'pass' : 'unknown',
    exclusive_handoff: 'unknown',
  }
  const sequence = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  if (isRow(log) && log.complete === true && sequence(log.source_stopped) && sequence(log.target_started)) {
    conditions.exclusive_handoff = condition(log.source_stopped < log.target_started)
  }
  const digests: unknown[] = []
  for (const phase of ['before', 'after']) {
    const snap = isRow(row[phase]) ? row[phase] : undefined
    digests.push(snap?.control_digest)
    conditions[`${phase}_guest_responds`] = condition(snap?.guest_responds)
    conditions[`${phase}_source_active`] = condition(snap?.source_active, phase === 'before')
    conditions[`${phase}_target_active`] = condition(snap?.target_active, phase === 'after')
  }
  conditions.control_unchanged = digests.every(d => typeof d === 'string' && /^sha256:[a-f0-9]{64}$/.test(d))
    ? condition(digests[0] === digests[1]) : 'unknown'
  conditions.cleanup = row.cleanup === 'complete' ? 'pass' : row.cleanup === 'failed' ? 'fail' : 'unknown'
  const values = Object.values(conditions)
  if (conditions.cleanup !== 'pass' || values.includes('unknown')) return ['unknown', { conditions }]
  return [values.includes('fail') ? 'fail' : 'pass', { conditions }]
}

async function local(key: BoundKey, policy: Policy): Promise<Verdict> {
  const row = await receipt(policy, key)
  if (policy.source === 'stand') return migration(row, key.candidate_ref)
  requireEvidence(row.reviewer === policy.reviewer && (row.decision === 'approve' || row.decision === 'reject'))
  return [row.decision === 'approve' ? 'pass' : 'fail', { decision: row.decision }]
}

function isBound(check: Check, key: EvidenceKey): key is BoundKey {
  return isDeepStrictEqual(Object.keys(key).sort(), keyFields) && key.check_id === check.id &&
    key.environment_ref === check.environment_ref && typeof key.candidate_ref === 'string' &&
    (/^git:[a-f0-9]{40}$/.test(key.candidate_ref) ||
      (check.source !== 'ci' && /^snapshot:[a-f0-9]{64}$/.test(key.candidate_ref))) &&
    Object.values(key).every(v => typeof v === 'string' ? v.trim() :
      typeof v === 'number' && Number.isSafeInteger(v) && v > 0)
}

export async function observe(check: Check, key: EvidenceKey, policy: Policy, timeout: number,
                              fetchImpl: Fetch = globalThis.fetch): Promise<Observation> {
  let ref = 'unverified'
  try {
    requireEvidence(admitted(check, policy) && check.source !== 'local:junit' && isBound(check, key))
    // Preserve existing references: sorted flat keys, spaced separators and ASCII escapes.
    const encoded = keyFields.map(k => `${JSON.stringify(k)}: ${JSON.stringify(key[k])}`).join(', ')
    const canonical = `{${encoded}}`.replace(/[\x7f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
    const digest = createHash('sha256').update(canonical).digest('hex')
    ref = `${check.source}:sha256:${digest}`
    const result = check.source === 'ci' ? await gitlab(key, policy, timeout, fetchImpl) : await local(key, policy)
    return [...result, ref]
  } catch {
    return ['unknown', { reason: 'unavailable_or_unverified' }, ref]
  }
}
