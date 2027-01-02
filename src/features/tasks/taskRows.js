import { isSomeday } from './taskSomeday'

export function isDivider(item) {
  return item.kind === 'divider'
}

const DUE_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

// due_date is a plain calendar date with no zone, so it is formatted from its
// own parts rather than through a Date: constructing one and formatting it in
// the local zone moves the chip a day for anyone west of Greenwich. Intl is
// avoided for a second reason — en-GB's short September is 'Sep' on some ICU
// versions and 'Sept' on others, which would pass locally and fail in CI.
export function formatDue(dueDate) {
  if (isSomeday(dueDate)) return 'Someday'
  const [, month, day] = dueDate.split('-')
  return `${Number(day)} ${DUE_MONTHS[Number(month) - 1]}`
}
