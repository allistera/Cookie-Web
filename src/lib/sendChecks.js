// Smart Send Checks: what looks wrong with a message at the moment Send is
// pressed. Everything runs in the browser on the draft itself; nothing is sent
// anywhere and nothing here blocks a send. A false alarm costs trust in the
// real ones, so each check stays quiet when it cannot tell.
import { parseRecipients } from './recipients'

// Reply Coverage asks Cookie AI, unlike everything below. It rides in this
// chunk because it is wanted at the same moment.
export { findUnanswered, replyCoverageEnabled } from './replyCoverage'

const DAY_MS = 86_400_000
const listFormat = new Intl.ListFormat('en-GB', { type: 'conjunction' })
const unique = (values) => [...new Set(values)]

// --- The words this person wrote ---

const BLOCKS = 'p,div,li,h1,h2,h3,h4,h5,h6,pre,tr,ul,ol,table'
const FORWARDED = /^-{5,} ?Forwarded message ?-{5,}/m

function blockText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const quote of doc.querySelectorAll('blockquote,.forwarded-message,.cookie-reply-quote'))
    quote.remove()
  for (const br of doc.querySelectorAll('br')) br.replaceWith('\n')
  for (const block of doc.querySelectorAll(BLOCKS)) {
    block.before('\n')
    block.after('\n')
  }
  return doc.body.textContent
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n\s*/g, '\n')
    .trim()
}

// The body without quoted mail or the signature: neither says what this
// message promises, and both are full of names and dates.
export function writtenText({ html, text, signatureHtml }) {
  let body = html ? blockText(html) : String(text ?? '').trim()
  const forwarded = body.search(FORWARDED)
  if (forwarded !== -1) body = body.slice(0, forwarded).trim()
  const signature = signatureHtml ? blockText(signatureHtml) : ''
  if (signature && body.endsWith(signature)) body = body.slice(0, -signature.length).trim()
  return body
}

// --- Missing attachments ---

