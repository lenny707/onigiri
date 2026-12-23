export const errorText = (err: unknown) => (err instanceof Error ? err.message || err.name : String(err));

export const clean = (text: string) => text.replaceAll("\0", "");
