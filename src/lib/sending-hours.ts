// Automated messages (automations, campaigns) only go out 08:00–19:00 South
// African time (UTC+2, no daylight saving). One-off sends from staff aren't limited.
export const SEND_FROM_HOUR = 8;
export const SEND_UNTIL_HOUR = 19;

export function withinSendingHours(now = new Date()): boolean {
  const sastHour = (now.getUTCHours() + 2) % 24;
  return sastHour >= SEND_FROM_HOUR && sastHour < SEND_UNTIL_HOUR;
}
