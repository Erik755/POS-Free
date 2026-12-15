const PAGE_SIZE = 500;

export async function fetchAllRecords(entity, { query = null, sort = 'created_date', onPage = null } = {}) {
  const all = [];
  for (let skip = 0; ; skip += PAGE_SIZE) {
    const batch = query
      ? await entity.filter(query, sort, PAGE_SIZE, skip)
      : await entity.list(sort, PAGE_SIZE, skip);
    if (!Array.isArray(batch)) throw new Error('Respuesta inesperada al leer los registros locales');
    all.push(...batch);
    onPage?.(all.length);
    if (batch.length < PAGE_SIZE) return all;
  }
}
