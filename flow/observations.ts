// Only trusted adapters can supply observations. No commands from the contract.
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { identity, snapshot } from './rules.ts'
import { observe as wt } from './local_wt.ts'
import { admitted, observe as external, receipt } from './sources.ts'

import type { Check, EvidenceKey, Fetch, Observation, Observed, Outcome, Policy } from './sources.ts'

export { admitted }

type ExecutionKey = Omit<EvidenceKey, 'external_id'>
export type ObservationState = Omit<ExecutionKey, 'check_id' | 'environment_ref'> & {
  deadline: number
  files?: Record<string, string>
}
export type Evidence = ExecutionKey & {
  source_ref: string
  expected: string
  observed: Observed
  outcome: Outcome
}

// fast-xml-parser in preserveOrder mode returns one object per element.
type XmlNode = {
  ':@'?: Record<string, string>
  testsuite?: XmlNode[]
  testsuites?: XmlNode[]
  testcase?: XmlNode[]
}

function scenarioResult(xml: unknown, scenario: string | undefined): boolean | null {
  if (typeof xml !== 'string' || xml.includes('<!') || XMLValidator.validate(xml) !== true) return null
  const parser = new XMLParser({
    preserveOrder: true, ignoreDeclaration: true, ignoreAttributes: false,
    parseTagValue: false, trimValues: false,
  })
  const roots: XmlNode[] = parser.parse(xml)
  const suite = roots[0]
  if (roots.length !== 1 || !(suite.testsuite || suite.testsuites)) return null
  const count = suite[':@']?.['@_tests'] ?? '1'
  if (!/^\d+$/.test(count) || Number(count) <= 0) return null

  const pending = [suite]
  let match: XmlNode | undefined
  while (pending.length) {
    const node = pending.pop()!
    if (node.testcase && node[':@']?.['@_name'] === scenario) {
      if (match) return null
      match = node
    }
    for (const children of Object.values(node)) {
      if (Array.isArray(children)) for (const child of children) pending.push(child)
    }
  }
  if (!match?.testcase || !match[':@']) return null
  const attrs = match[':@']
  if (!['run', 'passed', 'failed'].includes(attrs['@_status'] ?? 'run') ||
      (attrs['@_result'] ?? 'completed') !== 'completed') return null
  for (const child of match.testcase) {
    if (!['failure', 'system-out', 'system-err', '#text'].some(tag => Object.hasOwn(child, tag))) return null
  }
  return match.testcase.some(child => Object.hasOwn(child, 'failure'))
}

async function junit(check: Check, key: EvidenceKey, policy: Policy): Promise<Observation> {
  const ref = `local:junit:${key.external_id}`
  try {
    const row = await receipt(policy, key)
    if (row.completed === true && row.timed_out === false) {
      const failure = scenarioResult(row.xml, check.scenario)
      if (failure === true || (failure === false && row.exit_code === 0)) {
        return [failure ? 'fail' : 'pass', { scenario: check.scenario, failure }, ref]
      }
    }
  } catch {
    // Missing, malformed and inaccessible receipts all lack a verified result.
  }
  return ['unknown', { reason: 'no completed scenario' }, ref]
}

export async function observe(s: ObservationState, check: Check, policy: Policy,
                              external_id: EvidenceKey['external_id'] | null | undefined,
                              fetchImpl: Fetch = globalThis.fetch): Promise<Evidence> {
  const key = { ...identity(s), check_id: check.id, environment_ref: check.environment_ref }
  const left = s.deadline - Date.now() / 1000
  let result: Observation = ['unknown', { reason: 'no admission or expired' }, 'unavailable']
  if (left > 0 && check.source === 'local:wt') {
    const expected = new Map([['nested', 'root'], ['root', 'list']]).get(check.scenario ?? '')
    if (expected && check.expected === expected && s.files && snapshot(s.files) === key.candidate_ref) {
      result = await wt(check, s.files, left)
    }
  } else if (left > 0 && key.candidate_ref !== null && external_id && admitted(check, policy)) {
    const bound = { ...key, external_id }
    result = check.source === 'local:junit' ? await junit(check, bound, policy) :
      await external(check, bound, policy, left, fetchImpl)
  }
  const [outcome, observed, source_ref] = result
  return {
    ...key, source_ref, expected: check.expected, observed,
    outcome: Date.now() / 1000 < s.deadline ? outcome : 'unknown',
  }
}
