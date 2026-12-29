// Links and images in the scorecard email point at the public site
// (NEXTAUTH_URL, like the password emails). Behind Railway's proxy the
// request's own origin is the internal server address, so a logo built from it
// never loads in the inbox (test send, Dec 30 2026). Server only.
export function scorecardLinks(requestOrigin: string): { logoUrl: string; dashboardUrl: string } {
  const base = (process.env.NEXTAUTH_URL || requestOrigin).replace(/\/+$/, '');
  return { logoUrl: `${base}/gmn-logo-full.png`, dashboardUrl: `${base}/login` };
}
