import { PUBLIC_DOMAINS } from './addressSimilarity'

export const ORGANISATION_WORDS = new Set(
  'team support info sales billing ltd limited inc llc plc gmbh group service services customer help helpdesk hr accounts admin office noreply reply hello contact newsletter news notifications bank council school university company studio orders enquiries marketing mail email careers jobs press'.split(
    ' ',
  ),
)

const companyWords = new Set([
  ...ORGANISATION_WORDS,
  ...'corp corporation llp associates construction enterprises solutions logistics airlines hotels'.split(
    ' ',
  ),
])
const mailboxWords = new Set([
  ...ORGANISATION_WORDS,
  ...'donotreply notify alerts updates receipts bookings postmaster security feedback reminders dispatch'.split(
    ' ',
  ),
])

const words = (value) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

// Company is also an employee's employer. Only use it when it matches the
// sender's display name. Unrecognised addresses stay in People.
export function isCompanyContact({ name, address, company }) {
  const [local, domain = ''] = address.toLowerCase().split('@')
  const mailbox = words(local.split('+')[0])
  const display = name && !name.includes('@') ? words(name) : []
  if (mailbox.some((word) => mailboxWords.has(word))) return true
  if (!display.length) return false
  if (display.some((word) => companyWords.has(word))) return true

  const label = display.join('')
  if (company && label === words(company).join('')) return true
  return (
    !PUBLIC_DOMAINS.has(domain) &&
    domain
      .split('.')
      .slice(0, -1)
      .some((part) => words(part).join('') === label)
  )
}
