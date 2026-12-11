const formatter = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Kolkata'});

export function businessDate(now: Date = new Date()): string {
  return formatter.format(now);
}
