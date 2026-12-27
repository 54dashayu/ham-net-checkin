// Apply source defaults only if the user has never saved an explicit setting.
export function initialAutoRefresh(source, saved) {
  if (typeof saved === 'boolean') return saved
  return ['mmdvm', 'hambox', 'bm', 'ysf', 'dstar'].includes(source)
}
