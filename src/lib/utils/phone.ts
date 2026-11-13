export const normalizePhoneNumber = (value: string): string => value.trim().replace(/[\s().-]/g, "");
