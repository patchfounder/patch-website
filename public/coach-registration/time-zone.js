// Registration requires a named location, never a country or fixed UTC offset.
export function isCoachRegistrationTimeZone(value) {
  if (typeof value !== 'string' || value.length > 100 || value !== value.trim()
    || !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+$/.test(value)
    || /^Etc\//i.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value }).format(new Date(0));
    return true;
  } catch { return false; }
}

export function detectedCoachTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isCoachRegistrationTimeZone(zone) ? zone : '';
  } catch { return ''; }
}
