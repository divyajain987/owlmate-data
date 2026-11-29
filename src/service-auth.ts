/**
 * Service-to-service authentication for OwlMate.
 *
 * Every service has its own ES256 keypair. A caller signs a short-lived JWT
 * (60 s) with its private key:
 *   iss = caller name, aud = callee name, sub/role = end user (optional).
 * The callee holds only the PUBLIC keys of the callers it trusts
 * (TRUSTED_SERVICE_KEYS) and rejects tokens that are expired, meant for
 * another audience, or signed by anyone else. Each callee also keeps a policy
 * listing which callers may use which scopes.
 *
 * This file is copied into each Node service on purpose, so services share
 * no runtime package and can be released independently. Keep the copies in sync.
 */
import { randomUUID } from 'node:crypto';
import { SignJWT, decodeJwt, importPKCS8, importSPKI, jwtVerify } from 'jose';

const ALG = 'ES256';
const TOKEN_TTL_S = 60;

type Key = Awaited<ReturnType<typeof importPKCS8>>;

export type UserRole = 'student' | 'parent' | 'admin';

export interface EndUser {
  id: string;
  role: UserRole;
}

export interface VerifiedCaller {
  service: string;
  user?: EndUser;
}

const fromB64 = (value: string) => Buffer.from(value, 'base64').toString('utf8');

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

/** Signs outgoing requests as this service. */
export class ServiceSigner {
  private constructor(
    readonly name: string,
    private readonly key: Key,
  ) {}

  static async fromEnv(env = process.env): Promise<ServiceSigner> {
    const name = required(env, 'SERVICE_NAME');
    const key = await importPKCS8(fromB64(required(env, 'SERVICE_PRIVATE_KEY_B64')), ALG);
    return new ServiceSigner(name, key);
  }

  async tokenFor(audience: string, user?: EndUser): Promise<string> {
    const jwt = new SignJWT(user ? { role: user.role } : {})
      .setProtectedHeader({ alg: ALG, typ: 'JWT' })
      .setIssuer(this.name)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(`${TOKEN_TTL_S}s`)
      .setJti(randomUUID());
    if (user) jwt.setSubject(user.id);
    return jwt.sign(this.key);
  }
}

/** Verifies incoming requests from other services. */
export class ServiceVerifier {
  private constructor(
    readonly audience: string,
    private readonly trusted: Map<string, Key[]>,
  ) {}

  /**
   * TRUSTED_SERVICE_KEYS is a JSON object mapping each caller to one base64 PEM
   * public key, or to a list of them while a key is being rotated.
   */
  static async fromEnv(env = process.env): Promise<ServiceVerifier> {
    const audience = required(env, 'SERVICE_NAME');
    const raw = JSON.parse(required(env, 'TRUSTED_SERVICE_KEYS')) as Record<string, string | string[]>;
    const trusted = new Map<string, Key[]>();
    for (const [service, value] of Object.entries(raw)) {
      const pems = Array.isArray(value) ? value : [value];
      trusted.set(service, await Promise.all(pems.map((pemB64) => importSPKI(fromB64(pemB64), ALG))));
    }
    return new ServiceVerifier(audience, trusted);
  }

  get trustedServices(): string[] {
    return [...this.trusted.keys()];
  }

  async verify(token: string): Promise<VerifiedCaller> {
    // Read the claimed issuer only to pick the keys; the signature check below is what counts.
    const claimedIssuer = decodeJwt(token).iss;
    const keys = claimedIssuer ? this.trusted.get(claimedIssuer) : undefined;
    if (!claimedIssuer || !keys?.length) throw new Error('untrusted issuer');

    let payload: Awaited<ReturnType<typeof jwtVerify>>['payload'] | undefined;
    let lastError: unknown;
    for (const key of keys) {
      try {
        ({ payload } = await jwtVerify(token, key, {
          algorithms: [ALG],
          issuer: claimedIssuer,
          audience: this.audience,
          maxTokenAge: `${TOKEN_TTL_S * 2}s`,
          clockTolerance: 5,
          requiredClaims: ['exp', 'iat', 'jti'],
        }));
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!payload) throw lastError;

    let user: EndUser | undefined;
    if (payload.sub) {
      const role = payload.role;
      if (role !== 'student' && role !== 'parent' && role !== 'admin') throw new Error('invalid role claim');
      user = { id: payload.sub, role };
    }
    return { service: claimedIssuer, user };
  }
}
