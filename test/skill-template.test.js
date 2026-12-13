// swarm-kj98y — the ask-quality template must stay IN the skill, verbatim in
// the parts that carry Dec 13's rulings.
//
// The Dec 13 audit found a filed ask a human could not understand. The fix is
// prose in skills/unblock/SKILL.md ("The shape of a good ask"), and prose
// contracts rot: a later edit can quietly reintroduce required-field behaviour
// or drop the fallback chain while every code test stays green — the Dec 13
// optional-field rounds (UNBLOCKOPTIONAL) landed exactly that rule in the
// daemon and in this skill, and only the daemon half had a fixture.
//
// MEASURED BEFORE THE FIX: this file against the pre-change SKILL.md fails
// every arm (the template section does not exist there). The arms below are
// substring pins on the shipped skill text, one per brief requirement, so a
// regression names the part that moved. They pin PRESENCE of the template's
// load-bearing sentences, not prose quality — whether a given ask reads well
// is a review judgement, and no fixture here pretends otherwise (CANNOT
// MEASURE: comprehension of any real ask; that is measured by the human
// answering, or by an audit of filed asks, not by this file).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const skillPath = join(fileURLToPath(new URL('..', import.meta.url)), 'skills/unblock/SKILL.md')
const skill = readFileSync(skillPath, 'utf8')

test('the template section exists, before the page section it governs', () => {
  const at = skill.indexOf('## The shape of a good ask (template)')
  assert.notEqual(at, -1, 'template section present')
  assert.ok(at < skill.indexOf('## Every ask is a page'), 'template precedes the page contract')
})

test('arm 1: first lines state what is asked and why it matters', () => {
  assert.match(skill, /First lines: what is asked, and why it matters/)
})

test('arm 2: fields limited to what only he can supply', () => {
  assert.match(skill, /Only what only he can supply/)
})

test('arm 3: a deadline is part of the template', () => {
  assert.match(skill, /A deadline\./)
  assert.match(skill, /`ttl_seconds` on the filing sets/)
})

test('arm 4: no answer is ever mandatory; empty submission accepted', () => {
  assert.match(skill, /No answer is ever mandatory/)
  assert.match(skill, /An empty submission is accepted/)
})

test('arm 5: notes always available, never required (Dec 13 rule, not reintroduced as required)', () => {
  assert.match(skill, /Notes always available, never required/)
  assert.match(skill, /never mandatory and never submit-blocking/)
})

test('arm 6: fallback when the filing lane is gone — filer, leader, Overlord', () => {
  assert.match(skill, /the answer notice to the filing lane; if that lane no longer exists, to\s+its leader/)
  assert.match(skill, /if both are gone, to\s+Overlord's inbox/)
})

test('the bad-example reshaping is in the skill, so the shape is concrete', () => {
  assert.match(skill, /A bad ask, reshaped/)
  assert.match(skill, /Bad: title "cook thing"/)
  assert.match(skill, /Good: title "Approve the payment/)
})
