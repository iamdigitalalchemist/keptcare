/** Subject + plain text for a team invitation email (#15). HTML comes from textToHtml. */
export function inviteEmailContent(opts: {
  practiceName: string;
  inviterEmail: string | null;
  roleName: string | null;
  expiresAt: string;
  link: string;
}) {
  const expires = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" }).format(
    new Date(opts.expiresAt),
  );
  const who = opts.inviterEmail ? `${opts.inviterEmail} has invited you` : "You've been invited";
  const role = opts.roleName ? ` as ${opts.roleName}` : "";
  return {
    subject: `Join ${opts.practiceName} on KeptCare`,
    text: [
      `${who} to join ${opts.practiceName} on KeptCare${role}.`,
      "",
      `Accept the invitation: ${opts.link}`,
      "",
      `The link expires on ${expires}. If you weren't expecting this, you can ignore this email.`,
    ].join("\n"),
  };
}
