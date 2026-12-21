import jwt, { SignOptions } from 'jsonwebtoken';
import { config } from '../config';

export interface TokenPayload {
  userId: string;
  email: string;
  type: 'access' | 'refresh';
  /**
   * The account's `tokenVersion` when the token was signed. A password reset or change raises it, and a token that
   * carries another value is refused (`authenticate`, `refresh`): signed tokens have no row to delete. A token signed
   * before the field existed has none, and is refused too.
   */
  tv: number;
}

/** Whether a verified token still belongs to the account's current version (see `TokenPayload.tv`). */
export const isCurrentVersion = (payload: TokenPayload, user: { tokenVersion: number }): boolean =>
  payload.tv === user.tokenVersion;

export const generateAccessToken = (userId: string, email: string, tokenVersion: number): string => {
  const payload: TokenPayload = {
    userId,
    email,
    type: 'access',
    tv: tokenVersion,
  };

  const options: SignOptions = {
    expiresIn: config.jwt.accessExpiry as jwt.SignOptions['expiresIn'],
  };

  return jwt.sign(payload, config.jwt.secret, options);
};

export const generateRefreshToken = (userId: string, email: string, tokenVersion: number): string => {
  const payload: TokenPayload = {
    userId,
    email,
    type: 'refresh',
    tv: tokenVersion,
  };

  const options: SignOptions = {
    expiresIn: config.jwt.refreshExpiry as jwt.SignOptions['expiresIn'],
  };

  return jwt.sign(payload, config.jwt.secret, options);
};

export const verifyToken = (token: string): TokenPayload | null => {
  try {
    const payload = jwt.verify(token, config.jwt.secret) as TokenPayload;
    return payload;
  } catch (error) {
    return null;
  }
};

export const verifyTokenType = (payload: TokenPayload, expectedType: 'access' | 'refresh'): boolean => {
  return payload.type === expectedType;
};
