import { describe, expect, it } from 'vitest'
import { aliasFieldNames, fieldRejectorFromPattern, withFieldRecovery } from './field-recovery'

// Named regression for PB-17 (measured 2026-12-29): a field-selecting endpoint rejects the whole
// request when one name is unknown. These tests fail if the shared recovery stops dropping the
// rejected name (the retry would surface the endpoint's 400 to the caller), stops reporting what it
// dropped (the caller could not tell a full answer from a reduced one), or starts swallowing errors
// that name no field at all.
describe('field-recovery', () => {
  it('maps aliases case-insensitively and keeps first-seen order without duplicates', () => {
    const out = aliasFieldNames(
      ['Date_Entry_Modified', ' accession ', 'accession', '', 'protein'],
      { date_entry_modified: 'date_modified', protein: 'protein_name' }
    )
    expect(out).toEqual(['date_modified', 'accession', 'protein_name'])
  })

  it('drops the field named by the endpoint and retries once, reporting it', async () => {
    const sent: string[][] = []
    const outcome = await withFieldRecovery({
      fields: ['accession', 'entry_type', 'length'],
      rejectedFields: fieldRejectorFromPattern(/Invalid fields parameter value '([^']+)'/g),
      request: async (fields) => {
        sent.push([...fields])
        if (fields.includes('entry_type')) {
          throw new Error("Error messages\nInvalid fields parameter value 'entry_type'")
        }
        return fields.join(',')
      }
    })
    expect(sent).toEqual([
      ['accession', 'entry_type', 'length'],
      ['accession', 'length']
    ])
    expect(outcome.result).toBe('accession,length')
    expect(outcome.dropped).toEqual(['entry_type'])
    expect(outcome.fields).toEqual(['accession', 'length'])
  })

  it('rethrows a failure that names no field (a network error is not a field problem)', async () => {
    const boom = new Error('connect ETIMEDOUT')
    await expect(
      withFieldRecovery({
        fields: ['accession'],
        rejectedFields: fieldRejectorFromPattern(/Invalid fields parameter value '([^']+)'/g),
        request: async () => {
          throw boom
        }
      })
    ).rejects.toBe(boom)
  })

  it('rethrows instead of sending an empty selector when every field is rejected', async () => {
    const boom = new Error("Invalid fields parameter value 'bogus'")
    await expect(
      withFieldRecovery({
        fields: ['bogus'],
        rejectedFields: fieldRejectorFromPattern(/Invalid fields parameter value '([^']+)'/g),
        request: async (fields) => {
          if (fields.includes('bogus')) throw boom
          return 'never'
        }
      })
    ).rejects.toBe(boom)
  })

  it('ignores a rejection that names a field we never sent', async () => {
    const boom = new Error("Invalid fields parameter value 'something_else'")
    await expect(
      withFieldRecovery({
        fields: ['accession'],
        rejectedFields: fieldRejectorFromPattern(/Invalid fields parameter value '([^']+)'/g),
        request: async () => {
          throw boom
        }
      })
    ).rejects.toBe(boom)
  })
})