const ATTACHMENT_CLAIMS = [
  /\b(?:i|we)(?:['’]ve| have|['’]m| am|['’]re| are)? (?:(?:also|just|now) )?attach(?:ed|ing)?\b(?! to\b)/gi,
  /\b(?:find|see) (?:(?:the|my|our) )?(?:attached|attachments?|enclosed)\b/gi,
  /(?:^|[.!?:;,(–—-]\s*)(?:please )?attached (?:is|are|here|please|you|for|below|the|an?|my|our)\b/gim,
  /\b(?:is|are) (?:also )?(?:attached|enclosed)\b(?! to\b)/gi,
  /\bthe attached [a-z]+/gi,
]
// "I can't see the attachment", "did you see the attachment?"
const NOT_A_CLAIM = /(?:n['’]t|\bnot|\bcannot|\bnever|\b(?:did|can|could) you|\bif) (?:\w+ ){0,2}$/i

function checkAttachments(body, attachments) {
  if (attachments?.length) return []
  const claimed = ATTACHMENT_CLAIMS.some((pattern) =>
    [...body.matchAll(pattern)].some((match) => !NOT_A_CLAIM.test(body.slice(0, match.index))),
  )
  return claimed
    ? [{ kind: 'attachment', text: 'You mention an attachment, but nothing is attached.' }]
    : []
}

// --- Incorrect names ---

const GREETING =
  /^(?:hi|hiya|hello|hey|dear|(?:good )?(?:morning|afternoon|evening)) (?:again )?(.{1,80}?)\s*(?:[,!.:;–—]| - |$)/iu
const TITLES = /\b(?:mr|mrs|ms|miss|mx|dr|prof|professor)\b\.? /gi
const NOT_A_NAME = new Set(
  'all team everyone everybody there folks both guys sir madam again friend friends colleague colleagues hiring manager customer support sales ladies gentlemen just hope thanks'.split(
    ' ',
  ),
)
const NOT_A_PERSON = new Set(
  'team support info sales billing ltd limited inc llc plc gmbh group service services customer help helpdesk hr accounts admin office noreply no reply hello contact newsletter news notifications bank council school university company studio the and orders enquiries marketing mail email careers jobs press'.split(
    ' ',
  ),
)
const NICKNAMES = [
  'robert rob bob bobby',
  'william will bill billy liam',
  'richard rick dick rich',
  'elizabeth liz beth lizzie eliza betty',
  'margaret maggie meg peggy',
  'james jim jimmy jamie',
  'john jack johnny',
  'thomas tom tommy',
  'michael mike mick mikey',
  'anthony tony ant',
  'katherine catherine kathryn kate katie cathy kathy kat cat',
  'edward ed eddie ted ned',
  'andrew andy drew',
  'stephen steven steve',
  'charles charlie chuck',
  'henry harry',
  'alexander alexandra alex sandy sasha',
  'david dave',
  'susan sue susie',
  'patricia pat tricia trish',
  'patrick pat paddy',
  'joseph joe joey',
  'rebecca becky becca',
  'deborah debbie deb',
  'christopher christine christina chris tina',
  'nicholas nick nicky',
  'geoffrey jeffrey geoff jeff',
  'matthew matt',
  'anna hannah annie',
  'victoria vicky tori',
  'jennifer jenny jen',
  'samuel samantha sam',
].map((group) => new Set(group.split(' ')))

const plainName = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[^\p{L}]/gu, '')
    .toLowerCase()

function nameTokens(value) {
  const words = String(value ?? '')
    .split(/[\s,()]+/)
    .flatMap((word) => [word, ...word.split('-')])
  return unique(words.map(plainName).filter(Boolean))
}

// The names someone answers to, or null when they cannot be known: a shared
// mailbox, a company, or an address that does not spell out a name.
function personTokens(name, address) {
  const [local, domain = ''] = address.toLowerCase().split('@')
  const localTokens = local.split(/[._-]/).filter(Boolean)
  const shown = String(name ?? '').includes('@') ? [] : nameTokens(name)
  if ([...shown, ...localTokens].some((token) => NOT_A_PERSON.has(token))) return null
  if (shown.length > 1) return unique([...shown, ...localTokens])
  if (shown.length === 1)
    return local.startsWith(shown[0]) && !domain.startsWith(`${shown[0]}.`)
      ? unique([...shown, ...localTokens])
      : null
  return localTokens.length === 2 && localTokens.every((token) => /^\p{L}+$/u.test(token))
    ? localTokens
    : null
}

function sameName(word, token) {
  if (word === token) return true
  // "j.smith@" could be any J.
  if (token.length === 1) return word[0] === token
  const [short, long] = word.length < token.length ? [word, token] : [token, word]
  // Dan and Daniel are one person; Sara and Sarah are a slip worth catching.
  if (short.length >= 3 && long.length - short.length >= 2 && long.startsWith(short)) return true
  return NICKNAMES.some((group) => group.has(word) && group.has(token))
}

function greetedNames(body) {
  const line = (body.split('\n', 1)[0] ?? '')
    .replace(/\p{Extended_Pictographic}|️/gu, '')
    .replace(TITLES, '')
    .trim()
  const greeted = line.match(GREETING)?.[1]
  if (!greeted) return []
  return greeted
    .split(/\s*(?:&|\/|\band\b)\s*/i)
    .map((name) => name.split(/\s+/).filter(Boolean))
    .filter(
      (words) =>
        words.length > 0 &&
        words.length <= 3 &&
        words.every(
          (word) => /^\p{Lu}[\p{L}\p{M}'’-]*$/u.test(word) && !NOT_A_NAME.has(plainName(word)),
        ),
    )
}

function checkNames(body, people) {
  const greeted = greetedNames(body)
  if (!greeted.length || !people.length) return []
  const known = people.map(({ name, address }) => personTokens(name, address))
  if (known.includes(null)) return []
  const wrong = greeted.filter((words) => {
    const ends = unique([words[0], words.at(-1)]).map(plainName)
    return !known.some((tokens) =>
      ends.every((word) => tokens.some((token) => sameName(word, token))),
    )
  })
  if (!wrong.length) return []
  const shown = people.slice(0, 2).map(({ name, address }) => name || address)
  if (people.length > 2) shown.push(people.length === 3 ? '1 other' : `${people.length - 2} others`)
  const names = listFormat.format(wrong.map((words) => `“${words.join(' ')}”`))
  return [
    { kind: 'name', text: `You greet ${names}, but this is going to ${listFormat.format(shown)}.` },
  ]
}

// --- Conflicting dates ---

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const WEEKDAY =
  '(?:sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)'
const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const YEAR = '(?:,? (20\\d{2})\\b)?'
const DATE = new RegExp(
  `(?:\\b(${WEEKDAY})\\b[ ,]*(?:the )?)?(?:` +
    `\\b(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTH})\\b${YEAR}|` +
    `\\b(${MONTH}) (\\d{1,2})(?:st|nd|rd|th)?\\b(?!:| ?[ap]m\\b)${YEAR}|` +
    `\\b(20\\d{2})-(\\d{2})-(\\d{2})\\b)`,
  'gi',
)
const NUMERIC_DATE = new RegExp(
  `\\b(${WEEKDAY})\\b[ ,]+(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?\\b`,
  'gi',
)
const BRACKETED_WEEKDAY = new RegExp(`^ ?\\((${WEEKDAY})\\)`, 'i')
const RELATIVE_DAY = /\b(today|tonight|tomorrow)\b/gi
const weekdayIndex = (word) =>
  WEEKDAYS.findIndex((day) => day.toLowerCase().startsWith(word.slice(0, 3).toLowerCase()))

function makeDate(year, month, day) {
  const date = new Date(year, month, day)
  return date.getMonth() === month && date.getDate() === day ? date : null
}

// Every day a mention could mean. Without a year, that is any occurrence from
// half a year back to a year ahead.
function occurrences({ year, month, day }, base) {
  if (year) return [makeDate(year, month, day)].filter(Boolean)
  const from = base.getTime() - 183 * DAY_MS
  const to = base.getTime() + 366 * DAY_MS
  return [-1, 0, 1]
    .map((offset) => makeDate(base.getFullYear() + offset, month, day))
    .filter((date) => date && date.getTime() >= from && date.getTime() <= to)
}

function findDates(text) {
  return [...text.matchAll(DATE)]
    .map((match) => {
      const monthWord = match[3] ?? match[5]
      const end = match.index + match[0].length
      const weekday = match[1] ?? text.slice(end).match(BRACKETED_WEEKDAY)?.[1]
      return {
        index: match.index,
        end,
        text: match[0],
        monthWord,
        weekday: weekday ? weekdayIndex(weekday) : null,
        day: Number(match[2] ?? match[6] ?? match[10]),
        month: monthWord ? MONTHS.indexOf(monthWord.slice(0, 3).toLowerCase()) : match[9] - 1,
        year: Number(match[4] ?? match[7] ?? match[8]) || null,
      }
    })
    .filter(
      // "Option 2 may be better" is not the 2nd of May.
      ({ day, month, monthWord }) =>
        day >= 1 &&
        day <= 31 &&
        month >= 0 &&
        month <= 11 &&
        !/^(?:may|mar|march)$/.test(monthWord),
    )
}

function weekdayConflicts(text, dates, base) {
  const conflicts = []
  for (const date of dates) {
    // A leap year makes 29 February possible, so only a given year rules it out.
    if (!makeDate(date.year ?? 2028, date.month, date.day)) {
      conflicts.push(`“${date.text}” is not a real date.`)
      continue
    }
    if (date.weekday === null) continue
    const days = occurrences(date, base)
    if (!days.length || days.some((day) => day.getDay() === date.weekday)) continue
    const nearest = days.toSorted((a, b) => Math.abs(a - base) - Math.abs(b - base))[0]
    conflicts.push(
      `“${date.text}” does not match: that date is a ${WEEKDAYS[nearest.getDay()]}, not a ${WEEKDAYS[date.weekday]}.`,
    )
  }
  for (const match of text.matchAll(NUMERIC_DATE)) {
    const [first, second] = [Number(match[2]), Number(match[3])]
    if (first === 24 && second === 7) continue
    const year = match[4] ? Number(match[4].padStart(4, '20')) : null
    // 4/12 is a different day in the UK and the US; either reading will do.
    const days = [
      { year, month: second - 1, day: first },
      { year, month: first - 1, day: second },
    ].flatMap((reading) => occurrences(reading, base))
    const weekday = weekdayIndex(match[1])
    if (days.length && !days.some((day) => day.getDay() === weekday))
      conflicts.push(`“${match[0]}” does not match: that date is not a ${WEEKDAYS[weekday]}.`)
  }
  return conflicts
}

// "Tomorrow (Friday)" and "tomorrow, 18 December", counted from the day the
// message goes out, which for Send Later is not today.
function relativeConflicts(text, dates, base) {
  const conflicts = []
  for (const match of text.matchAll(RELATIVE_DAY)) {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate())
    if (match[0].toLowerCase() === 'tomorrow') day.setDate(day.getDate() + 1)
    const end = match.index + match[0].length
    const bracketed = text.slice(end).match(BRACKETED_WEEKDAY)
    const date = dates.find(
      ({ index }) => index > end && /^(?: |, | ?\(| ?[–—-] ?)$/.test(text.slice(end, index)),
    )
    const wrong = bracketed
      ? weekdayIndex(bracketed[1]) !== day.getDay()
      : date && (date.day !== day.getDate() || date.month !== day.getMonth())
    if (!wrong) continue
    const said = text.slice(match.index, bracketed ? end + bracketed[0].length : date.end)
    const actual = `${WEEKDAYS[day.getDay()]} ${day.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`
    conflicts.push(
      `“${said}” does not match: ${match[0].toLowerCase()} will be ${actual} when this is sent.`,
    )
  }
  return conflicts
}

// A deadline or a span next to an event's date is a second date, not a
// contradiction of the first.
const OTHER_DATE =
  /\b(?:by|before|until|till|to|since|from|after|due|deadline|on or before)(?: the)? $/i

function subjectConflict(subject, subjectDates, body, bodyDates) {
  const keys = (dates) => unique(dates.map(({ day, month }) => `${day}/${month}`))
  const [inSubject, inBody] = [keys(subjectDates), keys(bodyDates)]
  if (inSubject.length !== 1 || inBody.length !== 1 || inSubject[0] === inBody[0]) return []
  if (
    OTHER_DATE.test(body.slice(0, bodyDates[0].index)) ||
    OTHER_DATE.test(subject.slice(0, subjectDates[0].index))
  )
    return []
  return [`The subject says “${subjectDates[0].text}” but the message says “${bodyDates[0].text}”.`]
}

function checkDates(subject, body, base) {
  // The subject of a reply or forward is the other person's, and answering it
  // with a different date is an ordinary thing to do.
  const ownSubject = /^(?:re|fwd?):/i.test(subject.trim()) ? '' : subject
  const bodyDates = findDates(body)
  const subjectDates = findDates(ownSubject)
  return unique([
    ...weekdayConflicts(ownSubject, subjectDates, base),
    ...weekdayConflicts(body, bodyDates, base),
    ...relativeConflicts(body, bodyDates, base),
    ...subjectConflict(ownSubject, subjectDates, body, bodyDates),
  ]).map((text) => ({ kind: 'date', text }))
}

// --- Unintended recipients ---

// Shared by strangers, so two people on one of these are not colleagues.
const PUBLIC_DOMAINS = new Set(
  'gmail.com googlemail.com outlook.com hotmail.com hotmail.co.uk live.com live.co.uk msn.com yahoo.com yahoo.co.uk ymail.com icloud.com me.com mac.com aol.com proton.me protonmail.com pm.me gmx.com mail.com fastmail.com btinternet.com sky.com'.split(
    ' ',
  ),
)
// Short domains are one letter from too many real ones to compare.
const TYPO_DOMAINS = [...PUBLIC_DOMAINS].filter((domain) => domain.length >= 9)
const domainOf = (address) => address.slice(address.lastIndexOf('@') + 1)
const localOf = (address) => address.slice(0, address.lastIndexOf('@'))

// One letter added, dropped, changed or swapped with its neighbour.
function oneSlipApart(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false
  let start = 0
  while (start < a.length && a[start] === b[start]) start += 1
  let end = 0
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end += 1
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)]
  return (x.length <= 1 && y.length <= 1) || (x.length === 2 && x === y[1] + y[0])
}

function intendedAddress(address, contacts) {
  if (contacts.has(address)) return null
  const [local, domain] = [localOf(address), domainOf(address)]
  const contactDomains = new Set([...contacts].map(domainOf))
  if (!PUBLIC_DOMAINS.has(domain) && !contactDomains.has(domain)) {
    const intended = TYPO_DOMAINS.find((known) => oneSlipApart(domain, known))
    if (intended) return `${local}@${intended}`
  }
  for (const contact of contacts) {
    const knownLocal = localOf(contact)
    const knownDomain = domainOf(contact)
    if (
      (local === knownLocal && domain.length >= 6 && oneSlipApart(domain, knownDomain)) ||
      (domain === knownDomain &&
        local.length >= 5 &&
        // bob1@ and bob2@ are two mailboxes, not a slip.
        local.replace(/\d/g, '') !== knownLocal.replace(/\d/g, '') &&
        oneSlipApart(local, knownLocal))
    )
      return contact
  }
  return null
}

const sameOrganisation = (a, b) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)

function onlyOutsider(addresses) {
  if (addresses.length < 3) return null
  for (const outsider of addresses) {
    const others = addresses.filter((address) => address !== outsider).map(domainOf)
    const home = others.toSorted((a, b) => a.length - b.length)[0]
    if (
      !PUBLIC_DOMAINS.has(home) &&
      others.every((domain) => sameOrganisation(domain, home)) &&
      !sameOrganisation(domainOf(outsider), home)
    )
      return { outsider, home }
  }
  return null
}

function checkRecipients(addresses, contacts, { participants, isReply }) {
  const inThread = new Set(participants)
  const known = new Set(contacts.map(({ address }) => address).filter(Boolean))
  const warnings = []
  for (const address of addresses) {
    if (inThread.has(address)) continue
    const intended = intendedAddress(address, known)
    // With the near-match on the message too, these are two people.
    if (intended && !addresses.includes(intended))
      warnings.push(`${address} looks like a slip for ${intended}.`)
  }
  // A thread whose members are unknown may well have included them already.
  const outside = isReply && !inThread.size ? null : onlyOutsider(addresses)
  if (outside && !inThread.has(outside.outsider))
    warnings.push(`${outside.outsider} is the only recipient outside ${outside.home}.`)
  return warnings.map((text) => ({ kind: 'recipient', text }))
}

const lower = (address) =>
  String(address ?? '')
    .trim()
    .toLowerCase()

/**
 * @param message what is being sent: to, cc, bcc, subject, html, text and
 *   attachments, with `contacts` ({ name, address }) to check people against,
 *   `signatureHtml` to leave out, `self` (the sender's own address),
 *   `isReply` and the `participants` already in that conversation, and
 *   `sendAt` when it goes out later.
 * @returns {{ kind: 'attachment' | 'name' | 'date' | 'recipient', text: string }[]}
 */
export function findSendWarnings(message, now = new Date()) {
  const body = writtenText(message)
  const self = lower(message.self)
  const contacts = (message.contacts ?? []).map(({ name, address }) => ({
    name,
    address: lower(address),
  }))
  const nameOf = new Map()
  for (const { name, address } of contacts)
    if (name && !name.includes('@') && !nameOf.has(address)) nameOf.set(address, name)
  const listed = (...lines) =>
    unique(lines.flatMap(parseRecipients).map(lower)).filter((address) => address !== self)
  const people = listed(message.to, message.cc).map((address) => ({
    address,
    name: nameOf.get(address),
  }))
  return [
    ...checkAttachments(body, message.attachments),
    ...checkNames(body, people),
    ...checkDates(
      String(message.subject ?? ''),
      body,
      message.sendAt ? new Date(message.sendAt) : now,
    ),
    ...checkRecipients(listed(message.to, message.cc, message.bcc), contacts, {
      isReply: message.isReply,
      participants: (message.participants ?? []).map(lower).filter(Boolean),
    }),
  ]
}
