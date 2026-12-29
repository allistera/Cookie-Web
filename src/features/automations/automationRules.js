import {
  cronTrigger,
  eventTriggerLabel,
  isEventTrigger,
  localTimeZone,
  scheduleText,
} from './automationJobs'
import { parseSchedule } from './humanSchedule'

export function jobTrigger(job, jobs) {
  const { trigger } = job
  if (isEventTrigger(trigger))
    return eventTriggerLabel(trigger, jobs).replace(' labeled “', ' labelled “')
  const zone = trigger?.timeZone
  const when = scheduleText(trigger) || 'On a schedule'
  return zone && zone !== localTimeZone() ? when + ' (' + zone + ')' : when
}

// Only split a recognised schedule from the instruction. Keep commas in the
// instruction and in lists of days or times.
export function scheduledDraft(text) {
  for (const separator of [...text.matchAll(/,\s*|\n+|\s+then\s+/gi)].reverse()) {
    const { expression, problem } = parseSchedule(text.slice(0, separator.index))
    if (!expression || problem) continue
    const instruction = text.slice(separator.index + separator[0].length).trim()
    if (instruction) return jobDraft(cronTrigger(expression), instruction)
  }
  if (/^(every|daily|weekly|monthly|weekdays?|weekends?|hourly)\b/i.test(text)) {
    throw new Error('Start with a schedule, then add a comma and say what to do.')
  }
  return null
}

export function jobDraft(trigger, instruction) {
  return { name: instruction.slice(0, 120), instruction, trigger, useCookieMcp: true }
}
