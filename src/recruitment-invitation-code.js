export const INVITATION_CODE_MAX_INPUT = 64;
export const INVITATION_CODE_ERROR = 'Enter a Coach invitation code such as C045.';

export function normalizeInvitationCode(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > INVITATION_CODE_MAX_INPUT || /[^c0-9o ]/i.test(value)) return null;
  const compact = value.replaceAll(' ', '');
  if (!compact) return '';
  if (!/^c[0-9o]{1,30}$/i.test(compact)) return null;
  return compact.toUpperCase().replace(/O/g, '0');
}
