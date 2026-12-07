export function parsePaging(query: Record<string, unknown>, maxLimit = 200) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number(query.limit) || 50));
  return { page, limit, skip: (page - 1) * limit };
}

export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
