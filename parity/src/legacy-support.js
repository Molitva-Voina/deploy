export function resolveLegacySupportRoute(row, adminLegacyIds, defaultAdminLegacyId) {
  const sender = String(row.sender_id);
  const recipient = Number(row.recipient_id) === 0 ? null : String(row.recipient_id);
  const senderIsAdmin = adminLegacyIds.has(sender);
  const recipientIsAdmin = recipient ? adminLegacyIds.has(recipient) : false;

  if (senderIsAdmin) {
    if (!recipient || recipientIsAdmin) return null;
    return { subjectLegacyId: recipient, agentLegacyId: sender };
  }
  const agentLegacyId = recipientIsAdmin ? recipient : defaultAdminLegacyId;
  if (!agentLegacyId) return null;
  return { subjectLegacyId: sender, agentLegacyId };
}
