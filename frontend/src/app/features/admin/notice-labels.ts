import type { AdminNotice, NoticeKind } from '../../core/api/generated/models';

/** Customer-facing event behind each notice, in the words an ADMIN would use. */
export const NOTICE_KIND_LABELS: Record<NoticeKind, string> = {
  ORDER_RECEIVED: 'Order received',
  ORDER_CONFIRMED: 'Order confirmed',
  ORDER_DISPATCHED: 'Out for delivery',
  ORDER_CANCELLED: 'Order cancelled',
  ORDER_EXPIRED: 'Order expired',
  REFUND_COMPLETED: 'Refund sent',
};

/**
 * What happened to one customer notice (ADR-0034). A skipped notice is told apart from a sent or
 * failed one: it was never handed to a provider, and the customer was not told by SMS.
 */
export function describeNotice(notice: AdminNotice): string {
  switch (notice.status) {
    case 'SENT':
      return 'Sent by SMS';
    case 'SKIPPED':
      return 'Not sent: SMS is disabled. The customer was not told by SMS.';
    case 'FAILED':
      return notice.reason
        ? `Failed: the SMS provider rejected it (code ${notice.reason}).`
        : 'Failed: the SMS provider rejected it.';
    case 'EXPIRED':
      return 'Not sent: still unsent a day after the event.';
    case 'PENDING':
      return 'Waiting to be sent';
  }
}
