import { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import { query } from './db';
import { clientIp, realIp, isLoginThrottled, recordLoginAttempt } from './loginThrottle';
import { sessionRejectReason } from './sessionGuard';

// bcrypt (cost 12) of a random throwaway string; never matches any password.
const DUMMY_HASH = '$2b$12$0GYlunYgeXYpn/664lx39uaM4d4g77/YkcBXGe.N.DnQlWugUJJo.';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: 'admin' | 'client' | 'marketer' | 'coach';
  client_id: string | null;
  disabled_at: string | null;
  session_version: number | null;
}

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) return null;

        const email = credentials.email.toLowerCase().trim();
        const ip = clientIp(req?.headers as Record<string, unknown> | undefined);
        const real = realIp(req?.headers as Record<string, unknown> | undefined);
        // Refused even with the right password once throttled — otherwise
        // guessing would simply continue. The login page shows a wait message.
        if (await isLoginThrottled(email, real)) {
          console.warn('[SECURITY] login throttled', JSON.stringify({ email, ip }));
          throw new Error('TooManyAttempts');
        }

        const [user] = await query<UserRow>(
          `SELECT u.id, u.email, u.password_hash, u.role, cu.client_id,
                  (to_jsonb(u) ->> 'disabled_at') AS disabled_at,
                  COALESCE((to_jsonb(u) ->> 'session_version')::int, 0) AS session_version
           FROM users u
           LEFT JOIN client_users cu ON cu.user_id = u.id
           WHERE u.email = $1
           LIMIT 1`,
          [email]
        );

        // Unknown emails still pay for a bcrypt compare, so response timing
        // doesn't reveal which emails have an account.
        const valid = await bcrypt.compare(credentials.password, user?.password_hash ?? DUMMY_HASH) && !!user;
        await recordLoginAttempt(email, ip, valid, real).catch(() => {});
        if (!user || !valid) return null;
        // Disabled staff login (Users & Access). Checked after the password so
        // a wrong guess can't tell a disabled account from a missing one.
        if (user.disabled_at) {
          console.warn('[SECURITY] disabled login refused', JSON.stringify({ email, ip }));
          return null;
        }

        return {
          id: user.id,
          email: user.email,
          role: user.role,
          clientId: user.client_id,
          sv: Number(user.session_version ?? 0),
        };
      },
    }),
  ],

  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.clientId = user.clientId;
        token.sv = user.sv ?? 0;
        return token;
      }
      // Every later read: refuse sessions whose password changed, whose login
      // was disabled, or whose "view as" time ran out (lib/sessionGuard.ts).
      // Throwing here makes next-auth drop the cookie and report no session.
      const reason = await sessionRejectReason(token);
      if (reason) {
        console.warn('[SECURITY] session ended', JSON.stringify({ reason, user: token.email ?? null, viewAsBy: token.impersonatedBy?.email ?? null }));
        throw new Error('Session ended');
      }
      return token;
    },
    async session({ session, token }) {
      session.user.id = token.id;
      session.user.role = token.role;
      session.user.clientId = token.clientId;
      // Preserved when the token was minted by the impersonation endpoint —
      // the client dashboard renders a banner + return-to-admin button off it.
      session.user.impersonatedBy = token.impersonatedBy ?? null;
      return session;
    },
  },

  pages: {
    signIn: '/login',
    error: '/login',
  },

  session: { strategy: 'jwt' },
  secret: process.env.NEXTAUTH_SECRET,

  // Prod (HTTPS): cookies must be SameSite=None; Secure for GHL iframe embed.
  // Dev (HTTP localhost): browsers reject Secure cookies on plain HTTP, so the
  // session cookie set on /login never comes back to /admin and middleware
  // rebounces to login. Fall back to non-Secure/SameSite=lax when not on HTTPS.
  cookies: (() => {
    const isProd = (process.env.NEXTAUTH_URL || '').startsWith('https://');
    const secure = isProd;
    const sameSite: 'none' | 'lax' = isProd ? 'none' : 'lax';
    const prefix = isProd ? '__Secure-' : '';
    const csrfPrefix = isProd ? '__Host-' : '';
    return {
      sessionToken: {
        name: `${prefix}next-auth.session-token`,
        options: { httpOnly: true, sameSite, path: '/', secure },
      },
      callbackUrl: {
        name: `${prefix}next-auth.callback-url`,
        options: { httpOnly: true, sameSite, path: '/', secure },
      },
      csrfToken: {
        name: `${csrfPrefix}next-auth.csrf-token`,
        options: { httpOnly: true, sameSite, path: '/', secure },
      },
    };
  })(),
};
