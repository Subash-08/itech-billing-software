export function customerSearchQuery(value: string): string {
  const query = value.trim();
  return /^[+()\d\s.-]+$/.test(query) ? query.replace(/\D/g, '').slice(-10) : query;
}
export function customerMatchesSearch(customer: {name: string; phone?: string}, value: string): boolean {
  const query = customerSearchQuery(value).toLocaleLowerCase();
  if (!query) return true;
  return customer.name.toLocaleLowerCase().includes(query) || (customer.phone || '').replace(/\D/g, '').includes(query);
}
