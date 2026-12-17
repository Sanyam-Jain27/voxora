import jwt from 'jsonwebtoken';
import { env } from '../config/env';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

export function signToken(user: AuthUser): string {
  return jwt.sign(
    { email: user.email, displayName: user.displayName },
    env.jwtSecret,
    {
      subject: user.id,
      expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
    }
  );
}

export function verifyToken(token: string): AuthUser {
  const payload = jwt.verify(token, env.jwtSecret) as jwt.JwtPayload;
  if (!payload.sub || typeof payload.email !== 'string') {
    throw new Error('Invalid token payload');
  }
  return {
    id: payload.sub,
    email: payload.email,
    displayName: String(payload.displayName || ''),
  };
}
