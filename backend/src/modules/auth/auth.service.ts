import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { UserRole } from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { AppError } from '../../utils/AppError';
import type { LoginInput, RegisterInput } from './auth.validation';

export interface PublicUserDto {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: Date;
}

function signAccessToken(user: { id: string; email: string; role: UserRole }): string {
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
    },
    env.JWT_SECRET,
    options
  );
}

export class AuthService {
  async register(input: RegisterInput): Promise<{ user: PublicUserDto; token: string }> {
    const existing = await prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });

    if (existing) {
      throw new AppError('An account with this email already exists', 409, 'EMAIL_IN_USE');
    }

    const passwordHash = await bcrypt.hash(input.password, 12);

    const user = await prisma.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
        role: input.role,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
    });

    const token = signAccessToken(user);
    return { user, token };
  }

  async login(input: LoginInput): Promise<{ user: PublicUserDto; token: string }> {
    const user = await prisma.user.findUnique({
      where: { email: input.email },
    });

    if (!user) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const validPassword = await bcrypt.compare(input.password, user.passwordHash);
    if (!validPassword) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const publicUser: PublicUserDto = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt,
    };

    const token = signAccessToken(publicUser);
    return { user: publicUser, token };
  }

  /**
   * Issues a scoped JWT for the default frontend expert workspace user so the
   * existing UI (which has no login wall) can persist sessions and videos cleanly.
   */
  async getOrCreateDemoExpertSession(): Promise<{ user: PublicUserDto; token: string }> {
    const demoEmail = 'expert@skilltwin.local';
    let user = await prisma.user.findUnique({
      where: { email: demoEmail },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
    });

    if (!user) {
      const passwordHash = await bcrypt.hash('SkillTwinDemo!2026', 10);
      user = await prisma.user.create({
        data: {
          name: 'R. Sharma',
          email: demoEmail,
          passwordHash,
          role: 'EXPERT',
        },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          createdAt: true,
        },
      });
    }

    const token = signAccessToken(user);
    return { user, token };
  }

  async getMe(userId: string): Promise<PublicUserDto> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw new AppError('User not found', 404, 'USER_NOT_FOUND');
    }

    return user;
  }
}

export const authService = new AuthService();
