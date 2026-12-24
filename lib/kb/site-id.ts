export function parseWebsiteId(value: string | null): number | null {
  if (!value || !/^[0-9]+$/.test(value)) return null
  const id = Number(value)
  return id >= 1 && id <= 2_147_483_647 ? id : null
}
