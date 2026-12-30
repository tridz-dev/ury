/**
 * Whether `sync_order` refused a save because the order was changed elsewhere.
 * It raises that with the title "Order Needs Reload" (`ury_order.py`).
 */
export function isReloadRefusal(error: unknown): boolean {
  const raw = (error as { _server_messages?: unknown } | null)?._server_messages;
  if (!raw) return false;
  try {
    const list: unknown[] = typeof raw === 'string' ? JSON.parse(raw) : (raw as unknown[]);
    return list.some((entry) => {
      const message = typeof entry === 'string' ? JSON.parse(entry) : entry;
      return (message as { title?: unknown } | null)?.title === 'Order Needs Reload';
    });
  } catch {
    return false;
  }
}
