export interface TeamNotificationContext {
  teamId: string;
  senderUserId: string;
}

/**
 * The one place a recipient-side rule decides whether a teammate's plain
 * notification reaches them. Recipient mute controls (a muted team or sender)
 * belong here: return false and the recipient is skipped, not counted as
 * reached, and gets no inbox row or push.
 */
export async function recipientAcceptsTeamNotification(
  _recipientUserId: string,
  _context: TeamNotificationContext,
): Promise<boolean> {
  return true;
}
