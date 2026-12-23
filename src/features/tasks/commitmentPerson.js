export function commitmentPerson(message) {
  if (!message.is_sent) return message.from_name || message.from_address
  return (
    message.recipients?.to?.map((entry) => entry.name || entry.address).join(', ') || 'Recipient'
  )
}
