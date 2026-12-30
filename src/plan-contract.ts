import { z } from 'zod'

const text = z.string().trim().min(1)
const id = text.regex(/^T[0-9]+(?:\.[0-9]+)*$/)
const status = z.enum(['pending', 'in_progress', 'completed', 'blocked'])
const fields = { id, status, evidence: text.optional(), reason: text.optional() }

function justified(item: z.infer<typeof updateFields>) {
  return (item.status === 'completed') === !!item.evidence && (item.status === 'blocked') === !!item.reason
}

const updateFields = z.strictObject(fields)
const item = updateFields.extend({ content: text }).refine(justified)
export type PlanItem = z.infer<typeof item>
export const checklist = z.array(item).refine(items => {
  try { checkedPlan(items); return true } catch { return false }
})

export const updates = z.strictObject({
  updates: z.array(updateFields.refine(justified)).min(1).refine(list => new Set(list.map(t => t.id)).size === list.length),
})

export const reviewResult = z.strictObject({
  reviews: z.array(z.strictObject({
    id, decision: z.enum(['confirmed', 'actionable', 'partial']), reason: text,
    content: text.optional(),
    parts: z.array(z.strictObject({ content: text, reason: text.optional() })).min(2).optional(),
  })).min(1),
})

export function applyReviews(todos: PlanItem[], requested: string[], raw: unknown) {
  const { reviews } = reviewResult.parse(raw)
  if (reviews.length !== requested.length || requested.some(key => !reviews.some(r => r.id === key))) {
    throw new Error('Missing or unsolicited blocker verdict')
  }
  const next = todos.flatMap(t => {
    const r = reviews.find(entry => entry.id === t.id)
    if (!r) return [t]
    if (t.status !== 'blocked' || (r.content && r.decision !== 'actionable')
      || (r.decision === 'partial') !== !!r.parts) throw new Error('Invalid blocker revision')
    if (r.decision === 'confirmed') return [t]
    if (r.parts) {
      if (!r.parts.some(p => p.reason) || !r.parts.some(p => !p.reason)) throw new Error('Incomplete split')
      return r.parts.map<PlanItem>((part, i) => ({
        ...part, id: t.id + '.' + (i + 1), status: part.reason ? 'blocked' : 'pending',
      }))
    }
    return [{ id: t.id, content: r.content ?? t.content, status: 'pending' as const }]
  })
  return { todos: checklist.parse(next), reviews }
}

export const proposal = z.object({ todos: checklist, changeReason: text.optional() })
export type Proposal = z.infer<typeof proposal>

/** An unchanged objective cannot lose obligations. Preserve the parent ID on
 * rewrites; a split replaces it with multiple stable child IDs. */
export function reconcile(raw: unknown, previous: PlanItem[]): Proposal {
  const plan = proposal.parse(raw)
  let changed = false
  for (const old of previous) {
    const current = plan.todos.find(t => t.id === old.id)
    if (!current && plan.todos.filter(t => t.id.startsWith(old.id + '.')).length < 2) {
      throw new Error('Unaccounted TODO')
    }
    if (!current || current.content !== old.content || current.status !== old.status) changed = true
  }
  if (changed && !plan.changeReason) throw new Error('Missing plan change reason')
  return plan
}

/** Only allowlisted categories and syntactically valid IDs can cross the
 * diagnostics boundary. Never copy model strings or Zod messages into logs. */
export class PlanFault extends Error {
  constructor(readonly category: 'invalid_json' | 'invalid_shape' | 'invalid_response' | 'initial_status'
    | 'unknown_id' | 'duplicate_id' | 'duplicate_content' | 'overlapping_ids' | 'empty_checklist'
    | 'existing_id' | 'invalid_review' | 'missing_addition' | 'addition_only', readonly todoId?: string) {
    super(category)
  }
  diagnostic() {
    return { validation: this.category, todoId: this.todoId && this.todoId.length <= 48 && id.safeParse(this.todoId).success
      ? this.todoId : undefined }
  }
}

const change = z.strictObject({ id, content: text })
const patch = z.strictObject({
  add: z.array(change), update: z.array(change), remove: z.array(id), changeReason: text,
})

function parsePlanData<T>(schema: z.ZodType<T>, raw: unknown): T {
  if (!raw) throw new PlanFault('invalid_json')
  const parsed = schema.safeParse(raw)
  if (parsed.success) return parsed.data
  const [field, index] = parsed.error.issues[0]?.path ?? []
  if (typeof field === 'string' && typeof index === 'number') {
    const list = (raw as Record<string, unknown>)[field]
    const entry = Array.isArray(list) ? list[index] : undefined
    const key = typeof entry === 'string' ? entry : entry?.id
    throw new PlanFault('invalid_shape', typeof key === 'string' ? key : undefined)
  }
  throw new PlanFault('invalid_shape')
}

function checkedPlan(todos: PlanItem[], changeReason?: string): Proposal {
  if (!todos.length) throw new PlanFault('empty_checklist')
  const ids = new Set<string>(), contents = new Set<string>()
  for (const t of todos) {
    if (ids.has(t.id)) throw new PlanFault('duplicate_id', t.id)
    if (contents.has(t.content)) throw new PlanFault('duplicate_content', t.id)
    ids.add(t.id)
    contents.add(t.content)
    if (todos.some(child => child.id.startsWith(t.id + '.'))) throw new PlanFault('overlapping_ids', t.id)
  }
  return { todos, changeReason }
}

export function initialPlan(raw: unknown): Proposal {
  const plan = parsePlanData(z.strictObject({ todos: z.array(item), changeReason: text.optional() }), raw)
  const invalid = plan.todos.find(t => t.status !== 'pending')
  if (invalid) throw new PlanFault('initial_status', invalid.id)
  return checkedPlan(plan.todos, plan.changeReason)
}

/** A patch has no authority to assign statuses. New or materially revised
 * outcomes start pending. Only the host carries forward earlier evidence. */
export function revisePlan(raw: unknown, prior: PlanItem[], extendOnly = false): Proposal {
  const { add, update, remove, changeReason } = parsePlanData(patch, raw)
  if (extendOnly && (update.length || remove.length)) throw new PlanFault('addition_only')
  if (extendOnly && !add.length) throw new PlanFault('missing_addition')
  const seen = new Set<string>()
  for (const key of [...remove, ...update.map(t => t.id), ...add.map(t => t.id)]) {
    if (seen.has(key)) throw new PlanFault('duplicate_id', key)
    seen.add(key)
  }
  const old = new Set(prior.map(t => t.id))
  for (const key of [...remove, ...update.map(t => t.id)]) {
    if (!old.has(key)) throw new PlanFault('unknown_id', key)
  }
  for (const t of add) if (old.has(t.id)) throw new PlanFault('existing_id', t.id)
  const pending = (t: z.infer<typeof change>): PlanItem => ({ ...t, status: 'pending' })
  const todos = prior.filter(t => !remove.includes(t.id)).map(t => {
    const replacement = update.find(entry => entry.id === t.id)
    return replacement && replacement.content !== t.content ? pending(replacement) : t
  })
  return checkedPlan([...todos, ...add.map(pending)], changeReason)
}
