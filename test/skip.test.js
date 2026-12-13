import assert from 'node:assert/strict'
import test from 'node:test'

import { missingRequired } from '../src/schema.js'

// Tom, 2026-12-12: no field is required to fill. Fields must be available;
// answering any, all, or none of them is his choice.
const ask = { fields: [{ name: 'strategy', required: true }, { name: 'notes', required: true }] }

test('nothing is ever missing, even untouched required-flagged fields', () => {
  assert.deepEqual(missingRequired(ask, {}), [])
  assert.deepEqual(missingRequired(ask, { strategy: [], notes: '   ' }), [])
})
