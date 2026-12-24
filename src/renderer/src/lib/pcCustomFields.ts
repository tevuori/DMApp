export interface PcCustomField {
  name: string
  value: string
}

const MAX_CUSTOM_FIELDS = 40
const MAX_FIELD_NAME = 80
const MAX_FIELD_VALUE = 500

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function parsePcCustomFields(dataJson: string): PcCustomField[] {
  try {
    const record = asRecord(JSON.parse(dataJson))
    const fields = record?.customFields
    if (!Array.isArray(fields)) return []
    return fields
      .filter(
        (field): field is Record<string, unknown> & { name: string; value: string } =>
          !!field &&
          typeof field === 'object' &&
          !Array.isArray(field) &&
          typeof field.name === 'string' &&
          typeof field.value === 'string'
      )
      .map((field) => ({
        name: field.name.slice(0, MAX_FIELD_NAME),
        value: field.value.slice(0, MAX_FIELD_VALUE)
      }))
      .filter((field) => field.name.trim())
      .slice(0, MAX_CUSTOM_FIELDS)
  } catch {
    return []
  }
}

export function withPcCustomFields(
  dataJson: string,
  fields: PcCustomField[]
): string | null {
  let record: Record<string, unknown>
  try {
    const parsed = asRecord(JSON.parse(dataJson))
    if (!parsed) return null
    record = parsed
  } catch {
    return null
  }

  const normalized = fields
    .slice(0, MAX_CUSTOM_FIELDS)
    .map((field) => ({
      name: field.name.trim().slice(0, MAX_FIELD_NAME),
      value: field.value.slice(0, MAX_FIELD_VALUE)
    }))
    .filter((field) => field.name)
  return JSON.stringify({ ...record, customFields: normalized })
}
