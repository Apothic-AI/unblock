/**
 * Notice delivery into a pi lane's inbox.
 *
 * The wake path used to spawn `lane-post`, a binary that does not exist on this
 * machine. An answered ask whose origin process had verifiably finished was
 * stored, `routed_at` stayed NULL, and the origin lane was never told: the
 * silence was total, and no install could fix it because there was nothing to
 * install.
 *
 * pi-rooms is the transport the fleet actually runs. Its store is a plain
 * directory (`$PI_ROOMS_DIR`, else `~/.pi/agent/rooms`) and a message queued in
 * `inbox/<lane>/` survives the lane being gone for hours, which is exactly what
 * a notice to a finished origin needs: the file waits for the lane's next
 * session, and pi-rooms drains it on start.
 *
 * WHY THIS WRITES THE LAYOUT INSTEAD OF IMPORTING PI-ROOMS: the package ships
 * TypeScript source only (package.json lists `index.ts` and `src`, with no built
 * entry), so importing it from the daemon at runtime would mean importing TS
 * source — a different dependency question than this notice needs. This module
 * writes the layout pi-rooms documents and validates it in one place:
 *
 *   inbox/<name>/*.json          undelivered messages for one agent
 *   inbox/<name>/read/*.json     delivered messages, kept for reply_all lookup
 *   receipts/<id>.json           queued/delivered observations per recipient
 *
 * The file and receipt shapes are the ones `deliver()` writes in pi-rooms'
 * `src/store.ts` (see the store's header comment and `deliver`), so the
 * extension consumes them without knowing who wrote them. No dependency is
 * added, and nothing here throws into the answer path.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** pi-rooms' own recipient rule (`isValidName` in its store). */
const RECIPIENT = /^[a-z0-9][a-z0-9_-]{0,47}$/

/** pi-rooms truncates at this length with a marker instead of rejecting. */
const MAX_MESSAGE_CHARS = 4000

/** Where pi-rooms keeps its store, by its own rule. */
export function roomsRoot({ env = process.env, home = homedir() } = {}) {
  const explicit = String(env.PI_ROOMS_DIR ?? '').trim()
  return explicit || join(home, '.pi', 'agent', 'rooms')
}

export function validRecipient(name) {
  return typeof name === 'string' && RECIPIENT.test(name)
}

/**
 * The lane a notice for `ask` should go to.
 *
 * `origin.lane_name` is the durable answer: it is recorded on the ask at filing
 * time, so it still names the lane after that lane's process — and its pi-rooms
 * registration — are gone. When an older ask carries no lane name, a pane pin is
 * resolved through pi-rooms' documented registry correlation (`Registration.paneId`
 * is the pane a name belonged to right now). Anything else is no recipient,
 * which the caller must report rather than call "sent".
 */
export function noticeRecipient(ask, { dir = roomsRoot() } = {}) {
  const lane = ask?.origin?.lane_name
  if (validRecipient(lane)) return { name: lane, via: 'lane_name' }
  const name = paneRecipient(dir, ask?.origin?.pane_id)
  return name ? { name, via: 'pane registry' } : null
}

function paneRecipient(dir, pane) {
  if (!pane) return null
  let files
  try {
    files = readdirSync(join(dir, 'registry'))
  } catch {
    return null
  }
  const matches = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    try {
      const entry = JSON.parse(readFileSync(join(dir, 'registry', file), 'utf8'))
      if (entry?.paneId === pane && validRecipient(entry.name)) matches.push(entry.name)
    } catch {
      // A half-written registration is not a recipient. Do not prune: deciding
      // liveness is pi-rooms' job, and a notice may be for a finished lane.
    }
  }
  // Two names on one pane is not an address; the caller gets no-recipient.
  return matches.length === 1 ? matches[0] : null
}

/**
 * Write one message into `to`'s inbox.
 *
 * Returns 'sent', 'failed' (a store or write problem, logged) or 'no-recipient'
 * (nothing addressable). Bounded: one write, no retry, no spawn, no network —
 * the answer path is never held open by this.
 */
export function deliverNotice({
  to, from = 'unblock', topic, text,
  dir = roomsRoot(), stamp = Date.now(), id = randomUUID(),
}) {
  if (!validRecipient(to)) return 'no-recipient'
  // pi-rooms skips a recipient equal to the sender. Say so instead of writing a
  // file the extension will refuse in silence.
  if (to === from) return 'no-recipient'
  if (!existsSync(dir)) {
    console.error(`unblock: notice for ${to} not delivered: the pi-rooms store is missing at ${dir}`)
    return 'failed'
  }
  const queuedAt = new Date(stamp).toISOString()
  const message = {
    id,
    from,
    to: [to],
    text: String(text ?? '').slice(0, MAX_MESSAGE_CHARS),
    sentAt: queuedAt,
    queuedAt,
    topic,
  }
  try {
    const box = join(dir, 'inbox', to)
    mkdirSync(box, { recursive: true, mode: 0o700 })
    writeJsonAtomic(join(box, `${stamp}-0-${id.slice(0, 8)}.json`), message)
    // The receipt is what pi-rooms' own deliver() records alongside the message:
    // "queued" until its delivery loop observes the hand-off.
    const receipts = join(dir, 'receipts')
    mkdirSync(receipts, { recursive: true, mode: 0o700 })
    writeJsonAtomic(join(receipts, `${id}.json`), { id, receipts: { [to]: { queuedAt } } })
    return 'sent'
  } catch (error) {
    console.error(`unblock: notice for ${to} not delivered in ${dir}: ${error?.message || error}`)
    return 'failed'
  }
}

function writeJsonAtomic(file, value) {
  // Same shape pi-rooms writes atomically: a reader must never see a partial
  // message, and its watcher may drain the inbox the instant the file appears.
  const temporary = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, file)
}